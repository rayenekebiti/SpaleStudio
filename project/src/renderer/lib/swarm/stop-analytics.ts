import { reportDiagnostic } from '../../stores/diagnostic-report-store';
import { launchLog } from './launch-log';
import { swarmStopFacts, swarmStopLogLine, type SwarmStopSummary } from './stop-facts';

export function reportSwarmStopSurvivors(summary: SwarmStopSummary): void {
  const facts = swarmStopFacts(summary);
  if (!facts) return;
  launchLog('Swarm stop', facts.stopWaitedMs, swarmStopLogLine(summary));
  const still = facts.stopRemaining > 0;
  reportDiagnostic('app-error', still ? 'Some Swarm processes are still running' : 'Swarm stop had to end leftover processes',
    still ? 'Stopping the Swarm left processes running that could not be ended. Restarting SpaleStudio ends them.'
      : 'Processes started by stopped Swarm agents outlived their terminal and were ended directly.',
    'process-survived-stop',
    { schema: 1, component: 'terminal', operation: 'stop-agent', errorType: 'Error', errorCode: 'process-survived-stop', stack: [], facts });
}
