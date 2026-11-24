async function main() {
const { cdCommandFor, shellPath } = await import('../src/renderer/lib/shell-paths');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}

{
  const cmd = 'C:\\Windows\\System32\\cmd.exe';
  check('cmd gets /d, or it stays on the drive it was on',
    cdCommandFor(cmd, 'D:\\work') === 'cd /d D:\\work', cdCommandFor(cmd, 'D:\\work'));
  check('a bare cmd.exe is still cmd',
    cdCommandFor('cmd.exe', 'D:\\work') === 'cd /d D:\\work', cdCommandFor('cmd.exe', 'D:\\work'));
  check('a space in the folder is quoted',
    cdCommandFor(cmd, 'D:\\My Work') === 'cd /d "D:\\My Work"', cdCommandFor(cmd, 'D:\\My Work'));
}

{
  check('powershell needs no /d',
    cdCommandFor('powershell.exe', 'D:\\work') === 'cd D:\\work', cdCommandFor('powershell.exe', 'D:\\work'));
  check('...and still gets its quotes',
    cdCommandFor('pwsh.exe', 'D:\\My Work') === 'cd "D:\\My Work"', cdCommandFor('pwsh.exe', 'D:\\My Work'));
  check('a path with a shell metacharacter is quoted',
    cdCommandFor('powershell.exe', 'D:\\a(1)') === 'cd "D:\\a(1)"', cdCommandFor('powershell.exe', 'D:\\a(1)'));
}

{
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  check('a windows path becomes an MSYS one for bash',
    shellPath(bash, 'D:\\work\\sub') === '/d/work/sub', shellPath(bash, 'D:\\work\\sub'));
  check('and the cd is quoted the posix way',
    cdCommandFor(bash, 'D:\\My Work') === "cd '/d/My Work'", cdCommandFor(bash, 'D:\\My Work'));
  check('zsh counts as posix too',
    shellPath('/usr/bin/zsh', 'C:\\x') === '/c/x', shellPath('/usr/bin/zsh', 'C:\\x'));
}

{
  check('a posix path is left alone',
    shellPath('/bin/bash', '/home/me/x') === '/home/me/x');
  check('a plain posix cd is bare',
    cdCommandFor('/bin/bash', '/home/me/x') === 'cd /home/me/x', cdCommandFor('/bin/bash', '/home/me/x'));
  check('a posix folder with a space is single-quoted',
    cdCommandFor('/bin/bash', '/home/me/my work') === "cd '/home/me/my work'");
}

{
  check('an unknown shell is treated as the plain case',
    cdCommandFor('', 'D:\\work') === 'cd D:\\work', cdCommandFor('', 'D:\\work'));
  check('a shell whose name merely CONTAINS cmd is not cmd',
    cdCommandFor('C:\\tools\\cmdlet.exe', 'D:\\work') === 'cd D:\\work',
    cdCommandFor('C:\\tools\\cmdlet.exe', 'D:\\work'));
}

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
