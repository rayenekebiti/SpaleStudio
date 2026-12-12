import type { TerminalRemote, TerminalRuntimeSnapshot } from '../src/shared/types';

async function main() {
const { remoteFromPrompt, remoteFromCommandLine, remoteFromTitle, remoteView, remoteSummary, isAddress, remoteCommand, cliFromCommand, remoteFolderLeaf, shellPrompt, programCli, isAgentCli } = await import('../src/renderer/lib/terminal-remote');
const { useTerminalRemoteStore, observeTerminalRemotes, noteRemoteSeen, notePromptPlace, terminalRemote } = await import('../src/renderer/stores/terminal-remote-store');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

{
  const win = remoteFromPrompt('alex@OFFICE C:\\Users\\alex>');
  check('Windows over OpenSSH names the account, the device and the folder',
    same(win, { folder: 'C:\\Users\\alex', user: 'alex', host: 'OFFICE' }), win);
  const domain = remoteFromPrompt('office\\me@OFFICE D:\\work\\site>   ');
  check('a domain account and trailing spaces', same(domain, { folder: 'D:\\work\\site', user: 'office\\me', host: 'OFFICE' }), domain);
  check('a bare cmd prompt gives the folder alone', same(remoteFromPrompt('C:\\Users\\alex>'), { folder: 'C:\\Users\\alex' }));
  check('PowerShell', same(remoteFromPrompt('PS C:\\Users\\alex\\Desktop>'), { folder: 'C:\\Users\\alex\\Desktop' }));
  check('PowerShell inside an environment', same(remoteFromPrompt('(venv) PS C:\\proj>'), { folder: 'C:\\proj' }));
  check('PowerShell on Linux', same(remoteFromPrompt('PS /home/me>'), { folder: '/home/me' }));
  const bash = remoteFromPrompt('me@box:~/work/site$ ');
  check('bash', same(bash, { folder: '~/work/site', user: 'me', host: 'box' }), bash);
  check('root, at a root folder', same(remoteFromPrompt('root@box:/etc#'), { folder: '/etc', user: 'root', host: 'box' }));
  check('home alone', same(remoteFromPrompt('me@box:~$'), { folder: '~', user: 'me', host: 'box' }));
  check('an environment in front of bash', same(remoteFromPrompt('(base) me@box:~$'), { folder: '~', user: 'me', host: 'box' }));
  check('the Red Hat prompt gives its last folder', same(remoteFromPrompt('[me@box site]$'), { folder: 'site', user: 'me', host: 'box' }));
  check('a folder with a space', same(remoteFromPrompt('me@box:~/my work$'), { folder: '~/my work', user: 'me', host: 'box' }));

  check('a line being typed on is not read', remoteFromPrompt('alex@OFFICE C:\\Users\\alex>cd Desktop') === null);
  check('nor a bash line being typed on', remoteFromPrompt('me@box:~$ ls -la') === null);
  check('output that contains a path is not a prompt', remoteFromPrompt('Copied to C:\\Users\\alex\\out.txt') === null);
  check('an agent input line is not a prompt', remoteFromPrompt('> ') === null && remoteFromPrompt('❯') === null);
  check('an address with a path after it is not a prompt', remoteFromPrompt('ssh alex@100.64.0.10') === null);
  check('an empty line', remoteFromPrompt('') === null && remoteFromPrompt('   ') === null);
  check('a very long line is not looked at', remoteFromPrompt(`me@box:~/${'x'.repeat(500)}$`) === null);
}

{
  check('bash: the command after the prompt', remoteCommand('me@box:~/work$ claude --resume') === 'claude --resume', remoteCommand('me@box:~/work$ claude --resume'));
  check('Windows over OpenSSH', remoteCommand(String.raw`alex@OFFICE C:\Users\alex>codex`) === 'codex', remoteCommand(String.raw`alex@OFFICE C:\Users\alex>codex`));
  check('PowerShell', remoteCommand(String.raw`PS C:\proj> gemini`) === 'gemini');
  check('the Red Hat prompt', remoteCommand('[me@box site]$ opencode') === 'opencode');
  check('an empty prompt has no command', remoteCommand('me@box:~$') === null && remoteCommand('me@box:~$ ') === null);
  check('output is not a command', remoteCommand(String.raw`Copied to C:\out.txt`) === null && remoteCommand('hello') === null);
  check('the agents, by program name', cliFromCommand('claude --resume') === 'claude' && cliFromCommand('codex') === 'codex'
    && cliFromCommand('grok') === 'grok-build' && cliFromCommand('agy') === 'antigravity' && cliFromCommand('cursor-agent') === 'cursor');
  check('a path and an extension', cliFromCommand('/usr/local/bin/claude') === 'claude' && cliFromCommand(String.raw`"C:\tools\codex.cmd" exec`) === 'codex');
  check('anything else is no agent', cliFromCommand('ls -la') === null && cliFromCommand('vim claude.md') === null && cliFromCommand('') === null);
  check('the prompt a command was typed at says where it is, as the bare prompt does',
    same(remoteFromCommandLine('me@lab-pc:~/proj$ codex -p work'), remoteFromPrompt('me@lab-pc:~/proj$'))
    && same(remoteFromCommandLine('me@lab-pc:~/proj$ codex -p work'), { folder: '~/proj', user: 'me', host: 'lab-pc' })
    && same(remoteFromCommandLine('PS C:\\proj> codex'), { folder: 'C:\\proj' })
    && remoteFromCommandLine('Build finished in 3s') === null && remoteFromCommandLine('me@lab-pc:~$') === null,
    [remoteFromCommandLine('me@lab-pc:~/proj$ codex -p work'), remoteFromCommandLine('PS C:\\proj> codex')]);
  check('a name an object has of its own is no agent', cliFromCommand('constructor') === null && programCli('tostring') === null && programCli('__proto__') === null);
  check('the agents by their ids', isAgentCli('codex') && isAgentCli('grok-build') && !isAgentCli('grok') && !isAgentCli('constructor') && !isAgentCli(undefined));
}

{
  // What stands before the place a line was begun at, at a prompt none of the patterns reads.
  for (const prompt of ['❯ ', '➜  proj git:(main) ✗ ', 'me@box ~/proj> ', '$ ', '# ', 'box% ', 'sh-5.1$ ', '└─$ ', 'λ ', '[10:32] ~/proj » ']) {
    check(`a shell's prompt: ${JSON.stringify(prompt)}`, shellPrompt(prompt));
  }
  for (const prompt of ['', '   ', '>>> ', '... ', '   ...: ', 'In [3]: ', '> ', '>> ', '› ', 'irb(main):001:0> ', 'mysql> ', 'sqlite> ', 'postgres=# ', 'postgres-> ', '(Pdb) ', '(gdb) ',
    'Overwrite the file? ', 'Name: ', 'Password: ']) {
    check(`not a shell's prompt: ${JSON.stringify(prompt)}`, !shellPrompt(prompt));
  }
}

{
  // Where the prompts of one ssh say it is: the first one is where the ssh went.
  const row = (remote: TerminalRemote): TerminalRuntimeSnapshot => ({ id: 'p1', state: 'shell', remote });
  const at = (processId: string) => { useTerminalRemoteStore.setState({ byId: {} }); observeTerminalRemotes([row({ kind: 'ssh', processId, host: 'lab-pc' })], ['p1']); };
  const entry = () => terminalRemote('p1');
  const prompts = (processId: string, shown: Array<{ host?: string; user?: string }>) => shown.map((place) => { notePromptPlace('p1', processId, place); return !!entry()?.elsewhere; });

  at('1:1');
  check('nothing is elsewhere before any prompt was read', entry()?.elsewhere === undefined && entry()?.first === undefined);
  const linux = prompts('1:1', [{ host: 'lab-pc', user: 'me' }, { host: 'lab-pc', user: 'root' }, { host: 'LAB-PC', user: 'me' }, { host: 'inner', user: 'me' }, {}, { host: 'lab-pc', user: 'me' }]);
  check('first prompt me@lab-pc: root there, another host, and a prompt that names neither are elsewhere; the first again is back',
    same(linux, [false, true, false, true, true, false]), linux);
  check('the first prompt is kept as it was', same(entry()?.first, { host: 'lab-pc', user: 'me' }), entry());

  at('2:1');
  const windows = prompts('2:1', [{}, {}, { host: 'lab-linux', user: 'me' }, {}]);
  check('first prompt PowerShell, which names neither: another such prompt is the same, one that names a host is elsewhere, and PowerShell again is back',
    same(windows, [false, false, true, false]), windows);

  at('3:1');
  notePromptPlace('p1', '9:9', { host: 'lab-pc', user: 'me' });
  check('a prompt read under an ssh that has gone belongs to nobody', entry()?.first === undefined);
  notePromptPlace('p1', '3:1', { host: 'lab-pc', user: 'me' });
  notePromptPlace('p1', '3:1', { host: 'inner', user: 'me' });
  observeTerminalRemotes([row({ kind: 'ssh', processId: '3:1', host: 'lab-pc', address: '10.0.0.5' })], ['p1']);
  check('the address arriving later keeps what the prompts said', entry()?.elsewhere === true && entry()?.remote.address === '10.0.0.5');
  observeTerminalRemotes([row({ kind: 'ssh', processId: '4:1', host: 'lab-pc' })], ['p1']);
  check('a new ssh starts with no first prompt and nothing elsewhere', entry()?.first === undefined && !entry()?.elsewhere);
  useTerminalRemoteStore.setState({ byId: {} });
}

{
  check('the title Linux shells set', same(remoteFromTitle('me@box: ~/work'), { user: 'me', host: 'box', folder: '~/work' }));
  check('without the space', same(remoteFromTitle('me@box:/var/www'), { user: 'me', host: 'box', folder: '/var/www' }));
  check("an agent's title is not a folder", remoteFromTitle('✳ Claude Code') === null);
  check('a Windows console title is not a folder', remoteFromTitle('C:\\WINDOWS\\system32\\cmd.exe') === null);
}

{
  const ssh = (extra: Partial<TerminalRemote>): TerminalRemote => ({ kind: 'ssh', processId: '10:1', ...extra });
  check('addresses and names', isAddress('100.64.0.10') && isAddress('fe80::1') && !isAddress('office') && !isAddress('box.example.com'));

  const typedAddress = remoteView(ssh({ host: '100.64.0.10', user: 'alex', address: '100.64.0.10' }), {});
  check('an address typed, nothing heard yet: the address is the device', same(typedAddress, { device: 'alex@100.64.0.10', address: '', folder: '', port: null }), typedAddress);

  const named = remoteView(ssh({ host: '100.64.0.10', user: 'alex', address: '100.64.0.10' }), { host: 'OFFICE', user: 'alex', folder: 'C:\\Users\\alex' });
  check('once the computer has said its name, the name leads and the address stands beside it',
    same(named, { device: 'alex@OFFICE', address: '100.64.0.10', folder: 'C:\\Users\\alex', port: null }), named);

  const alias = remoteView(ssh({ host: 'office', address: '100.64.0.10', port: 2222 }), { host: 'OFFICE', user: 'alex' });
  check('a typed name is kept, the account comes from the prompt, an unusual port is said',
    same(alias, { device: 'alex@office', address: '100.64.0.10', folder: '', port: 2222 }), alias);

  check('the port ssh uses anyway is not said', remoteView(ssh({ host: 'office', port: 22 }), {}).port === null);
  check('the account ssh signed in as wins over the one a prompt shows', remoteView(ssh({ host: 'box', user: 'deploy' }), { user: 'root' }).device === 'deploy@box');
  check('an ssh whose line could not be read is still said', same(remoteView(ssh({}), {}), { device: '', address: '', folder: '', port: null }));

  const summary = remoteSummary(named, 'F:\\examples\\demo-project');
  check('the tooltip keeps this computer\'s folder, under its own label',
    summary === 'SSH: alex@OFFICE\nAddress: 100.64.0.10\nFolder there: C:\\Users\\alex\nOpened from: F:\\examples\\demo-project', summary);
  check('a tooltip with nothing known is one word', remoteSummary(remoteView(ssh({}), {}), '') === 'SSH');
}

{
  const row = (id: string, remote?: TerminalRemote | null): TerminalRuntimeSnapshot => ({ id, state: 'shell', ...(remote === undefined ? {} : { remote }) });
  const office: TerminalRemote = { kind: 'ssh', processId: '10:1', host: 'office', user: 'alex' };
  const live = ['t1', 't2'];
  useTerminalRemoteStore.setState({ byId: {} });

  observeTerminalRemotes([row('t1', office), row('t2', null)], live);
  check('a shell inside an ssh is remote, the one beside it is not', terminalRemote('t1')?.remote.host === 'office' && !terminalRemote('t2'));

  noteRemoteSeen('t1', '10:1', { folder: 'C:\\Users\\alex', host: 'OFFICE' });
  check('what the computer says is kept', terminalRemote('t1')?.seen.folder === 'C:\\Users\\alex');

  const before = useTerminalRemoteStore.getState().byId;
  observeTerminalRemotes([row('t1', office), row('t2', null)], live);
  check('the same scan again changes nothing', useTerminalRemoteStore.getState().byId === before);

  observeTerminalRemotes([row('t1'), row('t2')], live);
  check('a scan that could not tell changes nothing', terminalRemote('t1')?.seen.folder === 'C:\\Users\\alex');

  observeTerminalRemotes([row('t1', { ...office, address: '100.64.0.10' })], live);
  check('the address arriving later keeps what was heard', terminalRemote('t1')?.remote.address === '100.64.0.10' && terminalRemote('t1')?.seen.host === 'OFFICE');

  observeTerminalRemotes([row('t1', { ...office, processId: '11:2' })], live);
  check('a new connection to the same device starts with nothing heard', terminalRemote('t1')?.remote.processId === '11:2' && same(terminalRemote('t1')?.seen, {}));

  noteRemoteSeen('t1', '10:1', { folder: 'C:\\old' });
  check('an answer for a connection that has gone belongs to nobody', same(terminalRemote('t1')?.seen, {}));

  observeTerminalRemotes([row('t1', null)], live);
  check('the ssh ends and the tile is on this computer again', !terminalRemote('t1'));

  observeTerminalRemotes([row('t1', office)], live);
  observeTerminalRemotes([], ['t2']);
  check('a closed tile takes its entry with it', !terminalRemote('t1'));
}

{
  check('a Windows home is ~', remoteFolderLeaf('C:\\Users\\alex', 'alex') === '~' && remoteFolderLeaf('C:\\Users\\alex') === '~');
  check('a POSIX home is ~', remoteFolderLeaf('/home/me', 'me') === '~' && remoteFolderLeaf('/root') === '~' && remoteFolderLeaf('~') === '~');
  check('another account\'s home keeps its name', remoteFolderLeaf('C:\\Users\\other', 'me') === 'other');
  check('a folder by its last name', remoteFolderLeaf('C:\\Users\\me\\projects\\site\\') === 'site' && remoteFolderLeaf('/srv/app') === 'app' && remoteFolderLeaf('~/code/x') === 'x');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
