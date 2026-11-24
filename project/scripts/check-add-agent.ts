import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as prompts from '../src/renderer/lib/swarm/prompts';
import * as scope from '../src/renderer/lib/swarm/scope';
import * as types from '../src/renderer/lib/swarm/types';
import { getAgentCli } from '../src/shared/agent-clis';

const roster = [{ label: 'Coordinator 1', role: 'coordinator' as const }, { label: 'Builder', role: 'builder' as const }, { label: 'builder 2', role: 'builder' as const }];
const cfg = { role: 'builder' as const, agentType: 'codex', label: 'Builder', model: 'my-model', effort: 'high', autoApprove: true, launchMode: 'plan' as const, roleBrief: 'Check the UI.' };
const resolved = prompts.addedAgentConfig(cfg, roster);
assert.equal(resolved.label, 'Builder 3');
assert.equal(resolved.roleBrief, 'Odgovaraš agentu Coordinator 1. Check the UI.');
assert.equal(resolved.model, cfg.model); assert.equal(resolved.effort, cfg.effort);
assert.equal(resolved.launchMode, 'plan'); assert.equal(resolved.autoApprove, true);
assert.equal(prompts.addedAgentConfig({ ...cfg, replyTo: 'Builder' }, roster).roleBrief, 'Odgovaraš agentu Builder. Check the UI.');
assert.throws(() => prompts.addedAgentConfig({ ...cfg, replyTo: 'Missing' }, roster));
for (const label of ['..', '@operator', 'a/b', 'a\\b', 'CON', 'a\nb']) assert.throws(() => prompts.addedAgentConfig({ ...cfg, label }, roster));
const originalBoard = '# Original board\n\n## Completed Work Log\n\nExisting work with exact text.\n';
const appended = prompts.appendAgentBoardSection(originalBoard, resolved);
assert(appended.startsWith(originalBoard.trimEnd()));
assert(appended.includes('## Builder 3')); assert(appended.includes(resolved.roleBrief!));
assert.equal(prompts.appendAgentBoardSection(appended, resolved), appended);
const brief = prompts.buildSwarmBoardPromptPrefix({ rootPath: 'D:\\mock', swarmScopeId: 'scope', agentLabel: resolved.label,
  role: resolved.role, roleBrief: resolved.roleBrief, goal: 'Ship it', allAgents: roster });
assert(brief.includes(resolved.roleBrief!), 'Reporting instructions reach normal-role launch prompts');

