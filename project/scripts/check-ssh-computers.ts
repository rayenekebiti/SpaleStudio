async function main() {
const {
  parseDestination, computerAddress, sshCommand, identityOption, computerId, isPasswordQuestion, isQuestion, remoteCommandLine,
} = await import('../src/renderer/lib/ssh-computers');
const { remoteFromPrompt } = await import('../src/renderer/lib/terminal-remote');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

{
  check('user and address', same(parseDestination('alex@100.64.10.30'), { user: 'alex', host: '100.64.10.30' }));
  check('a bare name leaves the user to ssh', same(parseDestination('  desk '), { user: '', host: 'desk' }));
  check('a port after a colon', same(parseDestination('me@box:2222'), { user: 'me', host: 'box', port: 2222 }));
  check("ssh's own port is not kept", same(parseDestination('me@box:22'), { user: 'me', host: 'box' }));
  check('the whole command they already type', same(parseDestination('ssh me@box -p 2222'), { user: 'me', host: 'box', port: 2222 }));
  check('with the port joined on', same(parseDestination('ssh -p2222 me@box'), { user: 'me', host: 'box', port: 2222 }));
  check('an ssh:// link', same(parseDestination('ssh://me@box:2200/'), { user: 'me', host: 'box', port: 2200 }));
  check('an IPv6 address is all colons and has no port to cut', same(parseDestination('me@fe80::1'), { user: 'me', host: 'fe80::1' }));
  check('an IPv6 address with a port, bracketed', same(parseDestination('me@[fe80::1]:2222'), { user: 'me', host: 'fe80::1', port: 2222 }));
  check('an account at a domain', same(parseDestination('me@office@box'), { user: 'me@office', host: 'box' }));

  for (const bad of ['', '   ', 'two words', 'me@', '@box', 'me@box;rm -rf', 'me@box|x', 'me@$(x)', 'box`x`', 'me@"box"', 'ssh', 'ssh -J jump me@box', 'ssh me@box other', 'me@box:99999', 'me@box:0', 'a b@box', "me'@box"]) {
    check(`refused: ${JSON.stringify(bad)}`, parseDestination(bad) === null, parseDestination(bad));
  }
}

{
  check('a real terminal there', sshCommand({ user: 'alex', host: '100.64.10.34' })
    === 'ssh -t alex@100.64.10.34 "cmd /c AppData\\Roaming\\spalestudio-contest\\attach.cmd"');
  check('without a user', sshCommand({ user: '', host: 'desk' }) === 'ssh -t desk "cmd /c AppData\\Roaming\\spalestudio-contest\\attach.cmd"');
  check('an unusual port', sshCommand({ user: 'me', host: 'box', port: 2222 }) === 'ssh -t me@box -p 2222 "cmd /c AppData\\Roaming\\spalestudio-contest\\attach.cmd"');
  check('never a plain ssh shell, even for a computer saved as one', sshCommand({ user: 'me', host: 'box', own: false } as Parameters<typeof sshCommand>[0])
    === 'ssh -t me@box "cmd /c AppData\\Roaming\\spalestudio-contest\\attach.cmd"');
  check('a key elsewhere and a port', sshCommand({ user: 'me', host: 'box', port: 2222 }, 'D:\\keys\\work')
    === 'ssh -t -i "D:\\keys\\work" me@box -p 2222 "cmd /c AppData\\Roaming\\spalestudio-contest\\attach.cmd"');
  check('an administrator terminal there', sshCommand({ user: 'me', host: 'box', admin: true }) === 'ssh -t me@box "cmd /c AppData\\Roaming\\spalestudio-contest\\attach.cmd --admin"');
  check('a key kept elsewhere is named, quoted', sshCommand({ user: 'me', host: 'box' }, 'D:\\my keys\\work') === 'ssh -t -i "D:\\my keys\\work" me@box "cmd /c AppData\\Roaming\\spalestudio-contest\\attach.cmd"');
  check('no key kept elsewhere, nothing named', identityOption('') === '' && identityOption(undefined) === '');
  for (const unsafe of ['C:\\k"x', 'C:\\$HOME\\id', 'C:\\a`b', 'C:\\a;b', 'C:\\a&b', 'C:\\a%b%']) {
    check(`a key path that a shell would read differently is left out: ${unsafe}`, identityOption(unsafe) === '', identityOption(unsafe));
  }
  check('the address as it is shown', computerAddress({ user: 'me', host: 'box', port: 2222 }) === 'me@box:2222'
    && computerAddress({ user: '', host: 'desk' }) === 'desk' && computerAddress({ user: 'me', host: 'fe80::1', port: 2222 }) === 'me@[fe80::1]:2222');
  check('the typed line itself is never read as a prompt', remoteFromPrompt('F:\\demo>ssh me@box -p 2222') === null);
}

{
  check('lowercase, hyphens for everything else', computerId("Alex's PC", []) === 'alex-s-pc');
  check('a second one of the same name', computerId('desk', ['desk']) === 'desk-2' && computerId('desk', ['desk', 'desk-2']) === 'desk-3');
  check('nothing usable in the name', computerId('***', []) === 'computer');
  const long = computerId('a'.repeat(80), []);
  check('never longer than the slot allows', long.length <= 40 && /^[a-z0-9-]+$/.test(long), long);
}

{
  check("the client's own question", isPasswordQuestion("alex@100.64.10.30's password: "));
  check('the server-side wording', isPasswordQuestion('Password:') && isPasswordQuestion('(me@box) Password: '));
  check('a prompt is not a question', !isPasswordQuestion('alex@DESK C:\\Users\\alex>') && !isQuestion('alex@DESK C:\\Users\\alex>') && !isQuestion('me@box:~$'));
  check('a line that only mentions a password', !isPasswordQuestion('Permission denied, please try again.') && !isPasswordQuestion('password: wrong'));
  check('a new host key is the person\'s to answer', isQuestion('Are you sure you want to continue connecting (yes/no/[fingerprint])?') && !isPasswordQuestion('Are you sure you want to continue connecting (yes/no/[fingerprint])?'));
  check('and a code', isQuestion('Verification code: '));
}

{
  check('flags alone are the command as it is', remoteCommandLine('claude --dangerously-skip-permissions', {}, 'me@box:~$') === 'claude --dangerously-skip-permissions');
  check('cmd sets the environment with set', remoteCommandLine('opencode', { OPENCODE_PERMISSION: 'allow' }, 'alex@LAPTOP C:\\Users\\alex>') === 'set "OPENCODE_PERMISSION=allow" && opencode');
  check('PowerShell with $env:', remoteCommandLine('opencode', { OPENCODE_PERMISSION: 'allow' }, 'PS C:\\Users\\me>') === "$env:OPENCODE_PERMISSION='allow'; opencode");
  check('a POSIX shell before the command', remoteCommandLine('opencode', { OPENCODE_PERMISSION: 'allow' }, 'me@box:~$') === 'OPENCODE_PERMISSION=allow opencode');
  check('nothing unsafe is typed', remoteCommandLine('opencode', { 'BAD NAME': 'x', OK: 'a b' }, 'me@box:~$') === 'opencode');
  check('a continue falls back to a fresh start in cmd and POSIX shells', remoteCommandLine('claude --continue', {}, 'alex@LAPTOP C:\\Users\\alex>', 'claude') === 'claude --continue || claude'
    && remoteCommandLine('claude --continue', {}, 'me@box:~$', 'claude') === 'claude --continue || claude');
  check('and in PowerShell', remoteCommandLine('claude --continue', {}, 'PS C:\\Users\\me>', 'claude') === 'claude --continue; if (-not $?) { claude }');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
