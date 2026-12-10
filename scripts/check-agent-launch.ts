// What an agent's command line names for its run, how a command typed over ssh is found on the line, and an
// ssh's own question for a password being noticed. The same command lines are read on the native side by
// `command_agent` in src-tauri/src/terminal_runtime.rs; both walk scripts/agent-command-cases.json, so the two
// readers keep the same cases.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TerminalRemote, TerminalRuntimeSnapshot } from '../src/shared/types';

async function main() {
  const asked: Array<{ id: string; process: string; line: string }> = [];
  let runtime: TerminalRuntimeSnapshot[] = [];
  const api: Record<string, unknown> = {
    terminalSshAsked: async (id: string, process: string, line: string) => { asked.push({ id, process, line }); return true; },
    terminalRuntimeStates: async () => runtime,
  };
  (globalThis as { window?: unknown }).window = {
    spalestudio: new Proxy(api, { get: (target, key) => (key in target ? target[key as string] : typeof key === 'string' && key.startsWith('on') ? () => () => { } : async () => null) }),
    setTimeout, clearTimeout,
    addEventListener() { }, removeEventListener() { },
    matchMedia: () => ({ matches: false, addEventListener() { }, removeEventListener() { } }),
  };

  // The dock's layout library has no entry for node: the tracker under test never lays anything out.
  const Module = await import('node:module');
  const loader = Module.default as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
  const realLoad = loader._load;
  const inert: unknown = new Proxy(function () { }, { get: (_target, key) => (key === 'then' ? undefined : key === '__esModule' ? true : inert), apply: () => inert });
  loader._load = function (this: unknown, request: string, ...rest: unknown[]) { return request === 'flexlayout-react' ? inert : realLoad.call(this, request, ...rest); };

  const { agentOfCommand, launchOfCommand, observeAgentLaunches, noteRemoteLaunch, useAgentLaunchStore } = await import('../src/renderer/lib/agent-launch');
  const { observeTerminalRemotes, noteRemoteSeen, terminalRemote } = await import('../src/renderer/stores/terminal-remote-store');
  const { trackTerminalCwd, untrackTerminalCwd } = await import('../src/renderer/components/terminal/menu/cwd-tracker');
  const { remoteAgentEnded, useSshLaunchStore } = await import('../src/renderer/lib/ssh-launch');
  const { useTerminalStore } = await import('../src/renderer/stores/terminal-store');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const sorted = (value: unknown) => (value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);

  // The one table of command lines both readers hold.
  const cases = JSON.parse(readFileSync(join(__dirname, 'agent-command-cases.json'), 'utf8')) as Array<{ about: string; command: string; cli: string | null; launch?: Record<string, unknown> }>;
  for (const { about, command, cli, launch } of cases) {
    const got = agentOfCommand(command);
    check(`${about}: ${command}`, (got?.cli ?? null) === cli && same(sorted(got?.launch), sorted(launch)), got);
  }
  check('the table is the whole of it, not a few lines', cases.length > 40);
  check('the launch of the CLI asked for', same(launchOfCommand('codex', 'cd proj && codex -p work'), { profile: 'work' }));
  check('nothing for another CLI than the one the line starts', launchOfCommand('claude', 'codex -p work') === undefined);

  // What the native side read from each terminal's agent.
  const snapshot = (id: string, state: TerminalRuntimeSnapshot['state'], launch?: TerminalRuntimeSnapshot['launch']): TerminalRuntimeSnapshot =>
    ({ id, state, ...(launch ? { launch } : {}) });
  const here = () => useAgentLaunchStore.getState().here;
  observeAgentLaunches([snapshot('a', 'agent', { profile: 'work' }), snapshot('b', 'agent', { model: 'gpt-5.2', effort: 'high' }), snapshot('c', 'agent')], ['a', 'b', 'c']);
  check('each terminal keeps what its own agent was started with', same(here(), { a: { profile: 'work' }, b: { model: 'gpt-5.2', effort: 'high' } }), here());
  const before = here();
  observeAgentLaunches([snapshot('a', 'agent', { profile: 'work' }), snapshot('b', 'unknown')], ['a', 'b', 'c']);
  check('the same again changes nothing, and a terminal that could not be told keeps what was known', here() === before);
  observeAgentLaunches([snapshot('a', 'shell'), snapshot('b', 'agent', { model: 'gpt-5.2', effort: 'high' })], ['a', 'b']);
  check('an agent that ended takes its launch with it', same(here(), { b: { model: 'gpt-5.2', effort: 'high' } }), here());
  observeAgentLaunches([snapshot('b', 'agent', { profile: '../x', model: 'has space' } as never)], ['b']);
  check('a value that is not a plain name is not kept', same(here(), {}), here());
  observeAgentLaunches([snapshot('b', 'agent', { started: 1_793_527_200_000 })], ['b']);
  check('when its process started is kept, with nothing else named', same(here(), { b: { started: 1_793_527_200_000 } }), here());
  observeAgentLaunches([snapshot('b', 'agent', { started: 1_793_527_260_000 })], ['b']);
  check('an agent started again is known by its new start', here().b?.started === 1_793_527_260_000, here());
  observeAgentLaunches([snapshot('b', 'agent', { started: -5, elsewhere: 'yes' } as never)], ['b']);
  check('a start that is no time, and an elsewhere that is not true, are not kept', same(here(), {}), here());
  observeAgentLaunches([snapshot('b', 'agent', { profile: 'work' })], []);
  check('a terminal that is gone keeps nothing', same(here(), {}), here());

  // The tracker of one terminal, on a stand-in for its xterm.
  useTerminalStore.setState({ sessions: [{ id: 't1', type: 'terminal', name: 'Work', cwd: '', shell: 'pwsh.exe', createdAt: 1, isActive: true } as never] });
  const lines: string[] = [''];
  let alternate = false;
  const parsed: Array<() => void> = [];
  const typed: Array<(data: string) => void> = [];
  const none = { dispose() { } };
  const term = {
    buffer: { active: {
      get type() { return alternate ? 'alternate' : 'normal'; },
      baseY: 0,
      get cursorY() { return lines.length - 1; },
      get cursorX() { return lines[lines.length - 1].length; },
      getLine: (y: number) => (lines[y] === undefined ? undefined : {
        translateToString: (trim?: boolean, start = 0, end?: number) => { const text = lines[y].slice(start, end); return trim ? text.replace(/\s+$/, '') : text; },
        isWrapped: false,
      }),
    } },
    onWriteParsed: (cb: () => void) => { parsed.push(cb); return { dispose: () => { parsed.splice(parsed.indexOf(cb), 1); } }; },
    onTitleChange: () => none,
    onData: (cb: (data: string) => void) => { typed.push(cb); return { dispose: () => { typed.splice(typed.indexOf(cb), 1); } }; },
    parser: { registerOscHandler: () => none, registerCsiHandler: () => none },
  };
  const show = (line: string) => { lines.push(line); for (const cb of parsed) cb(); };
  const again = () => { for (const cb of parsed) cb(); };
  const key = (data: string) => { for (const cb of typed) cb(data); };
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const settled = () => wait(20);
  // The tracker reads what the far side shows once its output has been still for a moment.
  const read = () => wait(650);
  const ssh = (processId: string | null, extra: Partial<TerminalRemote> = {}): TerminalRuntimeSnapshot =>
    ({ id: 't1', state: 'shell', remote: processId ? { kind: 'ssh', processId, host: 'lab-pc', user: 'me', ...extra } as TerminalRemote : null });
  const connect = (processId: string | null, extra: Partial<TerminalRemote> = {}) => { runtime = [ssh(processId, extra)]; observeTerminalRemotes(runtime, ['t1']); };

  trackTerminalCwd('t1', term as never);
  show("me@lab-pc's password: ");
  await settled();
  check('a question in a terminal with no ssh of its own is nobody\'s', asked.length === 0, asked);

  connect('100:1');
  await settled();
  check('the ssh of a terminal asking for its password is told to the native side, with the ssh it is', same(asked, [{ id: 't1', process: '100:1', line: "me@lab-pc's password:" }]), asked);
  again();
  again();
  await settled();
  check('once for one question, however often the terminal is drawn', asked.length === 1, asked);
  show('Permission denied, please try again.');
  show("me@lab-pc's password: ");
  await settled();
  check('a question asked again after a wrong answer is a new one', asked.length === 2 && asked[1].line === "me@lab-pc's password:", asked);
  show("Enter passphrase for key 'C:\\Users\\me/.ssh/id_ed25519': ");
  await settled();
  check('a key\'s passphrase is a question too', asked.length === 3 && asked[2].line.startsWith('Enter passphrase for key'), asked);
  show('Are you sure you want to continue connecting (yes/no/[fingerprint])? ');
  show('Verification code: ');
  await settled();
  check('a question for anything else is not told', asked.length === 3, asked);
  alternate = true;
  show("me@other's password: ");
  await settled();
  alternate = false;
  check('nor is one a full-screen program draws', asked.length === 3, asked);

  // Once anything of the far side was seen the ssh is in: a question after that is the far side's own.
  noteRemoteSeen('t1', '100:1', { host: 'lab-pc', user: 'me', folder: '~' });
  show("root@inner's password: ");
  show('Password: ');
  await settled();
  check('a question asked on the far side is not told', asked.length === 3, asked);

  // A CLI started there by hand: the command typed says what it was started with.
  const there = () => useAgentLaunchStore.getState().there.t1;
  const agent = () => useSshLaunchStore.getState().cliBySession.t1;
  show('me@lab-pc:~$ codex -p work -m gpt-5.2');
  key('\r');
  check('a command typed over ssh says the profile and model its agent was started with', same(there(), { profile: 'work', model: 'gpt-5.2' }), there());
  remoteAgentEnded('t1');
  check('and it is forgotten when that agent ends', there() === undefined, there());
  noteRemoteLaunch('t1', 'codex', 'codex');
  check('a command that names nothing keeps nothing', there() === undefined, there());
  show('me@lab-pc:~/proj$ cd proj && npx -y @anthropic-ai/claude-code --model opus');
  key('\r');
  check('at a known prompt, a chain through a package runner', agent() === 'claude' && same(there(), { model: 'opus' }), [agent(), there()]);
  remoteAgentEnded('t1');

  check('the prompt a command was typed at is where this ssh went, before its output has settled', same(terminalRemote('t1')?.first, { host: 'lab-pc', user: 'me' }), terminalRemote('t1'));

  // A prompt none of the patterns knows: what was typed after the place the line was begun at. An ssh whose
  // prompts are all such has shown no host or user, so nothing says the agent is anywhere else.
  connect(null);
  connect('150:1');
  const typeAt = (prompt: string, command: string, first = command.slice(0, 1)) => {
    show(prompt);
    if (first) key(first);
    lines[lines.length - 1] = prompt + command;
    key('\r');
  };
  typeAt('➜  proj git:(main) ✗ ', 'codex -p work');
  check('a command typed at a prompt none of the patterns knows starts its agent', agent() === 'codex' && same(there(), { profile: 'work' }), [agent(), there()]);
  typeAt('❯ ', 'claude --model opus');
  check('what is typed to the agent running there is a message to it, not a command', agent() === 'codex' && same(there(), { profile: 'work' }), [agent(), there()]);
  show('➜  proj git:(main) ✗ ✗ ');
  await read();
  check('the prompt it was typed at, shown again with the folder now changed, is that agent ended', agent() === undefined && there() === undefined, [agent(), there()]);
  typeAt('[10:32] ~/proj » ', 'codex -m gpt-5.2');
  show('[10:47] ~/proj » ');
  await read();
  check('and with the clock in it moved on', agent() === undefined && there() === undefined, [agent(), there()]);
  typeAt('❯ ', 'cd proj && claude --model opus');
  check('a chain at a bare ❯', agent() === 'claude' && same(there(), { model: 'opus' }), [agent(), there()]);
  remoteAgentEnded('t1');
  typeAt('me@lab-pc ~/proj> ', 'sudo -u bob codex');
  check('fish\'s prompt, and sudo: started as another user', agent() === 'codex' && same(there(), { elsewhere: true }), [agent(), there()]);
  remoteAgentEnded('t1');
  typeAt('$ ', 'npx -y @openai/codex -m gpt-5.2');
  check('a bare $', agent() === 'codex' && same(there(), { model: 'gpt-5.2' }), [agent(), there()]);
  remoteAgentEnded('t1');
  typeAt('➜  proj ', 'codex -p deep', '\u001b[A');
  check('a line brought back from the history (Up) is read as it shows', agent() === 'codex' && same(there(), { profile: 'deep' }), [agent(), there()]);
  remoteAgentEnded('t1');
  show('λ ');
  key('codex -m gpt-5.2\r');
  check('a line pasted with its Enter', agent() === 'codex' && same(there(), { model: 'gpt-5.2' }), [agent(), there()]);
  remoteAgentEnded('t1');

  // What is not a command typed at a shell's prompt.
  show('To start it again, run: codex -p work');
  key('\r');
  check('a line of output, Enter pressed on it', agent() === undefined, agent());
  show('codex -p work');
  typeAt('$ ', 'ls');
  check('a line of output above the one typed', agent() === undefined, agent());
  typeAt('➜  codex git:(main) ✗ ', 'npm test');
  check('a folder named after an agent in the prompt', agent() === undefined, agent());
  typeAt('>>> ', 'claude = Anthropic()');
  check('a Python prompt', agent() === undefined, agent());
  typeAt('In [3]: ', 'codex')
  check('an IPython prompt', agent() === undefined, agent());
  typeAt('> ', 'codex -p work');
  check('a bare > (node, an agent\'s own input line)', agent() === undefined, agent());
  typeAt('› ', 'codex -p work');
  check('Codex\'s own input line', agent() === undefined, agent());
  typeAt('Which agent should run? ', 'codex');
  check('a program\'s question', agent() === undefined, agent());
  typeAt('Agent: ', 'claude');
  check('a program\'s question ending in a colon', agent() === undefined, agent());
  typeAt('', 'codex -p work');
  check('a line begun at the start of a row, with no prompt before it', agent() === undefined, agent());
  show('➜  proj ');
  key('c');
  show('Build finished.');
  lines[lines.length - 1] = 'Build finished.codex -p work';
  key('\r');
  check('a line whose beginning output has moved away from', agent() === undefined, agent());
  alternate = true;
  typeAt('❯ ', 'codex -p work');
  alternate = false;
  check('nor anything typed in a full-screen program', agent() === undefined, agent());
  show('$ ');
  key('\u0012');
  key('c');
  lines[lines.length - 1] = '$ codex -p work';
  key('\r');
  check('nor a line found by a search of the shell\'s history (Ctrl-R), which draws over the prompt', agent() === undefined, agent());
  show('$ ');
  key('c');
  key('\u0003');
  show('$ ');
  key('codex -p deep\r');
  check('Ctrl-C drops the line begun: the next one is read from where it begins', agent() === 'codex' && same(there(), { profile: 'deep' }), [agent(), there()]);
  remoteAgentEnded('t1');

  // Once a prompt of this ssh named its host and user, a prompt that names neither is not shown to be there.
  show('me@lab-pc:~$ ');
  await read();
  typeAt('❯ ', 'codex -p work');
  check('an agent started at an unknown prompt after a prompt that named the place is elsewhere', agent() === 'codex' && same(there(), { profile: 'work', elsewhere: true }), [agent(), there()]);
  remoteAgentEnded('t1');

  // Where the prompts say the agent is: the first one is where the ssh went.
  const entry = () => terminalRemote('t1');
  connect(null);
  connect('300:1');
  show('me@lab-pc:~$ ');
  await read();
  check('the first prompt of an ssh is where it went', same(entry()?.first, { host: 'lab-pc', user: 'me' }) && entry()?.elsewhere === false, entry());
  show('root@lab-pc:~# ');
  await read();
  check('a later prompt with another user is elsewhere', entry()?.elsewhere === true, entry());
  show('me@lab-pc:~/proj$ ');
  await read();
  check('the first host and user again are back where the ssh went', entry()?.elsewhere === false, entry());

  // The command given to the ssh itself starts the agent: nothing is typed at a prompt.
  remoteAgentEnded('t1');
  connect(null);
  connect('600:1', { agent: 'codex', launch: { profile: 'work' } });
  await settled();
  check('the agent the ssh\'s own command starts is the tile\'s, with what that command named', agent() === 'codex' && same(there(), { profile: 'work' }), [agent(), there()]);
  remoteAgentEnded('t1');
  untrackTerminalCwd('t1');
  trackTerminalCwd('t1', term as never);
  await settled();
  check('it is told once: a view built again does not start it again', agent() === undefined, agent());
  connect(null);
  connect('700:1', { agent: 'constructor', launch: { profile: 'work' } });
  await settled();
  check('an agent the interface does not know is not taken', agent() === undefined && there() === undefined, [agent(), there()]);

  // Another ssh in the same terminal starts with nothing seen: its question is told again.
  connect(null);
  connect('200:1');
  show("me@lab-pc's password: ");
  await settled();
  check('the next ssh of that terminal has its own question', asked.length === 4 && asked[3].process === '200:1', asked);

  // An agent nobody could read a command for is told by its own screen (lib/agent-screen.ts): the mark its CLI
  // sends when it starts, and the one it sends when it leaves.
  const { useAgentScreenStore, forgetAgentScreen } = await import('../src/renderer/lib/agent-screen');
  const screen = (id: string, cli?: string) => useAgentScreenStore.setState((state) => {
    const byId = { ...state.byId };
    if (cli) byId[id] = { cli, at: Date.now() }; else delete byId[id];
    return { byId };
  });
  check('no agent is known in that ssh before its screen says so', agent() === undefined, agent());
  screen('t1', 'codex');
  check('a CLI seen to start on the screen of a terminal inside an ssh is the agent its tile holds', agent() === 'codex', agent());
  screen('elsewhere', 'codex');
  check('one seen in a terminal that is in no ssh is not: that agent is on this computer', useSshLaunchStore.getState().cliBySession.elsewhere === undefined);
  screen('t1');
  check('its mark that it left ends it', agent() === undefined, agent());
  screen('t1', 'claude');
  remoteAgentEnded('t1');
  check('an agent ended by its prompt coming back takes what its screen said with it', agent() === undefined && !useAgentScreenStore.getState().byId.t1,
    [agent(), useAgentScreenStore.getState().byId.t1]);
  screen('t1', 'opencode');
  useSshLaunchStore.setState((state) => ({ cliBySession: { ...state.cliBySession, t1: 'codex' } }));
  forgetAgentScreen('t1');
  check('the leaving of one CLI does not end another the tile holds', agent() === 'codex', agent());
  remoteAgentEnded('t1');
  screen('elsewhere');

  untrackTerminalCwd('t1');
  if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
  console.log('\nall checks passed');
  process.exit(0);
}
main().catch(error => { console.error(error); process.exit(1); });
