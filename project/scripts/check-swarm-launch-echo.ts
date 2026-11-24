import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildResumeCommand, guardCommand } from '../src/renderer/lib/swarm/command';
import { launchFailure } from '../src/renderer/lib/swarm/launch-screen';
import { launchExitCode, swarmFailureCode } from '../src/renderer/lib/swarm/launch-failure-code';

const observedEcho = ' || echo [SpaleStudio] CLI exited abnormally) else (echo [\r\n\x1b[14;61H[SpaleStudio] ERROR: CLI is not installed. To add it, run: npm i -g \r\n\x1b[14;61H @openai/codex)\r\n';
assert.match(launchFailure(observedEcho) || '', /CLI is not installed/, 'fixture reproduces the reported false positive');
for (const shell of ['cmd', 'powershell', 'posix', 'wsl'] as const) {
  const command = buildResumeCommand({ agentType: 'codex', nativeId: 'existing-session', autoApprove: false, launchMode: 'normal', shell, executablePath: shell === 'cmd' || shell === 'powershell' ? 'C:\\Tools\\codex.cmd' : '/opt/tools/codex' });
  assert.ok(command);
  for (let i = 0; i < command.length; i++) {
    assert.equal(launchFailure(command.slice(0, i) + '\r\n\x1b[14;61H' + command.slice(i)), null, shell + ' command echo at ' + i);
  }
}
if (process.platform === 'win32') {
  const dir = mkdtempSync(join(tmpdir(), 'spale-guard-'));
  const cli = join(dir, 'fixture.cmd');
  writeFileSync(cli, '@echo off\r\necho RESUME_OK\r\nexit /b 0\r\n');
  const run = (command: string) => spawnSync(process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', command], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
  const good = run(guardCommand(cli, '"' + cli + '"', 'install fixture', 'cmd'));
  assert.equal(good.status, 0, good.stderr); assert.match(good.stdout, /RESUME_OK/); assert.equal(launchFailure(good.stdout), null);
  const missing = run(guardCommand(join(dir, 'missing.cmd'), 'echo SHOULD_NOT_RUN', 'install fixture', 'cmd'));
  assert.doesNotMatch(missing.stdout, /SHOULD_NOT_RUN/); assert.match(launchFailure(missing.stdout) || '', /CLI is not installed/);
  const failed = run(guardCommand(cli, 'cmd.exe /d /c exit 7', 'install fixture', 'cmd'));
  assert.match(launchFailure(failed.stdout) || '', /CLI exited with code 7\b/);
  const illegal = run(guardCommand(cli, 'cmd.exe /d /c exit -1073741795', 'install fixture', 'cmd'));
  assert.match(launchFailure(illegal.stdout) || '', /CLI exited with code -1073741795\b/);
  assert.equal(swarmFailureCode(launchFailure(illegal.stdout) || ''), 'cpu-unsupported');
  assert.equal(launchExitCode(launchFailure(illegal.stdout) || ''), 3221225501);
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', guardCommand(join(dir, 'missing.exe'), 'Write-Output SHOULD_NOT_RUN', 'install fixture', 'powershell')], { encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(ps.stdout, /SHOULD_NOT_RUN/); assert.match(launchFailure(ps.stdout) || '', /CLI is not installed/);
}
console.log('PASS: all echo wrap positions in four shells are ignored; actual Windows launch failures still detected.');
