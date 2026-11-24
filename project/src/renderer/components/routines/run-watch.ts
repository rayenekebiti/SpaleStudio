import { providerForSession } from '../../lib/permission-context';
import type { SwarmMessage } from '../../lib/swarm/types';
import { useSwarmStore } from '../../stores/swarm-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { endRun, noteHeard, noteReport, pinRun, useRunLog, type RunRecord } from './run-log';
import { handTurnAfter, hearingLine, hearingOrder, hookVerdict, lastAgentMailAt, promptBehind, spentEnd, swarmVerdict, type TurnResponse } from './run-signal';


const responses = new Map<string, TurnResponse>();

const handTurns = new Map<string, string>();

const openOnSwarm = (r: RunRecord): boolean => r.signal === 'mail' && r.outcome === 'sent' && !r.end && !!r.workspaceId;

function onHook(agentId: string, event: Record<string, unknown>): void {
  const sessionId = agentId.split('.')[0];
  const session = useTerminalStore.getState().sessions.find((s) => s.id === sessionId);
  const lines = useRunLog.getState().runs.filter((r) => r.sessionId === sessionId
    && r.archiveId === session?.archiveId && r.outcome === 'sent' && !!r.signal);
  const archiveId = session?.archiveId;
  if (!archiveId || lines.length === 0) return;
  if (event.spale_archive_id === archiveId) {
    const heardAt = Date.now();
    for (const line of lines) noteHeard(line.id, heardAt);
  }
  const handTurn = handTurns.get(archiveId) ?? null;
  const run = hearingLine(lines, event, handTurn);
  const nextHandTurn = handTurnAfter(handTurn, event, !!run);
  if (nextHandTurn) handTurns.set(archiveId, nextHandTurn);
  else handTurns.delete(archiveId);
  if (!run) return;
  const verdict = hookVerdict({
    run,
    session,
    provider: providerForSession(sessionId),
    event: promptBehind(event),
    response: responses.get(run.id),
    nowMs: Date.now(),
  });
  if (!verdict) return;
  if (verdict.pin || verdict.turnAtMs) pinRun(run.id, verdict.pin, verdict.turnAtMs);
  if (verdict.response) responses.set(run.id, verdict.response);
  if (verdict.end) {
    responses.delete(run.id);
    endRun(run.id, verdict.end);
  }
}

function createSwarmSweep(): () => void {
  const read = new Map<string, { messages: SwarmMessage[]; status: string; open: number }>();
  return () => {
    const open = useRunLog.getState().runs.filter(openOnSwarm);
    if (open.length === 0) { read.clear(); return; }
    const { swarms } = useSwarmStore.getState();
    for (const workspaceId of new Set(open.map((r) => r.workspaceId as string))) {
      const record = swarms[workspaceId];
      if (!record) continue;
      const runs = open.filter((r) => r.workspaceId === workspaceId);
      const before = read.get(workspaceId);
      if (before?.messages === record.messages && before.status === record.status && before.open === runs.length) continue;
      read.set(workspaceId, { messages: record.messages, status: record.status, open: runs.length });
      const heardAt = lastAgentMailAt(record);
      for (const run of hearingOrder(runs)) {
        noteHeard(run.id, heardAt);
        const spent = spentEnd(run, useRunLog.getState().runs.filter((r) => r.workspaceId === workspaceId));
        const verdict = swarmVerdict(run, record, spent);
        if (verdict?.report) noteReport(run.id, verdict.report);
        if (verdict?.end) endRun(run.id, verdict.end);
      }
    }
  };
}

export function startRunWatch(): () => void {
  const offHooks = window.spalestudio?.onClaudeHookEvent?.(({ agentId, event }) => onHook(agentId, event));
  const sweep = createSwarmSweep();
  let lastRev = useSwarmStore.getState().rev;
  const offSwarms = useSwarmStore.subscribe((s) => {
    if (s.rev === lastRev) return;
    lastRev = s.rev;
    sweep();
  });
  sweep();
  return () => {
    try { offHooks?.(); } catch { }
    offSwarms();
  };
}
