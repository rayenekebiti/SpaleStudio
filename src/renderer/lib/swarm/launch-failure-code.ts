export const LAUNCH_FAILURE_CODES: Array<[RegExp, string]> = [
  [/exited with code (?:-1073741795|3221225501)\b|illegal instruction|needs a processor with AVX2/i, 'cpu-unsupported'],
  [/Swarm (CLI directory differs|helper directory changed|CLI profile differs|executable paths must be absolute)/, 'swarm-launch-refused'],
  [/CLI is unavailable|not-found|CLI not found|could not be found|is not installed|not recognized as/i, 'cli-unavailable'],
  [/CLI (stopped|did not start|not running)|exited (abnormally|with code)|exited before/i, 'pty-exit-failed'],
  [/could not (start|create|spawn)|failed to (start|spawn)|terminal process/i, 'pty-start-failed'],
  [/timed? ?out|did not (answer|respond|acknowledge)|no answer/i, 'timeout'],
  [/denied|not trusted|permission/i, 'permission-denied'],
  [/network|offline|internet|unreachable/i, 'network-failed'],
  [/not on this account|sign in/i, 'invalid-state'],
];

export function swarmFailureCode(message: string): string {
  return LAUNCH_FAILURE_CODES.find(([pattern]) => pattern.test(message))?.[1] ?? 'unknown';
}

export function isReportableLaunchFailure(message: string): boolean {
  return !/RESOURCE_QUEUED:|RESOURCE_DEFERRED:/.test(message);
}

export function launchExitCode(message: string): number | undefined {
  const m = /exited with code (-?\d{1,10})\b/.exec(message);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n < -2147483648 || n > 4294967295) return undefined;
  return n < 0 ? n + 4294967296 : n;
}

export function launchFailureText(message: string, cliName: string): string {
  if (swarmFailureCode(message) !== 'cpu-unsupported' || /needs a processor with AVX2/.test(message)) return message;
  return `${cliName} stopped as soon as it started: this processor lacks instructions (AVX2) that this ${cliName} build needs. Reinstalling may pick a build for older processors; otherwise use another agent CLI here.`;
}
