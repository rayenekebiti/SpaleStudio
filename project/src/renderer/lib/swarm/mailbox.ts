import type { SwarmAgentConfig, SwarmKnowledgeFile, SwarmMessageType, SwarmRole, SwarmShape, SwarmPlanEvent } from './types';
import { OPERATOR_LABEL, SYSTEM_LABEL } from './types';
import { basename, dirname, joinPath, normalizePath, newMailId, swarmPaths } from './scope';
import type { SwarmPaths } from './scope';
import * as fsx from './fs';
import { appClaimName } from './mail-claims';
import { claudeHookScript, cmdWrapper, codexNotifyScript, mailScript, notifyScript, opencodePluginScript, shWrapper, swarmScript } from './scripts';
import { generateKnowledgeIndex, generatePrimaryGoalEvent, generateSwarmBoard, refreshBoardSkills } from './prompts';
import type { SwarmSkillSelection } from './skills';

export interface MailboxInitInput extends SwarmSkillSelection {
  reviewedAutomation?:boolean;
  rootPath: string;
  scopeId: string;
  agents: Array<Pick<SwarmAgentConfig, 'label' | 'role'>>;
  goal: string;
  projectName?: string;
  supportingKnowledge?: SwarmKnowledgeFile[];
  shape?: SwarmShape;
  preserveExisting?: boolean;
  agentTypes?: string[];
}

export type RosterStatus = 'ready' | 'standby' | 'queued' | 'parked' | 'done' | 'stopped';
export interface RosterAgent {
  label: string;
  role: SwarmRole;
  status?: string;
  sessionId?: string;
  scheduling?: 'queued' | 'admitted' | 'parked';
}
function rosterStatus(a: RosterAgent): RosterStatus {
  if (a.status === 'error') return 'stopped';
  if (a.status === 'done') return 'done';
  if (a.status === 'standby') return 'standby';
  if (a.scheduling === 'parked') return 'parked';
  if (a.scheduling === 'queued') return 'queued';
  return a.sessionId ? 'ready' : 'standby';
}
export function agentsJson(agents: RosterAgent[]): string {
  return JSON.stringify(agents.map((a) => ({ label: a.label, role: a.role, status: rosterStatus(a) })), null, 2);
}
export function rosterFingerprint(agents: RosterAgent[]): string {
  return agents.map((a) => `${a.label}:${a.role}:${rosterStatus(a)}`).join('|');
}

function hookCommand(binDir: string, event: string): string {
  const script = joinPath(binDir, 'sp-claude-hook.cjs').replace(/\\/g, '/');
  return `node "${script}" ${event}`;
}

function isOurHook(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const cmd = (entry as { command?: unknown }).command;
  if (typeof cmd !== 'string') return false;
  const c = cmd.replace(/\\/g, '/');
  return c.includes('.spalecontest/') && (c.includes('/bin/sp-claude-hook.cjs') || c.includes('/bin/sp-mail.cjs') || c.includes('/bin/sp-notify.cjs'));
}

function stripOurHooks(list: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const group of list) {
    if (!group || typeof group !== 'object') { out.push(group); continue; }
    const hooks = (group as { hooks?: unknown }).hooks;
    if (!Array.isArray(hooks)) { out.push(group); continue; }
    const kept = hooks.filter((h) => !isOurHook(h));
    if (kept.length === hooks.length) out.push(group);
    else if (kept.length > 0) out.push({ ...(group as object), hooks: kept });
  }
  return out;
}

const HOOK_EVENTS: Array<[string, string, string?, number?]> = [
  ['SessionStart', 'session-start'],
  ['SessionEnd', 'session-end'],
  ['UserPromptSubmit', 'user-prompt-submit'],
  ['Stop', 'stop idle "Turn finished"'],
  ['Notification', 'notification needs-input "Waiting on you"'],
  ['PreToolUse', 'pre-tool-use', 'AskUserQuestion', 150],
  ['PermissionRequest', 'permission-request', '', 150],
];

