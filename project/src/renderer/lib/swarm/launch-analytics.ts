import { useResourceStore } from '../../stores/resource-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { enumIndex, launchFacts, launchRecord, resourceNumbers, ROLE_KINDS, type LaunchCarry, type LaunchTimer } from '../launch-metrics';
import { recordLocalMetric, technicalMetricsWanted } from '../local-technical-history';
import { noteSessionLaunch } from '../startup-metrics';

export interface LaunchInfo { agentCount: number; role?: string }

export function finishSwarmLaunch(carry: LaunchCarry | undefined, info: LaunchInfo, failureCode?: string): Record<string, number> | undefined {
  const timer: LaunchTimer | undefined = carry?.timer;
  if (!timer) return;
  const wanted = technicalMetricsWanted();
  if (!wanted && failureCode === undefined) return;
  const record = launchRecord(timer, {
    attempts: carry?.attempts ?? 1, allMs: carry?.allMs ?? timer.totalMs, requeues: carry?.requeues ?? 0,
    agentCount: info.agentCount, role: enumIndex(ROLE_KINDS, info.role),
    liveTerminals: useTerminalStore.getState().sessions.length,
    ...resourceNumbers(useResourceStore.getState().snapshot),
  }, failureCode);
  if (wanted) { recordLocalMetric(0, record); noteSessionLaunch(record); }
  return failureCode === undefined ? undefined : launchFacts(record);
}
