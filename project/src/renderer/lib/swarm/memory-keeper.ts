import { permissionBool } from './permission-policy';
import { sumUsage } from './usage';
import type { SwarmMessage, SwarmRecord, SwarmTask } from './types';
import { OPERATOR_LABEL, ROLE_LABEL, SYSTEM_LABEL } from './types';
import { basename, swarmPaths, swarmScopeId } from './scope';
import { AREA_WIKI, areaSectionId } from '../memory/areas';
import type { MemoryChange } from '../../../shared/types';
import { swarmMemoryEntry } from './memory-feed';
import { isCliChatter } from './activity-text';
import { swarmDebug } from './debug-log';

export const SWARM_MEMORY_NOTES_KEY = 'spale.swarm.memory-notes';
export function isSwarmMemoryNotesEnabled(): boolean {
  const override = permissionBool("swarm.memoryNotes");
  if (override !== undefined) return override;
  try { return localStorage.getItem(SWARM_MEMORY_NOTES_KEY) !== '0'; } catch { return true; }
}
export function setSwarmMemoryNotesEnabled(on: boolean): void {
  try { if (on) localStorage.removeItem(SWARM_MEMORY_NOTES_KEY); else localStorage.setItem(SWARM_MEMORY_NOTES_KEY, '0'); } catch { }
}

export const MEMORY_CHECKPOINT_MS = 10 * 60_000;
export const MEMORY_BODY_MAX = 6000;
const MISSION_MAX = 400;
const LINE_MAX = 220;

export interface ComposedNote {
  title: string;
  body: string;
  worth: boolean;
  hash: string;
  projectTitle: string;
  continuations: Array<{ title: string; body: string }>;
}

