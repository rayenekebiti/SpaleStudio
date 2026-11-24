import assert from 'node:assert/strict';
import { LAUNCH_FAILURE_CODES, swarmFailureCode, isReportableLaunchFailure, launchExitCode, launchFailureText } from '../src/renderer/lib/swarm/launch-failure-code';
import { DIAGNOSTIC_SCHEMA } from '../src/shared/diagnostic-details';

const known = new Set(Object.keys(DIAGNOSTIC_SCHEMA.errors));
for (const [, code] of LAUNCH_FAILURE_CODES) assert.ok(known.has(code), `${code} is a schema error code`);
assert.ok(known.has(swarmFailureCode('anything at all')));
const cases: Array<[string, string]> = [
  ['Swarm CLI directory differs from its installed profile', 'swarm-launch-refused'],
  ['Claude Code CLI is unavailable (not-found). npm i -g …', 'cli-unavailable'],
  ['The CLI did not start.', 'pty-exit-failed'],
  ['CLI not running after 30s', 'pty-exit-failed'],
  ['[SpaleStudio] ERROR: CLI is not installed. To add it, run: npm i -g opencode-ai@latest', 'cli-unavailable'],
  ["[SpaleStudio] ERROR: 'codex' CLI is not installed.", 'cli-unavailable'],
  ['[SpaleStudio] ERROR: CLI is not installed in this WSL distro. Inside WSL, run: npm i -g opencode-ai@latest', 'cli-unavailable'],
  ['Gave up after 3 tries: Access is denied. (os error 5)', 'permission-denied'],
  ['Gave up after 3 tries: something unexpected', 'unknown'],
  ['The terminal process could not start', 'pty-start-failed'],
  ['The native launch queue did not acknowledge the command.', 'timeout'],
  ['Access is denied. (os error 5)', 'permission-denied'],
  ['The network is unreachable.', 'network-failed'],
  ['This model is not on this account.', 'invalid-state'],
  ['C:\Users\someone\weird failure', 'unknown'],
  ['[SpaleStudio] CLI exited with code -1073741795', 'cpu-unsupported'],
  ['CLI stopped: exited with code 3221225501', 'cpu-unsupported'],
  ['Cline CLI is unavailable (Cline needs a processor with AVX2, and AMD Athlon(tm) X4 840 does not have it.)', 'cpu-unsupported'],
  ['[SpaleStudio] CLI exited with code 1', 'pty-exit-failed'],
];
for (const [message, code] of cases) assert.equal(swarmFailureCode(message), code, message);
assert.equal(isReportableLaunchFailure('RESOURCE_QUEUED:Waiting for safe system capacity'), false);
assert.equal(isReportableLaunchFailure('Swarm CLI profile differs from its resolved launch'), true);
assert.equal(launchExitCode('[SpaleStudio] CLI exited with code -1073741795'), 3221225501);
assert.equal(launchExitCode('[SpaleStudio] CLI exited with code 7'), 7);
assert.equal(launchExitCode('no code here'), undefined);
assert.match(launchFailureText('[SpaleStudio] CLI exited with code -1073741795', 'OpenCode'), /^OpenCode stopped as soon as it started: this processor lacks instructions \(AVX2\)/);
assert.equal(launchFailureText('[SpaleStudio] CLI exited with code 1', 'OpenCode'), '[SpaleStudio] CLI exited with code 1', 'other failures keep their own words');
console.log(`swarm launch failure codes: ${cases.length} cases, all schema codes`);