async function main() {
  const originalAgent = { id: 'old', workspaceId: 'ws', ...roster[0], agentType: 'claude', status: 'running', sessionId: 'keep-session',
    autoApprove: false, launchMode: 'normal', paneId: 'keep-pane', createdAt: 1, lastActivityAt: 1, swarmScopeId: 'scope' };
  let record: any = { workspaceId: 'ws', rootPath: 'D:\\mock', createdAt: 1, agents: [originalAgent], name: 'Mock', goal: 'Ship it' };
  let board = originalBoard;
  let maximum = 100;
  const synced: any[] = []; const launched: any[] = []; const mails: any[] = []; const errors: string[] = [];
  const store = { getState: () => ({
    swarms: { ws: record },
    addAgent: (_ws: string, agent: unknown) => { record = { ...record, agents: [...record.agents, agent] }; },
    removeAgent: (_ws: string, id: string) => { record = { ...record, agents: record.agents.filter((a: { id: string }) => a.id !== id) }; },
    updateAgent: () => {},
  }), subscribe: () => () => {} };
  const imports: Record<string, unknown> = {
    '../../stores/swarm-store': { useSwarmStore: store },
    './prompts': prompts, './types': types, './scope': scope,
    '../../../shared/agent-clis': { getAgentCli },
    '../../stores/resource-store': { useResourceStore: { getState: () => ({ snapshot: { settings: { maxLogicalAgents: maximum } } }) } },
    '../../stores/toast-store': { useToastStore: { getState: () => ({ addToast: (_type: string, text: string) => errors.push(text) }) } },
    './mailbox': { syncSwarmMailboxAgents: async (_root: string, _scope: string, agents: unknown[]) => { synced.push(agents); } },
    './fs': { readFile: async () => board, writeFile: async (_path: string, text: string) => { board = text; } },
    './menu-tail': { createMenuTailKeeper: () => ({}) },
    '../witness-probe': { createWitnessProbe: () => ({}) },
    './agent-focus': { installAgentFocusRecorder: () => {} },
    '../browser/open-url': { registerAgentSessionSource: () => {}, installAgentUrlWatcher: () => {} },
  };
  const source = readFileSync('src/renderer/lib/swarm/controller.ts', 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/import\.meta/g, '({})');
  const exports: any = {};
  runInNewContext(compiled, { exports, require: (name: string) => imports[name] ?? {}, console, crypto });
  const controller = exports.swarmController;
  const actualLaunchClaimed = controller.launchClaimed.bind(controller);
  controller.launchAgents = async (...args: unknown[]) => {
    launched.push(args);
    const ids = args[1] as string[];
    record = { ...record, agents: record.agents.map((a: { id: string }) => (ids.includes(a.id) ? { ...a, sessionId: `session-${a.id}`, status: 'running' } : a)) };
  };
  controller.continueMission = () => {};
  controller.sendOperatorMessage = async (...args: unknown[]) => { mails.push(args); };
  const id = await controller.addAgent('ws', cfg);
  assert(id); assert.equal(record.agents.length, 2);
  assert.equal(record.agents[0], originalAgent, 'An existing session and pane are untouched');
  assert.equal(record.agents[1].model, cfg.model); assert.equal(record.agents[1].effort, cfg.effort);
  assert.equal(record.agents[1].roleBrief, resolved.roleBrief);
  assert.equal(synced[0].length, 2); assert(board.includes(`## ${record.agents[1].label}`));
  assert.equal(launched.length, 1); assert.equal(launched[0][1].length, 1); assert.equal(launched[0][1][0], id);
  assert.equal(launched[0][2].fresh, true); assert.equal(launched[0][2].preserveMailbox, true);
  assert.equal(mails[0][1], '@all'); assert(mails[0][2].includes(record.agents[1].label));
  assert.equal(errors.length, 0);
  const before = record.agents.length;
  controller.launchAgents = async (...args: unknown[]) => { launched.push(args); };
  await assert.rejects(controller.addAgent('ws', { ...cfg, label: 'Never Starts' }), /did not start|cancelled/);
  assert.equal(record.agents.length, before, 'a failed add leaves the roster as it was');
  controller.launchAgents = async (...args: unknown[]) => {
    launched.push(args);
    const ids = args[1] as string[];
    record = { ...record, agents: record.agents.map((a: { id: string }) => (ids.includes(a.id) ? { ...a, sessionId: `session-${a.id}`, status: 'running' } : a)) };
  };
  const launchedSoFar = launched.length;
  maximum = record.agents.length;
  assert.equal(await controller.addAgent('ws', cfg), null); assert.equal(launched.length, launchedSoFar);
  assert.equal(errors.length, 1);
  let preserve = false;
  controller.prepareMailbox = async (_ws: string, _s: unknown, _scope: string, keep: boolean) => { preserve = keep; return false; };
  const added = record.agents[1];
  const claim = new AbortController();
  controller.launchAborts.set(added.id, claim);
  await actualLaunchClaimed('ws', record, 'scope', [added], new Set(), controller.launchEpoch.get('ws') ?? 0, new Map([[added.id, claim]]), { fresh: true, preserveMailbox: true });
  controller.launchAborts.delete(added.id);
  assert(preserve, 'Actual launch preparation preserves existing mission files for a fresh added agent');
  console.log('PASS added agent: unique safe label, reporting brief, full config, existing board/session preservation, roster sync, exactly one fresh launch, preserved mailbox, operator broadcast and logical limit. Mock bridge only.');
}
void main().catch((e) => { console.error(e); process.exitCode = 1; });
