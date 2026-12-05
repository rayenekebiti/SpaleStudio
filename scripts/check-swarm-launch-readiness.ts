import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { buildAgentCommand, buildResumeCommand } from '../src/renderer/lib/swarm/command';
import { launchFailure } from '../src/renderer/lib/swarm/launch-screen';
import type { CliResolveResult } from '../src/shared/types';

async function main() {
  const executablePath = 'C:\\Program Files\\Agent Tools\\opencode.cmd';
  const input = { agentType: 'opencode', nativeId: 'session_123', autoApprove: false, launchMode: 'normal' as const };
  const cmd = buildResumeCommand({ ...input, shell: 'cmd', executablePath });
  assert.ok(cmd?.includes(`if exist "${executablePath}"`));
  assert.ok(cmd?.includes(`("${executablePath}" --session session_123`), 'resume invokes the resolved shim directly');
  assert.ok(!cmd?.includes('where opencode'), 'resolved launches do not depend on PATH a second time');
  const ps = buildResumeCommand({ ...input, shell: 'powershell', executablePath });
  assert.ok(ps?.includes(`& '${executablePath}' --session session_123`));
  const script = buildResumeCommand({ ...input, shell: 'cmd', executablePath: 'C:\\Tools\\opencode.ps1' });
  assert.ok(script?.includes('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\\Tools\\opencode.ps1"'));
  const posix = buildResumeCommand({ ...input, shell: 'posix', executablePath: '/opt/Agent Tools/opencode' });
  assert.ok(posix?.includes("command -v '/opt/Agent Tools/opencode'"));
  assert.ok(posix?.includes("then '/opt/Agent Tools/opencode' --session session_123"));

  assert.equal(launchFailure(cmd!), null, 'echoed error branches are not emitted CLI errors');
  assert.equal(launchFailure("\r\n\x1b[31m[SpaleStudio] ERROR: 'opencode' CLI is not installed.\x1b[0m\r\n"), "[SpaleStudio] ERROR: 'opencode' CLI is not installed.");
  assert.equal(launchFailure('\r\n[SpaleStudio] ERROR: CLI not found.\r\n'), '[SpaleStudio] ERROR: CLI not found.', 'a session typed by an earlier build is still read');
  assert.equal(launchFailure('\r\n[SpaleStudio] CLI exited abnormally\r\n'), '[SpaleStudio] CLI exited abnormally');

  if (process.platform === 'win32') {
    const dir = resolve('.spale_build', 'launch-command-fixture', 'CLI with spaces (test)');
    mkdirSync(dir, { recursive: true });
    const shim = resolve(dir, 'opencode.cmd');
    writeFileSync(shim, '@echo off\r\necho LAUNCH_OK %*\r\n', 'utf8');
    const generated = buildResumeCommand({ ...input, shell: 'cmd', executablePath: shim });
    const launched = spawnSync(process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', generated!], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
    assert.equal(launched.status, 0, launched.stderr || launched.stdout);
    assert.match(launched.stdout, /LAUNCH_OK --session session_123/);
    assert.doesNotMatch(launched.stdout, /CLI is not installed|CLI not found|exited abnormally/);
    const fresh = buildAgentCommand({ ...input, prompt: 'Initial mission', shell: 'cmd', executablePath: shim });
    assert.equal(fresh.type, 'single');
    if (fresh.type === 'single') {
      const first = spawnSync(process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', fresh.command], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
      assert.equal(first.status, 0, first.stderr || first.stdout);
      assert.match(first.stdout, /LAUNCH_OK .*Initial mission/);
    }
  }

  const sinks = new Set<(id: string, text: string) => void>();
  const writes: string[] = [];
  const pastes: string[] = [];
  const closed: string[] = [];
  let creates = 0;
  let alive: boolean | null = null;
  let resolution: CliResolveResult = { error: 'not-found', agent: 'opencode' };
  let output: ((id: string, command: string) => void) | undefined;
  let submitOk = true;
  let queuedCommand = "";const intents=new Map<string,any>();
  const api = {
    resourceRequest:async(request:any)=>{queuedCommand=request.launchWitness?.shellCommand??queuedCommand;return {status:'admitted',ticket:'readiness',reason:''};},
    terminalDetectShells:async()=>[{id:'cmd',path:'cmd.exe',isDefault:true}],automationInternalLaunchWitness:async()=>({grant:null,args:[]}),
    terminalExecutionRequest:async(id:string,intent:any)=>{intents.set(id,intent);return {ok:true,lease:id};},terminalExecutionCancel:async()=>({ok:true}),
    terminalQueuedLaunch:async(id:string)=>{writes.push(queuedCommand);output?.(id,queuedCommand);return true;},
    resourceCancel:async()=>{},onResourceUpdate:()=>()=>{},terminalCheckAgentStart:async()=>({ok:true}),
    terminalCreate: async () => ({ id: `launch-probe-${++creates}`, type: 'terminal', shell: 'cmd.exe', cwd: 'D:\\probe', pid: 123, name: 'Coordinator' }),
    terminalStart: () => {},
    terminalClose: (id: string) => { closed.push(id); },
    terminalWrite: (id: string, text: string) => { writes.push(text); output?.(id, text); },
    terminalExecutionPaste: async (id: string) => { pastes.push(intents.get(id).text);return true; },
    terminalExecutionSubmit: async (id: string) => { if (!submitOk) return false; writes.push('\r'); output?.(id, '\r'); return true; },
    onTerminalData: (fn: (id: string, text: string) => void) => { sinks.add(fn); return () => sinks.delete(fn); },
    onTerminalExit: () => () => {},
    swarmProcessHasChildren: async () => alive,
    cliResolve: async () => resolution,
    swarmMkdirAll: async () => ({ success: true }),
    swarmWriteFile: async () => ({ success: true }),
  };
  Object.assign(globalThis, { window: { spalestudio: api, addEventListener: () => {}, removeEventListener: () => {} } });
  const moduleLoader = createRequire(import.meta.url)('node:module');
  const originalLoad = moduleLoader._load;
  const projectSignal = new AbortController().signal;
  moduleLoader._load = function(request: string, ...args: unknown[]) {
    if (request.endsWith('/enhanced-workspace-store')) return {
      useEnhancedWorkspaceStore: { getState: () => ({ currentWorkspaceId: 'probe' }), subscribe: () => () => {} },
      captureWorkspaceProjectContext: () => ({ signal: projectSignal, isCurrent: () => true }),
      isWorkspaceOpenInFlight: () => false,
    };
    return originalLoad.call(this, request, ...args);
  };
  const { pasteInstruction, spawnSwarmAgentWithRetry } = await import('../src/renderer/lib/swarm/launcher');
  moduleLoader._load = originalLoad;
  const { useTerminalStore } = await import('../src/renderer/stores/terminal-store');
  const spawn = {
    workspaceId: 'probe', rootPath: 'D:\\probe', scopeId: '13158eb7985464', index: 0,
    prompt: 'Initial mission', config: { agentType: 'opencode', label: 'Coordinator', role: 'coordinator' as const, autoApprove: false, launchMode: 'normal' as const },
    resume: { nativeId: 'session_123', catchUpNudge: 'Continue the mission' },
  };
  await assert.rejects(spawnSwarmAgentWithRetry(spawn), /OpenCode CLI is unavailable/);
  assert.equal(creates, 0, 'a known missing CLI never reserves or creates a PTY');
  assert.deepEqual(writes, [], 'an unresolved launch writes neither shell commands nor mission text');
  assert.deepEqual(pastes, []);
  assert.deepEqual(closed, []);
  assert.equal(useTerminalStore.getState().sessions.length, 0);

  resolution = { file: 'cmd.exe', args: ['/d', '/s', '/c', executablePath], resolvedFrom: executablePath };
  output = (id, command) => { setImmediate(() => { for (const sink of sinks) sink(id, `${command}\r\n[SpaleStudio] ERROR: CLI is not installed.\r\n`); }); };
  await assert.rejects(spawnSwarmAgentWithRetry(spawn), /CLI is not installed/);
  assert.equal(creates, 1, 'a launch guard failure is not retried');

  assert.equal(writes.length, 1, 'resume emits only its launch command when the guard fails');
  assert.equal(pastes.length, 0, 'resume never pastes catch-up text into the returned shell');
  assert.equal(useTerminalStore.getState().sessions.length, 0);

  await assert.rejects(spawnSwarmAgentWithRetry({ ...spawn, config: { ...spawn.config, agentType: 'kimi' }, resume: undefined }), /CLI is not installed/);
  assert.equal(creates, 2);
  assert.equal(writes.length, 2, 'a two-step launch never types its mission after a failed guard');
  assert.equal(pastes.length, 0);

  output = undefined;
  assert.equal(await pasteInstruction('unknown', undefined, 'Do not type into a shell'), 'skipped');
  assert.equal(await pasteInstruction('unknown', 123, 'Unknown child'), 'skipped');
  alive = false;
  assert.equal(await pasteInstruction('stopped', 123, 'Stopped child'), 'skipped');
  assert.equal(pastes.length, 0);
  alive = true;
  const last = pasteInstruction('just-stopped', 123, 'Last instruction');
  await new Promise(resolve => setTimeout(resolve, 50));
  alive = false;
  assert.equal(await last, 'skipped', 'a CLI that dies after the paste makes the delivery skipped');
  assert.equal(writes.length, 2, 'the Enter is suppressed when the CLI dies after paste');
  alive = true;
  assert.equal(await pasteInstruction('live', 123, 'Next instruction'), 'written');
  await new Promise(resolve => setTimeout(resolve, 650));
  assert.equal(writes.at(-1), '\r');
  assert.equal(pastes.at(-1), 'Next instruction');

  output = (id, command) => { setImmediate(() => { for (const sink of sinks) sink(id, `${command}\r\n> ready\r\n`); }); };
  alive = true; submitOk = false;
  const closedBefore = closed.length, createsBefore = creates;
  const kept = await spawnSwarmAgentWithRetry(spawn);
  assert.equal(kept.catchUpUndelivered, true, 'an unconfirmed catch-up is reported, not thrown');
  assert.equal(creates, createsBefore + 1);
  assert.equal(closed.length, closedBefore, 'the live resumed session is kept');
  assert.ok(pastes.includes('Continue the mission'), 'the catch-up was pasted and sits at the prompt');
  submitOk = true; alive = null;

  console.log('PASS: resolved shim launches in cmd; missing CLI and guard failures never retry or receive prompts; resumed/two-step launches await verification; paste and Enter require a live CLI.');
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
