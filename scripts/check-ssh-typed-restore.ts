// A terminal that was inside an ssh typed by hand, to a computer that is not saved, comes back into it after a
// restart: the tile keeps how that ssh got there, the line that opens it again is built only from parts that can
// be typed back safely, its password question is answered natively (never from here), and the agent that ran
// there is continued in the folder its prompt had shown. The native half is tested in src-tauri/src/term.rs
// (`answer_ssh_typed_from`, `keep_taken_answers`) and src-tauri/src/sshtyped.rs.
import type { SshTypedReach, TerminalRuntimeSnapshot, TerminalSession } from '../src/shared/types';

async function main() {
  const written: Array<{ id: string; data: string }> = [];
  const typedAnswers: string[] = [];
  const savedAnswers: string[] = [];
  let reach: Record<string, unknown> | null = null;
  let reachAsked = 0;
  let runtime: TerminalRuntimeSnapshot[] = [];
  const api: Record<string, unknown> = {
    terminalRuntimeStates: async () => runtime,
    terminalWrite: async (id: string, data: string) => { written.push({ id, data }); return true; },
    terminalSshTyped: async (id: string) => { typedAnswers.push(id); return true; },
    terminalSshPassword: async (id: string) => { savedAnswers.push(id); return true; },
    terminalSshReach: async () => { reachAsked++; return reach; },
  };
  (globalThis as { window?: unknown }).window = {
    spalestudio: new Proxy(api, { get: (target, key) => (key in target ? target[key as string] : typeof key === 'string' && key.startsWith('on') ? () => () => { } : async () => null) }),
    setTimeout, clearTimeout,
    addEventListener() { }, removeEventListener() { },
    matchMedia: () => ({ matches: false, addEventListener() { }, removeEventListener() { } }),
  };
  const Module = await import('node:module');
  const loader = Module.default as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
  const realLoad = loader._load;
  const inert: unknown = new Proxy(function () { }, { get: (_target, key) => (key === 'then' ? undefined : key === '__esModule' ? true : inert), apply: () => inert });
  loader._load = function (this: unknown, request: string, ...rest: unknown[]) { return request === 'flexlayout-react' ? inert : realLoad.call(this, request, ...rest); };

  const { typedSshLine, folderToReturnTo, lineInFolder, continuedAgentLine } = await import('../src/renderer/lib/ssh-computers');
  const { getAgentCli } = await import('../src/shared/agent-clis');
  const { terminalRemote } = await import('../src/renderer/stores/terminal-remote-store');
  const { expectSshLaunch, sshLaunchSettled, sshLaunchLostSight, nameTileForRemote, noteRemoteAgent, notePromptSeen, remoteAgentEnded, sshLaunchPending } = await import('../src/renderer/lib/ssh-launch');
  const { observeTerminalRemotes, noteRemoteSeen, notePromptPlace } = await import('../src/renderer/stores/terminal-remote-store');
  const { useTerminalStore } = await import('../src/renderer/stores/terminal-store');
  const { useSettingsStore } = await import('../src/renderer/stores/settings-store');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const wait = (ms = 20) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  // The line that opens the same ssh again.
  check('address alone', typedSshLine({ host: 'lab-pc' }) === 'ssh lab-pc', typedSshLine({ host: 'lab-pc' }));
  check('user, port, key, config file and jump host, as that ssh named them',
    typedSshLine({ host: 'lab-pc', user: 'me', port: 2222, keyFile: 'C:\\Users\\me\\.ssh\\id_lab', configFile: 'C:\\Users\\me\\.ssh\\lab config', jump: 'me@gate-pc:2200' })
      === 'ssh -p 2222 -i "C:\\Users\\me\\.ssh\\id_lab" -F "C:\\Users\\me\\.ssh\\lab config" -J me@gate-pc:2200 me@lab-pc',
    typedSshLine({ host: 'lab-pc', user: 'me', port: 2222, keyFile: 'C:\\Users\\me\\.ssh\\id_lab', configFile: 'C:\\Users\\me\\.ssh\\lab config', jump: 'me@gate-pc:2200' }));
  check('an IPv6 address', typedSshLine({ host: 'fe80::1', user: 'me' }) === 'ssh me@fe80::1');
  check('port 0 is no port', typedSshLine({ host: 'lab-pc', port: 0 }) === 'ssh lab-pc');
  const unsafe: SshTypedReach[] = [
    { host: '' }, { host: '-oProxyCommand=calc' }, { host: 'lab-pc;calc' }, { host: 'lab pc' }, { host: 'lab-pc', user: '-l root' },
    { host: 'lab-pc', user: 'me;calc' }, { host: 'lab-pc', port: 70000 }, { host: 'lab-pc', port: 1.5 },
    { host: 'lab-pc', jump: '-oProxyCommand=calc' }, { host: 'lab-pc', jump: 'gate pc' }, { host: 'lab-pc', jump: 'gate$(calc)' },
    { host: 'lab-pc', keyFile: 'C:\\keys\\id" -oProxyCommand="calc' }, { host: 'lab-pc', keyFile: 'C:\\keys\\id&calc' },
    { host: 'lab-pc', configFile: 'C:\\cfg`calc`' }, { host: 'lab-pc', configFile: 'C:\\cfg|calc' },
  ];
  for (const bad of unsafe) check(`not typed back: ${JSON.stringify(bad)}`, typedSshLine(bad) === null, typedSshLine(bad));

  // The folder an agent is put back in.
  for (const good of ['~', '~/proj', '/srv/app-2', 'C:\\Users\\me\\proj', '/home/me/my.proj_1']) check(`a whole path: ${good}`, folderToReturnTo(good) === good, folderToReturnTo(good));
  for (const bad of ['', 'proj', 'my proj', '~/my proj', '~/a;calc', '~/$(calc)', '~/a&&calc', '/srv/`x`', "~/it's", '~/"q"', '~/a|b', `~/${'a'.repeat(240)}`]) {
    check(`not a folder to go back to: ${JSON.stringify(bad.slice(0, 24))}`, folderToReturnTo(bad) === null, folderToReturnTo(bad));
  }
  const line = 'codex resume --last || codex';
  check('a POSIX prompt: the agent starts only in that folder', lineInFolder(line, '~/proj', 'me@lab-pc:~$') === 'cd ~/proj && { codex resume --last || codex; }', lineInFolder(line, '~/proj', 'me@lab-pc:~$'));
  check('PowerShell', lineInFolder('codex resume --last; if (-not $?) { codex }', 'C:\\Users\\me\\proj', 'PS C:\\Users\\me>') === "Set-Location 'C:\\Users\\me\\proj'; if ($?) { codex resume --last; if (-not $?) { codex } }",
    lineInFolder('codex resume --last; if (-not $?) { codex }', 'C:\\Users\\me\\proj', 'PS C:\\Users\\me>'));
  check('cmd', lineInFolder(line, 'C:\\Users\\me\\proj', 'C:\\Users\\me>') === 'cd /d "C:\\Users\\me\\proj" && (codex resume --last || codex)', lineInFolder(line, 'C:\\Users\\me\\proj', 'C:\\Users\\me>'));
  check('the home folder needs no step', lineInFolder(line, '~', 'me@lab-pc:~$') === line && lineInFolder(line, undefined, 'me@lab-pc:~$') === line);

  // A tile and its hand-typed ssh.
  const tile = (id: string): TerminalSession => ({ id, name: 'Terminal', cwd: 'C:\\work', type: 'terminal', isActive: true, createdAt: 1 } as unknown as TerminalSession);
  useTerminalStore.setState({ sessions: [tile('t1'), tile('t2'), tile('t3')] });
  await useSettingsStore.getState().updateSettings({ sshComputers: [{ id: 'desk', name: 'Desk', host: 'desk-pc', user: 'me' }] } as never).catch(() => { });
  useSettingsStore.setState((state) => ({ settings: { ...state.settings, sshComputers: [{ id: 'desk', name: 'Desk', host: 'desk-pc', user: 'me' }] } }) as never);
  const sessionOf = (id: string) => useTerminalStore.getState().sessions.find((s) => s.id === id);
  const inSsh = (id: string, processId: string, host: string) => {
    runtime = [...runtime.filter((row) => row.id !== id), { id, state: 'shell', remote: { kind: 'ssh', processId, host, user: 'me' } } as unknown as TerminalRuntimeSnapshot];
    observeTerminalRemotes(runtime, ['t1', 't2', 't3']);
  };
  const outOfSsh = (id: string) => {
    runtime = [...runtime.filter((row) => row.id !== id), { id, state: 'shell', remote: null } as unknown as TerminalRuntimeSnapshot];
    observeTerminalRemotes(runtime, ['t1', 't2', 't3']);
  };

  reach = { host: 'lab-pc', user: 'me', port: 2222, keyFile: '', jump: 'me@gate-pc', configFile: '' };
  inSsh('t1', '41:7', 'lab-pc');
  noteRemoteSeen('t1', '41:7', { folder: '~/proj', host: 'lab-pc', user: 'me' });
  notePromptPlace('t1', '41:7', { host: 'lab-pc', user: 'me' });
  nameTileForRemote('t1');
  await wait();
  check('the tile keeps how its ssh got there and the folder its prompt shows',
    same(sessionOf('t1')?.sshTyped, { host: 'lab-pc', user: 'me', port: 2222, jump: 'me@gate-pc', folder: '~/proj' }), sessionOf('t1')?.sshTyped);
  check('and holds no saved computer', sessionOf('t1')?.ssh === undefined, sessionOf('t1')?.ssh);
  nameTileForRemote('t1'); nameTileForRemote('t1');
  await wait();
  check('the native side is asked once for one ssh', reachAsked === 1, reachAsked);
  noteRemoteAgent('t1', 'codex');
  check('with the agent started there', sessionOf('t1')?.sshTyped?.cli === 'codex' && sessionOf('t1')?.sshTyped?.folder === '~/proj', sessionOf('t1')?.sshTyped);
  // The agent's own screen is not a prompt: the folder stays the one shown before it started.
  noteRemoteSeen('t1', '41:7', { folder: '~/elsewhere' });
  nameTileForRemote('t1');
  check('the folder is the one the agent was started in', sessionOf('t1')?.sshTyped?.folder === '~/proj', sessionOf('t1')?.sshTyped);
  remoteAgentEnded('t1');
  check('the agent ended: the tile is a shell there again', sessionOf('t1')?.sshTyped?.cli === undefined && sessionOf('t1')?.sshTyped?.host === 'lab-pc', sessionOf('t1')?.sshTyped);
  nameTileForRemote('t1');
  check('and follows the prompt again', sessionOf('t1')?.sshTyped?.folder === '~/elsewhere', sessionOf('t1')?.sshTyped);
  // Gone on from there (another ssh, su): an agent started now is not where the ssh went, and is not kept.
  notePromptPlace('t1', '41:7', { host: 'inner-pc', user: 'root' });
  noteRemoteAgent('t1', 'claude');
  check('an agent a hop further is not what the tile comes back to', sessionOf('t1')?.sshTyped?.cli === undefined, sessionOf('t1')?.sshTyped);
  remoteAgentEnded('t1');

  // A saved computer's tile keeps its saved computer, not this.
  reach = { host: 'desk-pc', user: 'me', port: 0, keyFile: '', jump: '', configFile: '' };
  inSsh('t2', '52:9', 'desk-pc');
  nameTileForRemote('t2');
  await wait();
  check('a saved computer is kept as that', sessionOf('t2')?.ssh?.computer === 'desk' && sessionOf('t2')?.sshTyped === undefined, sessionOf('t2'));

  // The ssh ended: the tile is a plain terminal again.
  outOfSsh('t1');
  sshLaunchLostSight('t1');
  await wait(1700);
  check('back on this computer the tile keeps no ssh', sessionOf('t1')?.sshTyped === undefined, sessionOf('t1')?.sshTyped);

  // After a restart: the terminal was opened again with that ssh line.
  written.length = 0;
  const restored: SshTypedReach = { host: 'lab-pc', user: 'me', port: 2222, jump: 'me@gate-pc', folder: '~/proj', cli: 'codex' };
  expectSshLaunch('t3', { computerId: '', password: true, typed: restored, command: 'codex resume --last', fallback: 'codex', folder: '~/proj', cliId: 'codex' });
  check('the tile knows its ssh before the sign-in is over', same(sessionOf('t3')?.sshTyped, restored) && sessionOf('t3')?.ssh === undefined, sessionOf('t3'));
  reach = { host: 'lab-pc', user: 'me', port: 2222, keyFile: '', jump: 'me@gate-pc', configFile: '' };
  inSsh('t3', '63:2', 'lab-pc');
  sshLaunchSettled('t3', "me@gate-pc's password: ");
  sshLaunchSettled('t3', "me@lab-pc's password: ");
  await wait();
  check('its password question goes to the native side, once', same(typedAnswers, ['t3']) && savedAnswers.length === 0, { typedAnswers, savedAnswers });
  check('nothing is typed from here at a question', written.length === 0, written);
  check('still waiting for the far side', sshLaunchPending('t3'));
  // Signed in. The first prompt shows the folder ssh starts in. The terminal hands that prompt to the launch
  // first and notes what it showed a moment later, after the launch line has gone out (menu/cwd-tracker.ts).
  sshLaunchSettled('t3', 'me@lab-pc:~$');
  await wait(60);
  notePromptSeen('t3', '63:2', { host: 'lab-pc', user: 'me', folder: '~' });
  nameTileForRemote('t3');
  await wait();
  check('at the prompt the agent is continued in its folder', same(written, [{ id: 't3', data: 'cd ~/proj && { codex resume --last || codex; }\r' }]), written);
  check('and the tile holds it', sessionOf('t3')?.sshTyped?.cli === 'codex' && !sshLaunchPending('t3'), sessionOf('t3')?.sshTyped);
  // The prompt it came back to showed the folder ssh starts in. The tile keeps the one its agent went on in, so
  // the next restart goes there too, and its header names it.
  check('the folder its agent was continued in is still the one it keeps', sessionOf('t3')?.sshTyped?.folder === '~/proj', sessionOf('t3')?.sshTyped);
  check('and the one its header shows', terminalRemote('t3')?.seen.folder === '~/proj' && terminalRemote('t3')?.seen.host === 'lab-pc', terminalRemote('t3')?.seen);
  // The agent left: the prompt is read as it stands again.
  remoteAgentEnded('t3');
  notePromptSeen('t3', '63:2', { host: 'lab-pc', user: 'me', folder: '~/other' });
  check('once the agent has left, the prompt says where the terminal is', terminalRemote('t3')?.seen.folder === '~/other', terminalRemote('t3')?.seen);

  // How each CLI goes on with its last conversation: its own word and flags after the fresh command, nothing else.
  check('Claude Code is continued by its flag', continuedAgentLine('claude', getAgentCli('claude')?.continueTemplate) === 'claude --continue');
  check('Codex by its own command', continuedAgentLine('codex', getAgentCli('codex')?.continueTemplate) === 'codex resume --last');
  check('flags given for the run stay before it', continuedAgentLine('codex --sandbox workspace-write', '{command} resume --last') === 'codex --sandbox workspace-write resume --last');
  for (const template of ['{command}', '{command} resume {id}', '{command}; rm -rf ~', '{command} --continue && calc', 'sh -c {command}', '{command} two words --flag', '{command} --flag=$(calc)', undefined]) {
    check(`a template of another shape continues nothing: ${template ?? '(none)'}`, continuedAgentLine('codex', template) === null, template);
  }
  check('nor does no command', continuedAgentLine('', '{command} --continue') === null && continuedAgentLine(null, '{command} --continue') === null);

  if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
  console.log('\nall passed');
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
