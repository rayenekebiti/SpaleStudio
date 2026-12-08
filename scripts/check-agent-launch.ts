// What an agent's command line names for its run, and an ssh's own question for a password being noticed.
// The same command lines are read on the native side by `launch_of` in src-tauri/src/terminal_runtime.rs; its
// test `an_agents_command_line_says_the_profile_model_and_effort_of_its_run` holds the same cases.
import type { TerminalRuntimeSnapshot } from '../src/shared/types';

async function main() {
  const asked: Array<{ id: string; process: string; line: string }> = [];
  const api: Record<string, unknown> = {
    terminalSshAsked: async (id: string, process: string, line: string) => { asked.push({ id, process, line }); return true; },
    terminalRuntimeStates: async () => [],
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

  const { launchOfCommand, observeAgentLaunches, noteRemoteLaunch, useAgentLaunchStore } = await import('../src/renderer/lib/agent-launch');
  const { observeTerminalRemotes, noteRemoteSeen } = await import('../src/renderer/stores/terminal-remote-store');
  const { trackTerminalCwd, untrackTerminalCwd } = await import('../src/renderer/components/terminal/menu/cwd-tracker');
  const { remoteAgentEnded } = await import('../src/renderer/lib/ssh-launch');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const reads = (name: string, cli: string, command: string, want: unknown) => {
    const got = launchOfCommand(cli, command);
    check(name, same(got, want), got);
  };

  reads('Codex: -p names its profile', 'codex', 'codex -p work', { profile: 'work' });
  reads('Codex: --profile=, after a subcommand', 'codex', 'codex resume --last --profile=deep', { profile: 'deep' });
  reads('Codex: a value joined to its short option', 'codex', 'codex -pfast -m=gpt-5.2-codex', { profile: 'fast', model: 'gpt-5.2-codex' });
  reads('Codex: -m and an effort given with -c', 'codex', `codex -m gpt-5.2 -c 'model_reasoning_effort="high"'`, { model: 'gpt-5.2', effort: 'high' });
  reads('Codex: the last one of each wins', 'codex', 'codex -c model=o3 --config model_reasoning_effort=low -c model=gpt-5.2', { model: 'gpt-5.2', effort: 'low' });
  reads('Claude Code: --model and --effort', 'claude', 'claude --model opus --effort xhigh --resume abc', { model: 'opus', effort: 'xhigh' });
  reads('Claude Code: a full model id', 'claude', 'claude --model=claude-opus-5-5[1m]', { model: 'claude-opus-5-5[1m]' });
  reads('Claude Code: its -p prints and its -c continues, neither names anything', 'claude', 'claude -p hello -c', undefined);
  reads('a profile that is not one plain word is not a profile', 'codex', 'codex -p ../../etc', undefined);
  reads('nor is one with a space in it', 'codex', 'codex -p "my profile"', undefined);
  reads('an option with nothing after it', 'codex', 'codex -m', undefined);
  reads('nothing after a lone -- is an option', 'codex', 'codex -- -m gpt-5.2', undefined);
  reads('nor is the next command of the line', 'codex', 'codex && other -m gpt-5.2', undefined);
  reads('words inside a quoted prompt are not options', 'codex', 'codex "switch to -m gpt-5.2"', undefined);
  reads('a quote left open reads as nothing', 'codex', 'codex -p "work', undefined);
  reads('OpenCode names none of these on its command line', 'opencode', 'opencode -m openai/gpt-5.2', undefined);
  reads('an unknown CLI', 'constructor', 'constructor -m x', undefined);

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
  observeAgentLaunches([snapshot('b', 'agent', { profile: 'work' })], []);
  check('a terminal that is gone keeps nothing', same(here(), {}), here());

  // The tracker of one terminal, on a stand-in for its xterm.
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
      getLine: (y: number) => (lines[y] === undefined ? undefined : { translateToString: () => lines[y], isWrapped: false }),
    } },
    onWriteParsed: (cb: () => void) => { parsed.push(cb); return none; },
    onTitleChange: () => none,
    onData: (cb: (data: string) => void) => { typed.push(cb); return none; },
    parser: { registerOscHandler: () => none, registerCsiHandler: () => none },
  };
  const show = (line: string) => { lines.push(line); for (const cb of parsed) cb(); };
  const again = () => { for (const cb of parsed) cb(); };
  const settled = () => new Promise<void>(resolve => setTimeout(resolve, 20));
  const ssh = (processId: string | null): TerminalRuntimeSnapshot => ({ id: 't1', state: 'shell', remote: processId ? { kind: 'ssh', processId, host: 'lab-pc', user: 'me' } as never : null });

  trackTerminalCwd('t1', term as never);
  show("me@lab-pc's password: ");
  await settled();
  check('a question in a terminal with no ssh of its own is nobody\'s', asked.length === 0, asked);

  observeTerminalRemotes([ssh('100:1')], ['t1']);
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
  show('me@lab-pc:~$ codex -p work -m gpt-5.2');
  for (const cb of typed) cb('\r');
  const there = () => useAgentLaunchStore.getState().there;
  check('a command typed over ssh says the profile and model its agent was started with', same(there().t1, { profile: 'work', model: 'gpt-5.2' }), there());
  remoteAgentEnded('t1');
  check('and it is forgotten when that agent ends', there().t1 === undefined, there());
  noteRemoteLaunch('t1', 'codex', 'codex');
  check('a command that names nothing keeps nothing', there().t1 === undefined, there());

  // Another ssh in the same terminal starts with nothing seen: its question is told again.
  observeTerminalRemotes([ssh(null)], ['t1']);
  observeTerminalRemotes([ssh('200:1')], ['t1']);
  show("me@lab-pc's password: ");
  await settled();
  check('the next ssh of that terminal has its own question', asked.length === 4 && asked[3].process === '200:1', asked);

  untrackTerminalCwd('t1');
  if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1); }
  console.log('\nall checks passed');
  process.exit(0);
}
main().catch(error => { console.error(error); process.exit(1); });
