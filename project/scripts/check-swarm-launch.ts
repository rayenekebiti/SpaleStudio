import assert from 'node:assert/strict';
import { lazyWorkerIds } from '../src/renderer/lib/swarm/lifecycle';
import { initialWorkers } from '../src/renderer/lib/swarm/resource-scheduling';

async function main() {
  const roster = [{ id: 'c', role: 'coordinator' }, { id: 's', role: 'scout' }, { id: 'b', role: 'builder' },
    { id: 'r', role: 'reviewer' }, { id: 'v', role: 'verifier' }, { id: 'x', role: 'custom' }] as const;
  assert.deepEqual(initialWorkers([...roster]), ['c']);
  assert.deepEqual(lazyWorkerIds([...roster]), ['s', 'b', 'r', 'v', 'x']);
  const closed: string[] = [];
  const writes: string[] = [];
  let starts = 0;
  let creates = 0;
  let created!: (value: unknown) => void;
  let hubReady!: (value: unknown) => void;
  let atHub!: () => void;
  const api = {
    resourceRequest: async ({id}:{id:string}) => ({status:'admitted',ticket:id,reason:''}),
    resourceCancel: async () => {},
    onResourceUpdate: () => () => {},
    terminalCheckAgentStart: async () => ({ok:true}),
    terminalDetectShells: async () => [{ id: 'cmd', name: 'Command Prompt', path: 'C:/Windows/System32/cmd.exe', isDefault: true }],
    automationInternalLaunchWitness: async () => ({ grant: null, args: [] }),
    terminalCreate: () => { creates++; return new Promise((resolve) => { created = resolve; }); },
    terminalStart: () => { starts++; },
    terminalClose: (id: string) => { closed.push(id); },
    terminalWrite: (_id: string, text: string) => { writes.push(text); },
    onTerminalData: () => () => {},
    swarmMkdirAll: async () => ({ success: true }),
    swarmWriteFile: async () => ({ success: true }),
    clineHubEnsure: () => { atHub(); return new Promise((resolve) => { hubReady = resolve; }); },
  };
  Object.assign(globalThis, { window: { spalestudio: api, addEventListener: () => {}, removeEventListener: () => {} } });
  const Module = await import('node:module');
  const loader = Module.default as any;
  const realLoad = loader._load;
  const inert: any = new Proxy(function () {}, { get: (_t, k) => k === Symbol.toPrimitive ? () => 'inert' : k === 'then' ? undefined : k === '__esModule' ? true : inert, apply: () => inert, construct: () => inert });
  loader._load = function (request: string, ...rest: unknown[]) {
    if (request === 'flexlayout-react') return inert;
    return realLoad.call(this, request, ...rest);
  };
  const { spawnSwarmAgentWithRetry } = await import('../src/renderer/lib/swarm/launcher');
  const { useTerminalStore } = await import('../src/renderer/stores/terminal-store');
  const input = {
    workspaceId: 'probe', rootPath: 'D:\\probe', scopeId: '13158eb7985464', index: 0,
    prompt: 'Initial mission', config: { agentType: 'cline', label: 'Scout 1', role: 'scout' as const, autoApprove: false, launchMode: 'normal' as const },
  };
  const session = (id: string) => ({ id, type: 'terminal', shell: 'cmd.exe', cwd: 'D:\\probe', pid: 123, name: 'Scout 1' });
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  const before = new AbortController(); before.abort();
  await assert.rejects(spawnSwarmAgentWithRetry({ ...input, signal: before.signal }), { name: 'AbortError' });
  assert.equal(creates, 0);

  const duringCreate = new AbortController();
  const late = spawnSwarmAgentWithRetry({ ...input, signal: duringCreate.signal });
  const rejectedLate = assert.rejects(late, /Terminal launch cancelled/);
  await tick();
  duringCreate.abort();
  created(session('late'));
  await rejectedLate;
  assert.deepEqual(closed, ['late']);
  assert.equal(starts, 0, 'a late creation is closed before starting');
  assert.equal(creates, 1, 'cancellation is never retried');
  assert.equal(useTerminalStore.getState().sessions.length, 0);

  const duringWarmup = new AbortController();
  const reachedHub = new Promise<void>((resolve) => { atHub = resolve; });
  const warming = spawnSwarmAgentWithRetry({ ...input, signal: duringWarmup.signal });
  const rejectedWarmup = assert.rejects(warming, { name: 'AbortError' });
  await tick(); created(session('warming'));
  await reachedHub;
  assert.equal(starts, 1);
  duringWarmup.abort();
  await tick();
  assert.deepEqual(closed, ['late', 'warming'], 'close retires the terminal without waiting for warmup');
  assert.equal(useTerminalStore.getState().sessions.length, 0);
  hubReady({ running: true });
  await rejectedWarmup;
  assert.equal(creates, 2);
  assert.deepEqual(writes, [], 'a closed workspace never receives the launch command or mission');
  assert.deepEqual(closed, ['late', 'warming'], 'each cancelled session closes once');
  console.log('PASS: cancelled before create, late session cleanup, immediate warmup close, no launch/retry after close.');
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });
