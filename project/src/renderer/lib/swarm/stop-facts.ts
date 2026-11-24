import { CLI_KINDS, enumIndex, whole } from '../launch-metrics';
import type { TerminalStopReport } from '../../../shared/types';

export const STOP_MODES = ['hard', 'graceful'] as const;
export const STOP_REASONS = ['agent-stop', 'stop-all', 'hard-stop-all', 'close', 'project closed', 'destroy', 'replaced',
  'cli-gone', 'resume-exited-cli', 'swarm-stuck-agent', 'swarm-budget-exhausted', 'remove-agent', 'reengage', 'relaunch', 'other'] as const;

export interface StopTerminalOutcome { cli: string; recorded: number; survivors: number; escaped: number; remaining: number; waitedMs: number }
export interface SwarmStopSummary { mode: 'graceful' | 'hard'; reason?: string; outcomes: StopTerminalOutcome[] }

export const stopTerminalOutcome = (cli: string, report: TerminalStopReport): StopTerminalOutcome => ({
  cli, recorded: whole(report.recorded, 100_000), survivors: whole(report.survivors, 100_000), escaped: whole(report.escaped, 100_000),
  remaining: whole(report.remaining, 100_000), waitedMs: whole(report.waitedMs, 3_600_000),
});

export const stopLeftSomething = (summary: SwarmStopSummary): boolean => summary.outcomes.some(o => o.survivors > 0);

export function swarmStopFacts(summary: SwarmStopSummary): Record<string, number> | undefined {
  const hit = summary.outcomes.filter(o => o.survivors > 0);
  if (!hit.length) return;
  const sum = (list: StopTerminalOutcome[], key: 'recorded' | 'survivors' | 'escaped' | 'remaining') => list.reduce((n, o) => n + o[key], 0);
  const worst = hit.reduce((a, b) => (b.survivors > a.survivors ? b : a));
  return {
    stopSurvivors: sum(hit, 'survivors'), stopEscaped: sum(hit, 'escaped'), stopRemaining: sum(hit, 'remaining'),
    stopRecorded: sum(summary.outcomes, 'recorded'), stopTerminals: summary.outcomes.length, stopSurvivedTerminals: hit.length,
    stopWaitedMs: Math.max(...summary.outcomes.map(o => o.waitedMs)),
    stopMode: enumIndex(STOP_MODES, summary.mode), stopCliKind: enumIndex(CLI_KINDS, worst.cli),
    stopReason: enumIndex(STOP_REASONS, summary.reason),
  };
}

export function swarmStopLogLine(summary: SwarmStopSummary): string {
  const f = swarmStopFacts(summary);
  if (!f) return '';
  return `${f.stopSurvivors} of ${f.stopRecorded} processes outlived a ${summary.mode} stop (${summary.reason ?? 'other'}) in ${f.stopSurvivedTerminals} of ${f.stopTerminals} terminals;`
    + ` ${f.stopEscaped} were outside their terminal job, ${f.stopRemaining} still ran after a direct kill; CLI ${CLI_KINDS[f.stopCliKind]}`;
}