export async function ensureClaudeHooks(p: SwarmPaths): Promise<void> {
  const raw = await fsx.readFile(p.claudeSettings);
  let settings: Record<string, unknown> = {};
  if (raw !== null && raw.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        console.warn('[swarm] .claude/settings.local.json is not an object; hooks not installed');
        return;
      }
      settings = parsed as Record<string, unknown>;
    } catch {
      console.warn('[swarm] .claude/settings.local.json is not valid JSON; hooks not installed');
      return;
    }
  }
  const hooks: Record<string, unknown[]> = settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
    ? { ...(settings.hooks as Record<string, unknown[]>) }
    : {};
  for (const [event, arg, matcher = '', timeout] of HOOK_EVENTS) {
    const existing = Array.isArray(hooks[event]) ? [...hooks[event]] : [];
    const cleaned = stripOurHooks(existing);
    cleaned.push({ matcher, hooks: [{ type: 'command', command: hookCommand(p.bin, arg), ...(timeout ? { timeout } : {}) }] });
    hooks[event] = cleaned;
  }
  settings.hooks = hooks;
  await fsx.writeFile(p.claudeSettings, `${JSON.stringify(settings, null, 2)}\n`);
}

export async function removeClaudeHooks(p: SwarmPaths): Promise<void> {
  const raw = await fsx.readFile(p.claudeSettings);
  if (raw === null) return;
  try {
    const settings = JSON.parse(raw) as Record<string, unknown>;
    const hooks = settings.hooks;
    if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return;
    const h = hooks as Record<string, unknown>;
    let changed = false;
    for (const [event] of HOOK_EVENTS) {
      if (!Array.isArray(h[event])) continue;
      const next = stripOurHooks(h[event] as unknown[]);
      if (next.length !== (h[event] as unknown[]).length) { h[event] = next; changed = true; }
      if (next.length === 0) { delete h[event]; changed = true; }
    }
    if (Object.keys(h).length === 0) { delete settings.hooks; changed = true; }
    if (changed) await fsx.writeFile(p.claudeSettings, `${JSON.stringify(settings, null, 2)}\n`);
  } catch { }
}

export async function writeScopeMarker(p: SwarmPaths): Promise<void> {
  try {
    await fsx.writeFile(p.hookMarker, `${JSON.stringify({
      scopeId: p.scopeId,
      binDir: `swarms/${p.scopeId}/bin`,
      registeredAt: new Date().toISOString(),
    }, null, 2)}\n`);
  } catch (e) {
    console.warn('[swarm] Failed to write scope marker (best-effort):', e);
  }
}

async function otherScopeMarkers(p: SwarmPaths): Promise<boolean> {
  const entries = await fsx.listDir(p.hookScopes);
  return entries.some((e) => e.name.endsWith('.json') && e.name !== `${p.scopeId}.json`);
}

async function copyKnowledgeFile(src: string, dst: string): Promise<void> {
  const a = window.spalestudio as unknown as { swarmCopyFile?: (s: string, d: string) => Promise<{ success: boolean; error?: string }> };
  if (a.swarmCopyFile) {
    const r = await a.swarmCopyFile(src, dst);
    if (!r?.success) throw new Error(r?.error || 'copy failed');
    return;
  }
  const r = await window.spalestudio.fsReadFile(src);
  if (r.isBinary) throw new Error('binary files need the Tauri build');
  await fsx.writeFile(dst, r.content);
}

