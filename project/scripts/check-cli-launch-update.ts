import assert from 'node:assert/strict';
import { buildAgentCommand, buildResumeCommand } from '../src/renderer/lib/swarm/command';
import { prepareAgentCli, resolveAgentCli, resolvedShellCommand } from '../src/renderer/lib/resource-provider';
import { useCliPreparationStore } from '../src/renderer/stores/cli-preparation-store';
import type { CliPreparationProgress } from '../src/shared/types';
async function main() {
  const resolution = { file: 'cmd.exe', args: ['/d', '/s', '/c', 'C:\\Users\\Other User\\tools\\codex.cmd'], resolvedFrom: 'C:\\Users\\Other User\\tools\\codex.cmd', managedUpdates: true };
  let prepares = 0, creates = 0, writes = 0;
  const api = { cliResolve: async () => resolution, cliPrepareLaunch: async () => { prepares++; return resolution; }, cliPreparationStatus: undefined as undefined | (() => Promise<CliPreparationProgress>), terminalCreate: async () => { creates++; }, terminalWrite: async () => { writes++; } };
  Object.assign(globalThis, { window: { spalestudio: api, addEventListener() {}, removeEventListener() {} } });
  await resolveAgentCli('codex'); assert.equal(prepares, 0, 'inventory is read-only');
  await prepareAgentCli('claude'); assert.equal(prepares, 0, 'other providers are unchanged');
  assert.equal((await prepareAgentCli('codex')), resolution); assert.equal(prepares, 1);
  let finish!: (value: typeof resolution) => void;
  let finishPoll!: (value: CliPreparationProgress) => void;
  let statusCalls = 0;
  const update: CliPreparationProgress = { agent: 'codex', state: 'updating', phase: 'downloading', progress: 37, progressKind: 'bytes', installed: true, version: '0.157.0', updatedAt: Date.now() + 100 };
  api.cliPrepareLaunch = () => { prepares++; return new Promise(resolve => { finish = resolve; }); };
  api.cliPreparationStatus = () => {
    statusCalls++;
    return statusCalls === 1 ? Promise.resolve(update) : new Promise(resolve => { finishPoll = resolve; });
  };
  const seenA: CliPreparationProgress[] = [], seenB: CliPreparationProgress[] = [];
  const first = prepareAgentCli('codex', value => seenA.push(value));
  const second = prepareAgentCli('codex', value => seenB.push(value));
  await new Promise(resolve => setTimeout(resolve, 340));
  assert.equal(prepares, 2, 'simultaneous Codex launches share one preparation');
  assert(seenA.some(value => value.progress === 37) && seenB.some(value => value.progress === 37), 'both waiting launches receive measured progress');
  assert.equal(useCliPreparationStore.getState().active.codex.progress, 37);
  finish(resolution); await Promise.all([first, second]);
  assert.equal(useCliPreparationStore.getState().active.codex, undefined, 'completion clears the global status');
  finishPoll({ ...update, progress: 99 });
  await Promise.resolve();
  assert.equal(useCliPreparationStore.getState().active.codex, undefined, 'late polling cannot resurrect a completed update');
  assert.equal(seenA.at(-1)?.state, 'ready');
  api.cliPreparationStatus = undefined;
  for (const shell of ['cmd', 'powershell', 'posix'] as const) {
    const input = { agentType: 'codex', shell, autoApprove: false, launchMode: 'normal' as const, prompt: 'Test mission', executablePath: resolution.resolvedFrom, managedUpdates: true };
    const command = buildAgentCommand(input); const line = command.type === 'single' ? command.command : command.launchCommand;
    assert.match(line, /check_for_update_on_startup=false/);
    assert.match(buildResumeCommand({...input,nativeId:'session-123'})!, /check_for_update_on_startup=false/);
    assert.equal(resolvedShellCommand(resolution,shell).split('check_for_update_on_startup=false').length,2);
    const unmanaged = buildAgentCommand({...input,managedUpdates:false});
    assert.doesNotMatch(unmanaged.type === 'single' ? unmanaged.command : unmanaged.launchCommand,/check_for_update_on_startup=/);
  }
  const Module = await import('node:module'); const loader = Module.default as any, realLoad = loader._load;
  const inert: any = new Proxy(function () {}, { get: (_t,k) => k === Symbol.toPrimitive ? ()=>'inert' : k === 'then' ? undefined : k === '__esModule' ? true : inert, apply:()=>inert });
  loader._load = function(request:string,...rest:unknown[]) { return request === 'flexlayout-react' ? inert : realLoad.call(this,request,...rest); };
  const { spawnSwarmAgentWithRetry } = await import('../src/renderer/lib/swarm/launcher');
  api.cliPrepareLaunch = async () => { throw Error('Codex update failed before launch'); };
  await assert.rejects(spawnSwarmAgentWithRetry({ workspaceId:'update-test',rootPath:'C:\\fixture',scopeId:'abc123',index:0,prompt:'Never send into a shell',config:{agentType:'codex',label:'Builder',role:'builder',autoApprove:false,launchMode:'normal'} }),/update failed before launch/);
  assert.equal(creates,0); assert.equal(writes,0);
  console.log('PASS managed direct/shell/resume commands, read-only discovery, provider isolation and failed-update PTY/prompt fencing');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
