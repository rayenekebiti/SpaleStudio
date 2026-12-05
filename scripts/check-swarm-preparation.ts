import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { cliPreparationActivity } from '../src/renderer/lib/swarm/resource-scheduling';
import { agentWorkState, shownAgentStatus } from '../src/renderer/components/swarm/swarm-ui';

const noop = () => undefined;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const until = async (test: () => boolean) => {
  for (let i = 0; i < 100; i++) { if (test()) return; await tick(); }
  throw new Error('Fixture did not reach the expected boundary');
};
function load(path: string, deps: Record<string, any>, controller = false): any {
  let source = readFileSync(new URL(path, import.meta.url), 'utf8');
  if (controller) source = source.slice(0, source.indexOf('export const swarmController ='))
    .replace('class SwarmController {', 'export class SwarmController {');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports: any = {};
  new Function('require', 'exports', code)(() => new Proxy({}, { get: (_t, name) => deps[String(name)] ?? noop }), exports);
  return exports;
}
function fixture() {
  let record: any = { workspaceId: 'w', rootPath: 'D:/fixture', status: 'active', messages: [], tasks: [], agents: [
    { id: 'a', workspaceId: 'w', label: 'Builder 1', role: 'builder', agentType: 'codex', status: 'idle' },
  ] };
  let progress: ((value: any) => void) | undefined, resolvePreparation!: (value: any) => void, rejectAdmission!: (error: Error) => void;
  let requests = 0;
  const deps: Record<string, any> = {
    effectiveSwarmMode: (config: any) => config, loadSwarmPermissions: async () => {},
    AGENT_CLI_BY_ID: { codex: { name: 'Codex', installHint: 'INSTALL_CODEX_HINT', resumeStrategy: 'native-id' } },
    prepareAgentCli: async (_agent: string, callback: (value: any) => void) => {
      progress = callback;
      return new Promise(resolve => { resolvePreparation = resolve; });
    },
    awaitResourceAdmission: async (_request: any, _signal: any, onQueued: (reason: string) => void) => {
      requests++; onQueued('Fixture: preserving Windows commit reserve');
      return new Promise((_resolve, reject) => { rejectAdmission = reject; });
    },
    swarmPaths: () => ({}), buildResourceProfile: () => ({}),
    useSwarmStore: { getState: () => ({ swarms: { w: record }, updateAgent: (_w: string, id: string, patch: any) => {
      record = { ...record, agents: record.agents.map((a: any) => a.id === id ? { ...a, ...patch } : a) };
    } }) },
    useTerminalStore: { getState: () => ({ sessions: [] }) },
    useToastStore: { getState: () => ({ addToast: noop }) },
    createMenuTailKeeper: () => ({ tail: noop }), createWitnessProbe: () => ({ probe: async () => 'active' }),
    prepareSwarmHistory: async () => ({}), saveSwarm: async () => {}, cliPreparationActivity,
    useSettingsStore: { getState: () => ({ settings: { terminal: {} } }) },
    detectShellType: () => 'cmd', agentEnv: () => ({}), buildAgentCommand: () => ({ type: 'single', command: 'fixture-codex' }),
  };
  deps.freezeQueuedLaunch = load('../src/renderer/lib/resource-launch-witness.ts', {}).freezeQueuedLaunch;
  (globalThis as any).window = { spalestudio: {
    terminalDetectShells: async () => [{ id: 'cmd', name: 'Command Prompt', path: 'C:/Windows/System32/cmd.exe', isDefault: true }],
    automationInternalLaunchWitness: async () => ({ grant: null, args: [] }),
  } };
  const launcher = load('../src/renderer/lib/swarm/launcher.ts', deps);
  deps.spawnSwarmAgentWithRetry = launcher.spawnSwarmAgent;
  deps.SwarmSpawnError = launcher.SwarmSpawnError;
  const { SwarmController } = load('../src/renderer/lib/swarm/controller.ts', deps, true);
  const controller = new SwarmController();
  controller.buildPrompt = () => 'Fixture only';
  controller.scopeOf = () => 'fixture-scope';
  const abort = new AbortController();
  controller.launchAborts.set('a', abort);
  const pending = controller.spawnOne('w', 'a', abort);
  return { controller, abort, pending, agent: () => record.agents[0], requests: () => requests,
    prepared: () => !!progress, emit: (value: any) => progress?.({ agent: 'codex', installed: true, updatedAt: Date.now(), ...value }),
    resolve: (value: any) => resolvePreparation(value), failAdmission: () => rejectAdmission(new Error('Fixture launch stopped')),
  };
}
async function main() {
  const f = fixture();
  await until(f.prepared);
  assert.equal(f.requests(), 0);
  assert.equal(f.agent().scheduling, undefined, 'Preparation is not a resource queue');
  assert.equal(f.agent().resourceReason, undefined);
  assert.equal(shownAgentStatus(f.agent()), 'spawning', 'Preparing a CLI is not done');
  f.emit({ state: 'updating', phase: 'downloading', progress: 42, progressKind: 'bytes', message: 'Downloading package' });
  assert.match(f.agent().activityText, /Updating Codex.*download 42%/);
  assert.equal(agentWorkState(f.agent()).label, undefined, 'No false waiting-for-next-task caption during preparation');
  assert.equal(agentWorkState(f.agent()).text, f.agent().activityText);
  f.emit({ state: 'updating', phase: 'installing', progress: null, progressKind: null });
  assert.doesNotMatch(f.agent().activityText, /%/, 'Unknown native progress must not invent a percentage');
  f.emit({ state: 'updating', phase: 'verifying', progress: 90, progressKind: 'steps', message: 'Verifying version' });
  assert.match(f.agent().activityText, /update steps 90%/);
  f.emit({ state: 'ready', phase: 'ready', progress: 100, progressKind: 'steps' });
  assert.match(f.agent().activityText, /Launching Builder 1/);
  f.resolve({ file: 'fixture-codex.exe', args: [], resolvedFrom: 'fixture-codex.exe' });
  await until(() => f.requests() === 1);
  assert.equal(f.agent().scheduling, 'queued', 'Only a native admission denial sets the resource queue');
  assert.equal(shownAgentStatus(f.agent()), 'queued');
  assert.equal(f.agent().resourceReason, 'Fixture: preserving Windows commit reserve');
  f.failAdmission(); await f.pending;
  assert.equal(f.agent().status, 'error');
  assert.equal(f.agent().resourceReason, undefined, 'Failure clears an obsolete resource reason');

  for (const error of ['Codex update pending after failed attempt', 'not-found']) {
    const failed = fixture(); await until(failed.prepared); failed.resolve({ error }); await failed.pending;
    assert.equal(failed.requests(), 0);
    assert.equal(failed.agent().errorMessage.includes('INSTALL_CODEX_HINT'), error === 'not-found', 'Update failures must not claim Codex needs installing');
  }
  const stopped = fixture(); await until(stopped.prepared);
  const previous = stopped.agent().activityText;
  stopped.abort.abort();
  stopped.emit({ state: 'updating', phase: 'downloading', progress: 99, progressKind: 'bytes' });
  assert.equal(stopped.agent().activityText, previous, 'Cancelled preparation cannot repaint the agent');
  stopped.resolve({ file: 'fixture-codex.exe', args: [] }); await stopped.pending;
  assert.equal(stopped.requests(), 0);
  assert.equal(shownAgentStatus({ status: 'standby' }), 'standby');
  console.log('PASS: native preparation progress reaches real controller, no false resource queue, true denial preserved, no false install advice, unknown percentages and cancellation handled.');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