async function uniqueName(dir: string, name: string): Promise<string> {
  const taken = new Set((await fsx.listDir(dir)).map((e) => e.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem}-${Date.now()}${ext}`;
}

type StagedKnowledgeFile = SwarmKnowledgeFile & { temporarySourcePath?: string };
const KNOWLEDGE_REDIRECTS = 'knowledge-source-redirects.json';
const sameKnowledgePath = (a: string, b: string): boolean => normalizePath(a).toLowerCase() === normalizePath(b).toLowerCase();
const temporaryKnowledge = (root: string, file: string): boolean => sameKnowledgePath(dirname(file), joinPath(root, '.spalecontest', '.tmp-knowledge'));
const stagedIn = (dir: string, file: string | undefined): file is string => !!file && sameKnowledgePath(dirname(file), dir);

async function identicalKnowledge(src: string, dst: string): Promise<boolean> {
  if (sameKnowledgePath(src, dst)) return true;
  const sizes = await Promise.all([fsx.fileSize(src), fsx.fileSize(dst)]);
  if (sizes[0] === null || sizes[0] !== sizes[1] || sizes[0] > 8 * 1024 * 1024) return false;
  try {
    const [a, b] = await Promise.all([window.spalestudio.fsReadFile(src), window.spalestudio.fsReadFile(dst)]);
    if (a.encoding !== b.encoding || a.content !== b.content || a.size !== sizes[0] || b.size !== sizes[1]) return false;
    if (a.encoding === 'base64') return atob(a.content).length === sizes[0];
    return a.encoding === 'utf-8' && !a.content.includes('\uFFFD') && new TextEncoder().encode(a.content).length === sizes[0];
  } catch (error) {
    console.warn('[swarm] Could not verify temporary knowledge bytes; source retained:', src, error);
    return false;
  }
}

export async function rebindKnowledgeSources(root: string, files: SwarmKnowledgeFile[]): Promise<SwarmKnowledgeFile[]> {
  const rebound: SwarmKnowledgeFile[] = [];
  let manifests: StagedKnowledgeFile[] | undefined;
  for (const file of files) {
    if (await fsx.exists(file.sourcePath)) { rebound.push(file); continue; }
    if (!temporaryKnowledge(root, file.sourcePath)) throw new Error(`Supporting knowledge source is missing: ${file.sourcePath}`);
    if (!manifests) {
      manifests = [];
      for (const scope of await fsx.listDir(joinPath(root, '.spalecontest', 'swarms'))) {
        if (!scope.isDirectory || !/^[a-f0-9]{14}$/i.test(scope.name)) continue;
        const dir = swarmPaths(root, scope.name).knowledge;
        for (const name of [KNOWLEDGE_REDIRECTS, 'knowledge-manifest.json']) {
          const records = await fsx.readJson<StagedKnowledgeFile[]>(joinPath(dir, name));
          if (Array.isArray(records)) manifests.push(...records.filter(r => stagedIn(dir, r?.sourcePath) && r.sourcePath === r.stagedPath));
        }
      }
    }
    let previous: StagedKnowledgeFile | undefined;
    for (const record of manifests) {
      if (record.temporarySourcePath && sameKnowledgePath(record.temporarySourcePath, file.sourcePath) && await fsx.exists(record.sourcePath)) { previous = record; break; }
    }
    if (!previous) throw new Error(`Supporting knowledge source is missing: ${file.sourcePath}`);
    rebound.push({ ...file, ...previous });
  }
  return rebound;
}

export async function stageKnowledge(p: SwarmPaths, projectName: string, files: SwarmKnowledgeFile[], cleanup = true): Promise<SwarmKnowledgeFile[]> {
  if (files.length === 0) return [];
  await fsx.mkdirAll(p.knowledge);
  const previous = await fsx.readJson<StagedKnowledgeFile[]>(joinPath(p.knowledge, 'knowledge-manifest.json'));
  const oldRedirects = await fsx.readJson<StagedKnowledgeFile[]>(joinPath(p.knowledge, KNOWLEDGE_REDIRECTS));
  const staged: StagedKnowledgeFile[] = [];
  for (const f of await rebindKnowledgeSources(p.root, files) as StagedKnowledgeFile[]) {
    const old = Array.isArray(previous) ? previous.find(r => sameKnowledgePath(r.sourcePath, f.sourcePath) || !!r.temporarySourcePath && sameKnowledgePath(r.temporarySourcePath, f.sourcePath)) : undefined;
    let dst = stagedIn(p.knowledge, f.sourcePath) ? f.sourcePath : undefined;
    const priorCopy = stagedIn(p.knowledge, f.stagedPath) ? f.stagedPath : old?.stagedPath;
    if (!dst && stagedIn(p.knowledge, priorCopy) && await identicalKnowledge(f.sourcePath, priorCopy)) dst = priorCopy;
    if (!dst) {
      const name = await uniqueName(p.knowledge, basename(f.fileName || f.sourcePath));
      dst = joinPath(p.knowledge, name);
      await copyKnowledgeFile(f.sourcePath, dst);
    }
    const name = basename(dst);
    const temporarySourcePath = temporaryKnowledge(p.root, f.sourcePath) ? f.sourcePath : stagedIn(p.knowledge, f.sourcePath) ? f.temporarySourcePath : undefined;
    const rebound = temporarySourcePath && await identicalKnowledge(f.sourcePath, dst);
    staged.push({ ...f, sourcePath: rebound ? dst : f.sourcePath, stagedFileName: name, stagedPath: dst, stagedRelativePath: `knowledge/${name}`, addedAt: f.addedAt || new Date().toISOString(), temporarySourcePath });
  }
  await fsx.writeFile(joinPath(p.knowledge, 'knowledge-manifest.json'), JSON.stringify(staged, null, 2));
  await fsx.writeFile(joinPath(p.knowledge, 'KNOWLEDGE.md'), generateKnowledgeIndex(projectName, staged));
  const redirects = new Map<string, StagedKnowledgeFile>();
  for (const f of [...(Array.isArray(oldRedirects) ? oldRedirects : []), ...(Array.isArray(previous) ? previous : []), ...staged]) {
    if (f?.temporarySourcePath && temporaryKnowledge(p.root, f.temporarySourcePath) && stagedIn(p.knowledge, f.sourcePath) && f.sourcePath === f.stagedPath) redirects.set(normalizePath(f.temporarySourcePath).toLowerCase(), f);
  }
  const redirectRows = [...redirects.values()];
  await fsx.writeFile(joinPath(p.knowledge, KNOWLEDGE_REDIRECTS), JSON.stringify(redirectRows, null, 2));
  const published = await fsx.readJson<StagedKnowledgeFile[]>(joinPath(p.knowledge, 'knowledge-manifest.json'));
  const publishedRedirects = await fsx.readJson<StagedKnowledgeFile[]>(joinPath(p.knowledge, KNOWLEDGE_REDIRECTS));
  if (!Array.isArray(published) || JSON.stringify(published) !== JSON.stringify(staged) || JSON.stringify(publishedRedirects) !== JSON.stringify(redirectRows)) throw new Error('Supporting knowledge references were not saved; temporary sources retained.');
  if (cleanup) await cleanupStagedKnowledge(p, staged);
  return staged;
}

export async function cleanupStagedKnowledge(p: SwarmPaths, files: SwarmKnowledgeFile[]): Promise<string[]> {
  const published = await fsx.readJson<StagedKnowledgeFile[]>(joinPath(p.knowledge, 'knowledge-manifest.json'));
  const redirects = await fsx.readJson<StagedKnowledgeFile[]>(joinPath(p.knowledge, KNOWLEDGE_REDIRECTS));
  if (!Array.isArray(published) || !Array.isArray(redirects) || JSON.stringify(published) !== JSON.stringify(files)) throw new Error('Supporting knowledge references changed; temporary sources retained.');
  const removed: string[] = [];
  for (const f of published) {
    const temp = f.temporarySourcePath;
    if (!temp || !temporaryKnowledge(p.root, temp) || !stagedIn(p.knowledge, f.sourcePath) || !redirects.some(r => r.temporarySourcePath === temp && r.sourcePath === f.sourcePath) || !(await fsx.exists(temp))) continue;
    if (!(await identicalKnowledge(temp, f.sourcePath))) continue;
    if (await fsx.remove(temp)) removed.push(temp);
    else console.warn('[swarm] Could not remove verified temporary knowledge source:', temp);
  }
  return removed;
}

export async function initSwarmMailbox(input: MailboxInitInput): Promise<SwarmKnowledgeFile[]> {
  const { rootPath, scopeId, agents, goal, preserveExisting = false } = input;
  const p = swarmPaths(rootPath, scopeId);
  const projectName = input.projectName || basename(rootPath) || 'project';

  await fsx.mkdirAll(p.spale);
  if ((await fsx.readFile(p.gitignore)) === null) {
    await fsx.writeFile(p.gitignore, '*\n').catch(() => {});
  }
  await fsx.mkdirAll(p.swarm);

  if (!preserveExisting) {
    for (const dir of [p.inbox, p.nudges, p.status, p.transcript, p.plan]) {
      await fsx.remove(dir);
    }
  }
  await Promise.all([p.inbox, p.nudges, p.bin, p.status, p.transcript, p.planEvents].map((d) => fsx.mkdirAll(d)));
  await Promise.all([...agents.map((a) => fsx.mkdirAll(joinPath(p.inbox, a.label))), fsx.mkdirAll(joinPath(p.inbox, OPERATOR_LABEL))]);

  if(!input.reviewedAutomation)await writeScopeMarker(p);

  const writes: Promise<unknown>[] = [
    fsx.writeFile(p.agentsFile, agentsJson(agents)),
    fsx.writeFile(joinPath(p.bin, 'sp-mail.cjs'), mailScript()),
    fsx.writeFile(joinPath(p.bin, 'sp-mail'), shWrapper('sp-mail')),
    fsx.writeFile(joinPath(p.bin, 'sp-mail.cmd'), cmdWrapper('sp-mail')),
    fsx.writeFile(joinPath(p.bin, 'sp-swarm.cjs'), swarmScript()),
    fsx.writeFile(joinPath(p.bin, 'sp-swarm'), shWrapper('sp-swarm')),
    fsx.writeFile(joinPath(p.bin, 'sp-swarm.cmd'), cmdWrapper('sp-swarm')),
    fsx.writeFile(joinPath(p.bin, 'sp-notify.cjs'), notifyScript()),
    fsx.writeFile(joinPath(p.bin, 'sp-codex-notify.cjs'), codexNotifyScript()),
    fsx.writeFile(joinPath(p.bin, 'sp-claude-hook.cjs'), claudeHookScript()),
  ];
  if (goal && !preserveExisting) {
    writes.push(fsx.writeFile(joinPath(p.planEvents, '0000000000000-seed-primary-goal.json'), generatePrimaryGoalEvent(goal)));
  }
  if (!input.reviewedAutomation&&input.agentTypes?.includes('opencode')) {
    const pluginDir = joinPath(rootPath, '.opencode', 'plugins');
    writes.push(fsx.mkdirAll(pluginDir).then(() => fsx.writeFile(joinPath(pluginDir, 'spale-swarm.js'), opencodePluginScript())));
  }
  let staged: SwarmKnowledgeFile[] = input.supportingKnowledge ?? [];
  if (!preserveExisting) {
    staged = await stageKnowledge(p, projectName, input.supportingKnowledge ?? []);
  }
  const board = goal
    ? generateSwarmBoard({
      projectName, goal, agents, shape: input.shape,
      selectedSkills: input.selectedSkills, customSkills: input.customSkills, skillOverrides: input.skillOverrides,
    })
    : null;
  if (board && !preserveExisting) {
    writes.push(fsx.writeFile(p.board, board));
  } else if (board && preserveExisting) {
    writes.push(fsx.readFile(p.board).then((cur) => {
      if (cur === null) return fsx.writeFile(p.board, board);
      const next = refreshBoardSkills(cur, input);
      return next === cur ? undefined : fsx.writeFile(p.board, next);
    }));
  }
  await Promise.all(writes);
  await Promise.all([fsx.setExecutable(joinPath(p.bin, 'sp-mail')), fsx.setExecutable(joinPath(p.bin, 'sp-swarm'))]);
  try {
    if (!input.reviewedAutomation && (input.agentTypes === undefined || input.agentTypes.includes('claude'))) await ensureClaudeHooks(p);
  } catch (e) {
    console.warn('[swarm] Failed to merge Claude hooks:', e);
  }
  return staged;
}

export async function pruneStaleScopes(rootPath: string, keep: ReadonlySet<string>, maxAgeMs = 30 * 24 * 60 * 60 * 1000, now = Date.now()): Promise<string[]> {
  const removed: string[] = [];
  try {
    const swarms = joinPath(swarmPaths(rootPath, '0000000000000000').spale, 'swarms');
    const entries = await fsx.listDir(swarms);
    for (const e of entries) {
      if (!e.isDirectory || !/^[0-9a-f]{14}$/.test(e.name) || keep.has(e.name)) continue;
      const dir = joinPath(swarms, e.name);
      let newest = e.modifiedAt;
      for (const sub of ['transcript', 'status', 'inbox', 'nudges', joinPath('plan', 'events')]) {
        for (const x of await fsx.listDir(joinPath(dir, sub))) newest = Math.max(newest, x.modifiedAt);
      }
      if (now - newest < maxAgeMs) continue;
      if (await fsx.remove(dir)) removed.push(e.name);
    }
  } catch (err) {
    console.warn('[swarm] pruning old scopes failed', err);
  }
  return removed;
}

export async function syncSwarmMailboxAgents(rootPath: string, scopeId: string, agents: RosterAgent[]): Promise<void> {
  const p = swarmPaths(rootPath, scopeId);
  await fsx.mkdirAll(p.inbox);
  await Promise.all([...agents.map((a) => fsx.mkdirAll(joinPath(p.inbox, a.label))), fsx.mkdirAll(joinPath(p.inbox, OPERATOR_LABEL))]);
  await fsx.writeFile(p.agentsFile, agentsJson(agents));
}

export async function teardownSwarmMailbox(rootPath: string, scopeId: string): Promise<void> {
  const p = swarmPaths(rootPath, scopeId);
  await fsx.remove(p.hookMarker);
  await fsx.remove(p.nudges);
  try {
    if (!(await otherScopeMarkers(p))) await removeClaudeHooks(p);
  } catch (e) {
    console.warn('[swarm] Mailbox teardown failed:', e);
  }
}

export async function reseedPrimaryGoalEvent(rootPath: string, scopeId: string, goal: string): Promise<void> {
  const p = swarmPaths(rootPath, scopeId);
  await fsx.mkdirAll(p.planEvents);
  const id = `goal-rewrite-${Date.now()}`;
  await fsx.writeFile(joinPath(p.planEvents, `${id}.json`), generatePrimaryGoalEvent(goal, { eventId: id, eventType: 'goal_updated' }));
}

export async function writeTaskRemovedEvent(rootPath: string, scopeId: string, taskId: string): Promise<SwarmPlanEvent> {
  const p = swarmPaths(rootPath, scopeId);
  await fsx.mkdirAll(p.planEvents);
  const id = `evt-removed-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const event = { id, type: 'task_removed', timestamp: Date.now(), actorLabel: OPERATOR_LABEL, taskId };
  await fsx.writeFile(joinPath(p.planEvents, `${id}.json`), JSON.stringify(event, null, 2));
  return { ...event, type: 'task_removed', workspaceId: '' };
}

export async function writeOperatorTaskEvent(rootPath:string, scopeId:string, task:NonNullable<SwarmPlanEvent['task']>):Promise<SwarmPlanEvent> {
  const p=swarmPaths(rootPath,scopeId);
  await fsx.mkdirAll(p.planEvents);
  const event:SwarmPlanEvent={id:`evt-operator-${crypto.randomUUID()}`,type:'task_created',timestamp:Date.now(),actorLabel:OPERATOR_LABEL,workspaceId:'',task};
  await fsx.writeFile(joinPath(p.planEvents,`${event.id}.json`),JSON.stringify(event,null,2));
  return event;
}

export async function writeSwarmTaskNoteEvent(rootPath: string, scopeId: string, taskId: string, text: string): Promise<SwarmPlanEvent> {
  const p = swarmPaths(rootPath, scopeId);
  await fsx.mkdirAll(p.planEvents);
  const id = `evt-sysnote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  const note = { id: `note-${id}`, agentLabel: SYSTEM_LABEL, text, timestamp: now };
  const event = { id, type: 'task_note_added', timestamp: now, actorLabel: SYSTEM_LABEL, taskId, note };
  await fsx.writeFile(joinPath(p.planEvents, `${id}.json`), JSON.stringify(event, null, 2));
  return { ...event, type: 'task_note_added', workspaceId: '' };
}

export interface OperatorMailInput {
  rootPath: string;
  scopeId: string;
  targets: string[];
  body: string;
  from: string;
  type?: SwarmMessageType;
}

export async function sendSwarmMail(input: OperatorMailInput): Promise<string> {
  const targets = Array.from(new Set(input.targets.filter(Boolean)));
  if (targets.length === 0) throw new Error('This message has no recipient');
  const p = swarmPaths(input.rootPath, input.scopeId);
  const id = newMailId();
  const payload = {
    id,
    from: input.from,
    to: targets.length > 1 ? '@all' : targets[0],
    body: input.body.trim(),
    type: input.type ?? 'message',
    timestamp: Math.floor(Date.now() / 1000).toString(),
  };
  const json = JSON.stringify(payload);
  await Promise.all(targets.map(async (t) => {
    await fsx.writeFile(joinPath(p.inbox, t, `${id}.json`), json);
    await fsx.writeFile(joinPath(p.nudges, `${t}.txt`), `Message from ${input.from}\n`).catch(() => {});
  }));
  await fsx.writeFile(joinPath(p.transcript, `${id}.json`), json);
  return id;
}

export async function retractSwarmMail(rootPath: string, scopeId: string, id: string, labels: string[]): Promise<boolean> {
  const p = swarmPaths(rootPath, scopeId);
  const file = `${id}.json`;
  const claimName = appClaimName(file);
  const held: string[] = [];
  for (const label of new Set(labels)) {
    if (await fsx.rename(joinPath(p.inbox, label, file), claimName)) {
      held.push(joinPath(p.inbox, label, claimName));
      continue;
    }
    await Promise.all(held.map((claimed) => fsx.rename(claimed, file)));
    return false;
  }
  await Promise.all(held.map((claimed) => fsx.remove(claimed)));
  await fsx.remove(joinPath(p.transcript, file));
  return true;
}

export async function hasNudge(rootPath: string, scopeId: string, label: string): Promise<boolean> {
  return fsx.exists(joinPath(swarmPaths(rootPath, scopeId).nudges, `${label}.txt`));
}

export async function clearNudge(rootPath: string, scopeId: string, label: string): Promise<void> {
  await fsx.remove(joinPath(swarmPaths(rootPath, scopeId).nudges, `${label}.txt`));
}

export async function writePromptFile(rootPath: string, scopeId: string, label: string, prompt: string): Promise<{ promptFilePath: string; promptRelPath: string }> {
  const p = swarmPaths(rootPath, scopeId);
  await fsx.mkdirAll(p.swarm);
  const name = `prompt-${label.replace(/[^a-zA-Z0-9_-]/g, '_')}-${Date.now()}.md`;
  const promptFilePath = joinPath(p.swarm, name);
  await fsx.writeFile(promptFilePath, prompt);
  const sep = promptFilePath.includes('\\') ? '\\' : '/';
  return { promptFilePath, promptRelPath: ['.spalecontest', 'swarms', scopeId, name].join(sep) };
}