function day(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function clock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function hashText(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

function oneLine(s: string, max = LINE_MAX): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function plain(s: unknown): string {
  const text = typeof s === 'string' ? s : '';
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/\*\*|__|`/g, '').replace(/^\s*[-*•]\s+/gm, '').trim();
}

export function mailGist(content: string): { headline: string; substance: string } | null {
  const text = plain(content);
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 0 && !isCliChatter(l));
  if (lines.length === 0) return null;
  const headline = oneLine(lines[0], 120);
  const rest = oneLine(lines.slice(1).join(' '), LINE_MAX);
  if (headline.length < 8 && rest.length < 20) return null;
  return { headline, substance: rest };
}

export function doneMailFor(task: SwarmTask, messages: readonly SwarmMessage[]): SwarmMessage | null {
  const owner = task.ownerAgentLabel;
  const done = messages.filter((m) => m.type === 'worker_done' && !m.unverified && (!owner || m.fromAgentLabel === owner) && m.timestamp >= task.createdAt);
  if (done.length === 0) return null;
  const titleKey = task.title.toLowerCase();
  const named = done.filter((m) => plain(m.content).toLowerCase().includes(titleKey));
  const pool = named.length > 0 ? named : done;
  const at = task.completedAt ?? task.updatedAt;
  return pool.reduce((best, m) => (Math.abs(m.timestamp - at) < Math.abs(best.timestamp - at) ? m : best), pool[0]);
}

export interface SwarmRunNote { title: string; by: string }

export const RUN_NOTE_LINKS_MAX = 40;

export function composeSwarmNote(swarm: SwarmRecord, now: number, wrote: readonly SwarmRunNote[] = []): ComposedNote {
  const started = swarm.createdAt;
  const agents = swarm.agents ?? [];
  const tasks = swarm.tasks ?? [];
  const scope = agents.find((a) => a.swarmScopeId)?.swarmScopeId ?? swarmScopeId(swarm.workspaceId);
  const title = `Swarm: ${oneLine(swarm.name, 60)} (${day(started)}; ${scope})`;
  const paths = swarmPaths(swarm.rootPath, scope);
  const projectTitle = basename(swarm.rootPath) || 'Project';
  const mission = oneLine(plain(swarm.goal), MISSION_MAX);
  const msgs = swarm.messages ?? [];

  const doneTasks = tasks.filter((t) => t.status === 'done');
  const taskLines: string[] = [];
  const seen = new Set<string>();
  for (const t of doneTasks) {
    const key = t.title.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const mail = doneMailFor(t, msgs);
    const gist = mail ? mailGist(mail.content) : null;
    const who = t.ownerAgentLabel ? ` — ${t.ownerAgentLabel}` : '';
    if (gist) taskLines.push(`- **${oneLine(t.title, 100)}**${who}: ${gist.headline}${gist.substance ? ` ${gist.substance}` : ''}`);
    else taskLines.push(`- **${oneLine(t.title, 100)}**${who}: done${(t.ownedFiles ?? []).length > 0 ? ` (${(t.ownedFiles ?? []).slice(0, 4).join(', ')})` : ''}`);
  }

  const decisions: string[] = [];
  for (const m of msgs) {
    if (m.fromAgentLabel === OPERATOR_LABEL && /^\[Brief changed\]/.test(m.content)) {
      decisions.push(`- ${clock(m.timestamp)} Mission updated: ${oneLine(plain(m.content.replace(/^\[Brief changed\]\s*/, '')), 180)}`);
    } else if (m.type === 'escalation' && !m.unverified && m.fromAgentLabel !== SYSTEM_LABEL) {
      const g = mailGist(m.content);
      if (g) decisions.push(`- ${clock(m.timestamp)} ${m.fromAgentLabel} escalated: ${g.headline}${g.substance ? ` ${g.substance}` : ''}`);
    }
  }

  let outcome = '';
  const complete = [...msgs].reverse().find((m) => m.type === 'swarm_complete' && !m.unverified);
  if (complete) {
    const g = mailGist(complete.content);
    outcome = g ? `${g.headline}${g.substance ? ` ${g.substance}` : ''}` : 'Completed.';
  } else if (swarm.status === 'completed') {
    outcome = `Completed with ${doneTasks.length} of ${tasks.filter((t) => t.status !== 'cancelled').length} tasks done.`;
  } else if (swarm.status === 'error') {
    outcome = 'Stopped on an error.';
  }

  const worth = taskLines.length > 0 || decisions.length > 0 || outcome.length > 0;
  const unique = (lines: string[]) => [...new Map(lines.map((line) => [line.toLowerCase(), line])).values()];
  const files = unique(tasks.flatMap((t) => (t.ownedFiles ?? []).map((f) => f.trim()).filter(Boolean)));
  const checks: string[] = [];
  const risks: string[] = [];
  for (const m of msgs) {
    if (m.unverified || m.fromAgentLabel === SYSTEM_LABEL) continue;
    if (m.type === 'escalation') {
      const g = mailGist(m.content);
      if (g) risks.push(`${m.fromAgentLabel}: ${g.headline}${g.substance ? ` ${g.substance}` : ''}`);
    }
    if (m.type !== 'worker_done' && m.type !== 'swarm_complete') continue;
    for (const line of plain(m.content).split(/\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean)) {
      if (/\b(test|tests|tested|check|checks|passed|passes|failing|failed|build|lint|verified|validation|cargo|npm|npx|prover\S*|proš\S*|prolaz\S*|test\S*)\b/i.test(line)) checks.push(`${m.fromAgentLabel}: ${line}`);
      if (m.type === 'swarm_complete' && /\b(risk\S*|block\S*|unverified|remaining|not tested|rizik\S*|neprover\S*|preostal\S*|nije prover\S*)\b/i.test(line)) risks.push(`${m.fromAgentLabel}: ${line}`);
    }
  }
  for (const t of tasks) {
    if (t.blockedReason?.trim()) risks.push(`${t.title}: ${t.blockedReason.trim()}`);
    else if (t.status === 'blocked') risks.push(`${t.title}: blocked (no reason recorded)`);
  }

  const roster = agents.map((a) => `${a.label} (${(ROLE_LABEL[a.role] ?? a.role ?? 'custom').toLowerCase()}, ${a.agentType})`).join(', ');
  const endedAt = swarm.completedAt ?? now;
  const minutes = Math.max(1, Math.round((endedAt - started) / 60_000));
  const tokens = sumUsage(swarm.agents.map((a) => a.usage)).fresh;
  const facts = [`Folder: ${swarm.rootPath}`, `Roster: ${roster}`, `${swarm.status === 'completed' ? 'Ran' : 'Running'} ${minutes} min${tokens > 0 ? `, ${Math.round(tokens / 1000)}k tokens` : ''}`];

  const parts: string[] = [];
  parts.push(`Part of [[${projectTitle}]].`, '');
  parts.push('## Sources', '', 'This is a summary. Complete plan events, messages and board history remain in the run folder:',
    `- Plan events: ${paths.planEvents}`, `- Transcript: ${paths.transcript}`, `- Board: ${paths.board}`, '');
  parts.push('## Goal', '', mission || '(no brief)', '');
  if (outcome) parts.push('## Outcome', '', outcome, '');
  if (taskLines.length > 0) parts.push('## Done', '', ...taskLines, '');
  if (decisions.length > 0) parts.push('## Decisions', '', ...decisions, '');
  parts.push('## Files', '', ...(files.length ? files.map((f) => `- ${f}`) : ['No owned files recorded.']), '');
  parts.push('## Checks', '', ...(checks.length ? unique(checks).map((c) => `- ${c}`) : ['No validation result recorded.']), '');
  parts.push('## Risks', '', ...(risks.length ? unique(risks).map((r) => `- ${r}`) : ['No risk reported.']), '');
  if (wrote.length > 0) {
    parts.push('## Notes from this run', '',
      ...wrote.slice(0, RUN_NOTE_LINKS_MAX).map((n) => `- [[${n.title}]]${n.by ? ` — ${n.by}` : ''}`),
      ...(wrote.length > RUN_NOTE_LINKS_MAX ? [`- …and ${wrote.length - RUN_NOTE_LINKS_MAX} more in this hub.`] : []),
      '');
  }
  parts.push('## Run', '', ...facts.map((f) => `- ${f}`), '');
  const fullBody = parts.join('\n').trimEnd() + '\n';
  const stable = fullBody.replace(/^## Run[\s\S]*$/m, '');
  const pages = splitNotePages(title, fullBody);
  return { title, body: pages[0].body, continuations: pages.slice(1), worth, hash: hashText(stable), projectTitle };
}

export function splitNotePages(title: string, text: string): Array<{ title: string; body: string }> {
  const chunks: string[] = [];
  const room = MEMORY_BODY_MAX - 400;
  let rest = text;
  while (rest.length > room) {
    let cut = rest.lastIndexOf('\n', room);
    if (cut < room / 2) cut = room;
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  chunks.push(rest);
  const pageTitle = (index: number) => index === 0 ? title : `${title} - ${index + 1}`;
  return chunks.map((chunk, index) => ({
    title: pageTitle(index),
    body: `${index > 0 ? `Part of [[${title}]].\n\n` : ''}${chunk}${index < chunks.length - 1 ? `\n\nContinued in [[${pageTitle(index + 1)}]].\n` : ''}`,
  }));
}

export function pickHub(hubs: readonly { path: string; present?: boolean }[], rootPath: string, globalHub: string | null): string | null {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const root = norm(rootPath);
  let best: string | null = null;
  for (const h of hubs) {
    if (h.present === false) continue;
    const hp = norm(h.path);
    if (root === hp || root.startsWith(`${hp}/`)) {
      if (!best || hp.length > norm(best).length) best = h.path;
    }
  }
  if (best) return best;
  if (globalHub && hubs.some((h) => norm(h.path) === norm(globalHub) && h.present !== false)) return globalHub;
  return null;
}

export function projectNoteBody(existing: string, runTitle: string, outcome: string): string {
  const line = `- [[${runTitle}]]${outcome ? ` — ${oneLine(outcome, 140)}` : ''}`;
  const lines = existing.split('\n');
  const idx = lines.findIndex((l) => l.includes(`[[${runTitle}]]`));
  if (idx >= 0) { lines[idx] = line; return lines.join('\n'); }
  const head = lines.findIndex((l) => /^##\s+Swarms\s*$/.test(l));
  if (head >= 0) {
    let end = head + 1;
    while (end < lines.length && !/^##\s/.test(lines[end])) end++;
    let at = end;
    while (at > head + 1 && lines[at - 1].trim() === '') at--;
    lines.splice(at, 0, line);
    return lines.join('\n');
  }
  const base = existing.trimEnd();
  return `${base ? `${base}\n\n` : ''}## Swarms\n\n${line}\n`;
}


const lastHash = new Map<string, string>();

interface NoteApi {
  memoryChanges?: (hub?: string, since?: number, limit?: number) => Promise<{ changes?: MemoryChange[] } | null>;
  memoryKeepNote?: (cwd: string, title: string, body: string) => Promise<{ ok: boolean; hub?: string; title?: string; id?: string; file?: string; created?: boolean; error?: string }>;
  memoryHubsGet: () => Promise<Array<{ path: string; present?: boolean; sections?: Array<{ id: string; name: string }> }>>;
  memoryGlobalHubState?: () => Promise<{ ok: boolean; path?: string; registered?: boolean }>;
  memoryNotesGet: () => Promise<Array<{ id: string; hub: string; title: string; file?: string }>>;
  memoryNoteGet: (id: string) => Promise<{ body?: string } | null>;
  memoryNoteCreate: (hub: string, title: string) => Promise<{ ok: boolean; id?: string; error?: string }>;
  memoryNoteSave: (id: string, title: string, body: string) => Promise<{ ok: boolean; error?: string }>;
  memorySectionAssign: (hub: string, file: string, section: string) => Promise<{ ok: boolean }>;
}

async function runNotes(api: NoteApi, hub: string, swarm: SwarmRecord, selfTitle: string): Promise<SwarmRunNote[]> {
  if (!api.memoryChanges) return [];
  let changes: MemoryChange[] = [];
  try {
    const res = await api.memoryChanges(hub, swarm.createdAt, 200);
    changes = Array.isArray(res?.changes) ? res!.changes! : [];
  } catch { return []; }
  const seen = new Set<string>();
  const out: SwarmRunNote[] = [];
  for (const change of changes) {
    if (!change || typeof change.title !== 'string') continue;
    if (change.when < swarm.createdAt) continue;
    const title = change.title.trim();
    if (!title || title === selfTitle || title.startsWith(`${selfTitle} - `)) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    const entry = swarmMemoryEntry(change, swarm.agents);
    if (!entry) continue;
    seen.add(key);
    out.push({ title, by: entry.agentLabel ?? '' });
  }
  return out;
}

export async function keepSwarmMemory(swarm: SwarmRecord, now = Date.now(), api: NoteApi = window.spalestudio as unknown as NoteApi): Promise<'off' | 'nothing' | 'unchanged' | 'no-hub' | 'written' | 'failed'> {
  if (!isSwarmMemoryNotesEnabled()) return 'off';
  try {
    let note = composeSwarmNote(swarm, now);
    if (!note.worth) return 'nothing';
    if (lastHash.get(swarm.workspaceId) === note.hash) return 'unchanged';
    const hubs = await api.memoryHubsGet();
    const global = api.memoryGlobalHubState ? await api.memoryGlobalHubState() : null;
    let hub = pickHub(hubs, swarm.rootPath, global?.registered && global.path ? global.path : null);
    if (!hub) { swarmDebug('memory', 'no registered hub for this folder', swarm.workspaceId); return 'no-hub'; }
    const linked = await runNotes(api, hub, swarm, note.title);
    if (linked.length > 0) note = composeSwarmNote(swarm, now, linked);
    const same = (a: string, b: string) => a.replace(/\\/g, '/').replace(/\/+$/, '').trim().toLowerCase() === b.replace(/\\/g, '/').replace(/\/+$/, '').trim().toLowerCase();
    const write = async (title: string, body: string, wiki: boolean): Promise<void> => {
      let file: string | undefined;
      if (api.memoryKeepNote) {
        const kept = await api.memoryKeepNote(swarm.rootPath, title, body);
        if (!kept.ok || !kept.hub) throw new Error(kept.error ?? `Could not keep ${title}`);
        hub = kept.hub;
        file = kept.file;
      } else {
        const all = await api.memoryNotesGet();
        let id = all.find((n) => same(n.hub, hub!) && same(n.title, title))?.id;
        if (!id) {
          const made = await api.memoryNoteCreate(hub!, title);
          if (!made.ok || !made.id) throw new Error(made.error ?? `Could not create ${title}`);
          id = made.id;
        }
        const saved = await api.memoryNoteSave(id, title, body);
        if (!saved.ok) throw new Error(saved.error ?? `Could not save ${title}`);
        file = basename(id);
      }
      if (wiki) {
        if (!file) {
          const all = await api.memoryNotesGet();
          const saved = all.find((n) => same(n.hub, hub!) && same(n.title, title));
          if (saved) file = saved.file ?? basename(saved.id);
        }
        const currentHubs = await api.memoryHubsGet();
        const section = areaSectionId(currentHubs.find((h) => same(h.path, hub!))?.sections, AREA_WIKI);
        if (!file || !section) throw new Error(`Cannot locate the saved note or Wiki section for ${title}`);
        const assigned = await api.memorySectionAssign(hub!, file, section);
        if (!assigned.ok) throw new Error(`Could not file ${title} in Wiki`);
      }
    };
    for (const page of [...note.continuations].reverse()) await write(page.title, page.body, true);
    await write(note.title, note.body, true);
    const outcomeLine = /^## Outcome\n\n(.+)$/m.exec(note.body)?.[1] ?? '';
    const all = await api.memoryNotesGet();
    const project = all.find((n) => same(n.hub, hub!) && same(n.title, note.projectTitle));
    const current = project ? await api.memoryNoteGet(project.id) : null;
    if (project && !current) throw new Error(`Could not read the existing project note ${note.projectTitle}`);
    const cur = current?.body ?? '';
    const next = projectNoteBody(cur, note.title, outcomeLine);
    if (next !== cur) await write(note.projectTitle, next, false);
    lastHash.set(swarm.workspaceId, note.hash);
    swarmDebug('memory', { written: note.title, hub, pages: 1 + note.continuations.length }, swarm.workspaceId);
    return 'written';
  } catch (e) {
    swarmDebug('memory', { failed: e instanceof Error ? e.message : String(e) }, swarm.workspaceId);
    return 'failed';
  }
}

export function resetSwarmMemoryKeeper(): void { lastHash.clear(); }
