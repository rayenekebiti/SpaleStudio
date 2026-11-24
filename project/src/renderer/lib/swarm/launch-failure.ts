import { reportDiagnostic } from '../../stores/diagnostic-report-store';
import { isReportableLaunchFailure, launchExitCode, swarmFailureCode } from './launch-failure-code';

export function reportSwarmLaunchFailure(message: string, label: string, facts: Record<string, number> = {}): void {
  if (!isReportableLaunchFailure(message)) return;
  const exitCode = launchExitCode(message);
  if (exitCode !== undefined && facts.exitCode === undefined) facts = { ...facts, exitCode };
  reportDiagnostic('cli-unavailable', `${label} could not be started`,
    'The agent CLI could not be started. The technical details of this error are kept in this window.',
    'swarm-launch-failed',
    { schema: 1, component: 'provider', operation: 'create-terminal', errorType: 'Error',
      errorCode: swarmFailureCode(message), stack: [], facts });
}
