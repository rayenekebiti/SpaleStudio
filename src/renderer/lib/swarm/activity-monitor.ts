import { getAgentCli } from '../../../shared/agent-clis';
import type { SwarmAgent, SwarmAgentStatus } from './types';
import { onTerminalData, onTerminalExit, onTerminalInput } from './terminal-feed';
import { launchFailure } from './launch-screen';
import { createTerminalTextDecoder, extractActivityText } from './activity-text';
import * as fsx from './fs';
import { detectProviderBlock, type ProviderBlock, type ProviderState } from '../resource-provider';

const BURST_DEBOUNCE_MS = 500;
const BURST_MAX_WAIT_MS = 2000;
const AUDIT_BASE_MS = 2500;
const AUDIT_ACTIVE_MS = 2000;
const AUDIT_INACTIVE_MS = 5000;
const AUDIT_MAX_MS = 10_000;
const SPAWN_GRACE_DEFAULT_MS = 15_000;
const INACTIVITY_IDLE_DEFAULT_MS = 8_000;
const HEARTBEAT_STALE_MS = 120_000;
const TURN_END_PAINT_GRACE_MS = 3000;
const SUSTAINED_OUTPUT_MS = 6000;
const BATCH_FLUSH_COUNT = 5;
const BATCH_FLUSH_MS = 500;

export interface ActivityPatch {
  workspaceId: string;
  agentId: string;
  timestamp: number;
  activityText?: string;
}

export interface ActivityMonitorCallbacks {
  onStatusChange: (workspaceId: string, agentId: string, status: SwarmAgentStatus) => void;
  onBatchActivity: (patches: ActivityPatch[]) => void;
  onProviderStateChange?: (workspaceId: string, agentId: string, state: ProviderState | null, reason?: string) => void;
  onHeartbeatStale?: (workspaceId: string, agentId: string) => void;
  onCliStopped?: (workspaceId: string, agentId: string, stop: CliStop) => void;
}

export interface CliStop { message: string; uptimeMs: number; shellExitCode?: number }

const EARLY_STOP_MS = 10 * 60_000;
const EARLY_SHELL_EXIT_MS = 60_000;

interface Tracked {
  agent: SwarmAgent;
  workspaceId: string;
}

export interface ActivityMonitor {
  registerAgent(agent: SwarmAgent): void;
  unregisterAgent(sessionId: string): void;
  updateAgentRef(sessionId: string, agent: SwarmAgent): void;
  reportStatusBySession(sessionId: string, status: 'running' | 'idle', evidenceAt?: number): boolean;
  isTracked(sessionId: string): boolean;
  clearProviderStateBySession(sessionId: string): void;
  setWorkspaceActive(workspaceId: string, active: boolean): void;
  requestImmediateAudit(): void;
  destroy(): void;
}

function spawnGraceMs(agent: SwarmAgent): number {
  return getAgentCli(agent.agentType)?.spawnGraceMs ?? SPAWN_GRACE_DEFAULT_MS;
}

function inactivityIdleMs(agent: SwarmAgent): number {
  return getAgentCli(agent.agentType)?.inactivityIdleMs ?? INACTIVITY_IDLE_DEFAULT_MS;
}

export function createActivityMonitor(cb: ActivityMonitorCallbacks): ActivityMonitor {
  const tracked = new Map<string, Tracked>();
  const lastOutputAt = new Map<string, number>();
  const lastMeaningfulAt = new Map<string, number>();
  const stopReported = new Set<string>();
  const reportStop = (sid: string, message: string, maxUptimeMs: number, shellExitCode?: number) => {
    const tr = tracked.get(sid);
    if (!tr || destroyed || stopReported.has(sid) || !cb.onCliStopped) return;
    const uptimeMs = Date.now() - (tr.agent.startedAt ?? Date.now());
    if (uptimeMs < 0 || uptimeMs > maxUptimeMs) return;
    stopReported.add(sid);
    cb.onCliStopped(tr.workspaceId, tr.agent.id, { message, uptimeMs, ...(shellExitCode !== undefined ? { shellExitCode } : {}) });
  };
  const lastMeaningfulPaint = new Map<string, string>();
  const lastTurnStartAt = new Map<string, number>();
  const burstTimer = new Map<string, ReturnType<typeof setTimeout>>();
  const burstStart = new Map<string, number>();
  const pending = new Map<string, string>();
  const decoders = new Map<string, ReturnType<typeof createTerminalTextDecoder>>();
  const idleTimer = new Map<string, ReturnType<typeof setTimeout>>();
  const staleNotified = new Set<string>();
  const explicitIdleAt = new Map<string, number>();
  const repaintSince = new Map<string, number>();
  const lastBurstAt = new Map<string, number>();
  const activeWorkspaces = new Set<string>();
  const lastAudit = new Map<string, number>();
  let destroyed = false;
  let auditing = false;
  let auditAgain = false;
  let quietAudits = 0;
  let auditTimer: ReturnType<typeof setTimeout> | null = null;
  let visible = typeof document === 'undefined' ? true : !document.hidden;
  const onVisibility = () => { visible = !document.hidden; };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);

  const batch = new Map<string, ActivityPatch>();
  let batchTimer: ReturnType<typeof setTimeout> | null = null;
  const flushBatch = () => {
    if (batchTimer) { clearTimeout(batchTimer); batchTimer = null; }
    if (batch.size === 0) return;
    const patches = Array.from(batch.values());
    batch.clear();
    cb.onBatchActivity(patches);
  };
  const queueActivity = (p: ActivityPatch) => {
    batch.set(p.agentId, p);
    if (batch.size >= BATCH_FLUSH_COUNT) { flushBatch(); return; }
    if (!batchTimer) batchTimer = setTimeout(flushBatch, BATCH_FLUSH_MS);
  };

  const clearIdle = (sid: string) => {
    const t = idleTimer.get(sid);
    if (t) { clearTimeout(t); idleTimer.delete(sid); }
  };
  const armIdle = (sid: string) => {
    clearIdle(sid);
    const tr = tracked.get(sid);
    if (!tr || tr.agent.wslPlanId || tr.agent.providerState || tr.agent.status !== 'running') return;
    const wait = inactivityIdleMs(tr.agent);
    idleTimer.set(sid, setTimeout(() => {
      idleTimer.delete(sid);
      const t2 = tracked.get(sid);
      if (!t2 || t2.agent.wslPlanId || t2.agent.status !== 'running') return;
      const last = lastOutputAt.get(sid) ?? t2.agent.createdAt;
      if (Date.now() - last < wait) return;
      t2.agent = { ...t2.agent, status: 'idle' };
      cb.onStatusChange(t2.workspaceId, t2.agent.id, 'idle');
    }, Math.max(0, wait - (Date.now() - (lastOutputAt.get(sid) ?? tr.agent.createdAt)))));
  };

  const setStatus = (sid: string, status: SwarmAgentStatus) => {
    const tr = tracked.get(sid);
    if (!tr || tr.agent.status === status || (status === 'running' && tr.agent.providerState)) return;
    if (tr.agent.status === 'done' || tr.agent.status === 'error') return;
    tr.agent = { ...tr.agent, status };
    if (status === 'running') { lastOutputAt.set(sid, Date.now()); armIdle(sid); } else clearIdle(sid);
    staleNotified.delete(sid);
    cb.onStatusChange(tr.workspaceId, tr.agent.id, status);
  };

  const setProviderBlock = (sid: string, block: ProviderBlock | null) => {
    const tr = tracked.get(sid);
    if (!tr || destroyed || tr.agent.status === 'done' || tr.agent.status === 'error') return;
    const state = block?.state ?? null;
    if ((tr.agent.providerState ?? null) === state && tr.agent.providerReason === block?.reason) return;
    tr.agent = { ...tr.agent, providerState: state, providerReason: block?.reason };
    clearIdle(sid);
    staleNotified.delete(sid);
    cb.onProviderStateChange?.(tr.workspaceId, tr.agent.id, state, block?.reason);
    if (block) setStatus(sid, 'idle');
  };

  const flushBurst = (sid: string) => {
    const t = burstTimer.get(sid);
    if (t) { clearTimeout(t); burstTimer.delete(sid); }
    burstStart.delete(sid);
    const tr = tracked.get(sid);
    if (!tr) { pending.delete(sid); return; }
    const now = Date.now();
    lastOutputAt.set(sid, now);
    const previousBurst = lastBurstAt.get(sid);
    lastBurstAt.set(sid, now);
    staleNotified.delete(sid);
    const wasSpawning = tr.agent.status === 'spawning';
    const wasIdle = tr.agent.status === 'idle';
    const chunk = pending.get(sid) ?? '';
    pending.delete(sid);
    const stopped = chunk.includes('Studio]') ? launchFailure(chunk) : null;
    if (stopped && /exited/.test(stopped)) reportStop(sid, stopped, EARLY_STOP_MS);
    decoders.get(sid)?.takeLines();
    const block = detectProviderBlock(chunk);
    if (block) setProviderBlock(sid, block);
    if (tr.agent.providerState) {
      queueActivity({ workspaceId: tr.workspaceId, agentId: tr.agent.id, timestamp: now, activityText: tr.agent.providerReason });
      clearIdle(sid);
      return;
    }
    const text = chunk ? extractActivityText(chunk) ?? undefined : undefined;
    const paint = text ? chunk.split('\n').filter(line => extractActivityText(line, 8192) !== null).map(line => line.trim()).join('\n') : '';
    const samePaint = !!paint && lastMeaningfulPaint.get(sid) === paint;
    if (wasIdle && explicitIdleAt.has(sid) && (!paint || samePaint)) return;
    if (paint) { lastMeaningfulAt.set(sid, now); lastMeaningfulPaint.set(sid, paint); }
    if (wasSpawning && !text) { armIdle(sid); return; }
    if (wasIdle && text && explicitIdleAt.has(sid) && !sustainedOutput(sid, now, previousBurst)) return;
    if (wasSpawning || (wasIdle && text)) {
      explicitIdleAt.delete(sid); repaintSince.delete(sid);
      tr.agent = { ...tr.agent, status: 'running' };
      cb.onStatusChange(tr.workspaceId, tr.agent.id, 'running');
    }
    queueActivity({ workspaceId: tr.workspaceId, agentId: tr.agent.id, timestamp: now, activityText: text });
    armIdle(sid);
  };

  const sustainedOutput = (sid: string, now: number, previousBurst: number | undefined): boolean => {
    const tr = tracked.get(sid);
    const window = tr ? inactivityIdleMs(tr.agent) : INACTIVITY_IDLE_DEFAULT_MS;
    if (previousBurst === undefined || now - previousBurst > window || !repaintSince.has(sid)) { repaintSince.set(sid, now); return false; }
    return now - (repaintSince.get(sid) ?? now) >= SUSTAINED_OUTPUT_MS;
  };

  const offData = onTerminalData((sid, data) => {
    const tr = tracked.get(sid);
    if (destroyed || !tr || tr.agent.status === 'done' || tr.agent.status === 'error' || data.length === 0) return;
    let decoder = decoders.get(sid);
    if (!decoder) { decoder = createTerminalTextDecoder(); decoders.set(sid, decoder); }
    decoder.write(data);
    const painted = decoder.read();
    pending.set(sid, painted);
    const block = detectProviderBlock(painted);
    if (block && block.state !== tr.agent.providerState) setProviderBlock(sid, block);
    const now = Date.now();
    if (!burstStart.has(sid)) burstStart.set(sid, now);
    if (now - (burstStart.get(sid) ?? now) >= BURST_MAX_WAIT_MS) { flushBurst(sid); return; }
    const t = burstTimer.get(sid);
    if (t) clearTimeout(t);
    burstTimer.set(sid, setTimeout(() => flushBurst(sid), BURST_DEBOUNCE_MS));
  });

  const offExit = onTerminalExit((sid, code) => {
    const tr = tracked.get(sid);
    if (!tr) return;
    reportStop(sid, `CLI stopped: its terminal exited with code ${code ?? 'unknown'}`, EARLY_SHELL_EXIT_MS, typeof code === 'number' ? code : undefined);
    const t = burstTimer.get(sid);
    if (t) clearTimeout(t);
    burstTimer.delete(sid); burstStart.delete(sid); pending.delete(sid);
    decoders.delete(sid);
    clearIdle(sid);
    if (tr.agent.providerReason) queueActivity({ workspaceId: tr.workspaceId, agentId: tr.agent.id, timestamp: Date.now(), activityText: tr.agent.providerReason });
    setProviderBlock(sid, null);
    const status: SwarmAgentStatus = code === 0 ? 'done' : 'error';
    tr.agent = { ...tr.agent, status };
    staleNotified.delete(sid);
    cb.onStatusChange(tr.workspaceId, tr.agent.id, status);
  });

  const offInput = onTerminalInput((sid, data) => {
    if (destroyed || !tracked.has(sid) || !/[\r\n]/.test(data)) return;
    explicitIdleAt.delete(sid); repaintSince.delete(sid);
    lastMeaningfulAt.set(sid, Date.now());
    lastTurnStartAt.set(sid, Date.now());
  });

  const audit = async () => {
    if (!visible || destroyed) return;
    const now = Date.now();
    const due: string[] = [];
    for (const [sid, tr] of tracked) {
      if (tr.agent.status === 'done' || tr.agent.status === 'error') continue;
      const active = activeWorkspaces.has(tr.workspaceId);
      const last = lastAudit.get(tr.workspaceId) ?? 0;
      if (!active && now - last < AUDIT_MAX_MS) continue;
      due.push(sid);
    }
    if (due.length === 0) return;
    let changed = false;
    const probe = fsx.hasProcessProbe();
    for (const sid of due) {
      const tr = tracked.get(sid);
      if (!tr || tr.agent.status === 'done' || tr.agent.status === 'error') continue;
      lastAudit.set(tr.workspaceId, now);
      if (tr.agent.wslPlanId) continue;
      const pid = tr.agent.pid;
      const alive = probe ? await fsx.processHasChildren(pid) : null;
      if (destroyed || tracked.get(sid) !== tr || tr.agent.pid !== pid || tr.agent.wslPlanId) continue;
      const currentStatus: SwarmAgentStatus | undefined = tracked.get(sid)?.agent.status;
      if (currentStatus === 'done' || currentStatus === 'error' || tr.agent.providerState) continue;
      const last = lastOutputAt.get(sid) ?? tr.agent.createdAt;
      if (tr.agent.status === 'running' && now - last > inactivityIdleMs(tr.agent)) {
        setStatus(sid, 'idle');
        changed = true;
      }
      if (alive === true) {
        if (tr.agent.status === 'spawning') {
          tr.agent = { ...tr.agent, status: 'running' };
          cb.onStatusChange(tr.workspaceId, tr.agent.id, 'running');
          queueActivity({ workspaceId: tr.workspaceId, agentId: tr.agent.id, timestamp: now, activityText: '' });
          changed = true;
        } else if (tr.agent.status === 'running' && now - last > inactivityIdleMs(tr.agent)) {
          clearIdle(sid);
          tr.agent = { ...tr.agent, status: 'idle' };
          cb.onStatusChange(tr.workspaceId, tr.agent.id, 'idle');
          changed = true;
        }
        if ((tr.agent.status === 'running' || tr.agent.status === 'idle') && now - last > HEARTBEAT_STALE_MS && !staleNotified.has(sid)) {
          staleNotified.add(sid);
          cb.onHeartbeatStale?.(tr.workspaceId, tr.agent.id);
        }
        continue;
      }
      if (alive === false) {
        if (tr.agent.status === 'running') {
          staleNotified.delete(sid);
          tr.agent = { ...tr.agent, status: 'idle' };
          cb.onStatusChange(tr.workspaceId, tr.agent.id, 'idle');
          changed = true;
          continue;
        }
      }
      if (tr.agent.status === 'spawning' && now - tr.agent.createdAt > spawnGraceMs(tr.agent)) {
        tr.agent = { ...tr.agent, status: 'idle' };
        cb.onStatusChange(tr.workspaceId, tr.agent.id, 'idle');
        changed = true;
      } else if (alive === null && (tr.agent.status === 'running' || tr.agent.status === 'idle') && now - last > HEARTBEAT_STALE_MS && !staleNotified.has(sid)) {
        staleNotified.add(sid);
        cb.onHeartbeatStale?.(tr.workspaceId, tr.agent.id);
      }
    }
    quietAudits = changed ? 0 : quietAudits + 1;
  };
  const scheduleAudit = () => {
    if (destroyed) return;
    if (auditTimer) clearTimeout(auditTimer);
    const backoff = AUDIT_BASE_MS * 2 ** Math.min(quietAudits, 3);
    const floor = activeWorkspaces.size > 0 ? AUDIT_ACTIVE_MS : AUDIT_INACTIVE_MS;
    let wait = Math.max(floor, Math.min(backoff, AUDIT_MAX_MS));
    if (!visible) wait = AUDIT_MAX_MS;
    auditTimer = setTimeout(auditNow, wait);
  };
  const auditNow = () => {
    if (destroyed) return;
    if (!visible) { scheduleAudit(); return; }
    if (auditTimer) { clearTimeout(auditTimer); auditTimer = null; }
    if (auditing) { auditAgain = true; return; }
    auditing = true;
    void audit().catch((error) => console.warn('[swarm] activity audit failed', error)).finally(() => {
      auditing = false;
      if (destroyed) return;
      if (auditAgain) { auditAgain = false; auditNow(); } else scheduleAudit();
    });
  };
  scheduleAudit();

  return {
    registerAgent(agent) {
      if (!agent.sessionId || destroyed) return;
      tracked.set(agent.sessionId, { agent, workspaceId: agent.workspaceId });
      lastMeaningfulPaint.delete(agent.sessionId);
      lastTurnStartAt.delete(agent.sessionId);
      lastMeaningfulAt.set(agent.sessionId, Number.isFinite(agent.lastActivityAt) ? Math.min(Date.now(), agent.lastActivityAt!) : Date.now());
      explicitIdleAt.delete(agent.sessionId); repaintSince.delete(agent.sessionId); lastBurstAt.delete(agent.sessionId);
      if (Number.isFinite(agent.lastActivityAt)) lastOutputAt.set(agent.sessionId, Math.min(Date.now(), agent.lastActivityAt!));
      if (agent.providerState) setStatus(agent.sessionId, 'idle');
      armIdle(agent.sessionId);
      staleNotified.delete(agent.sessionId);
      quietAudits = Math.min(quietAudits, 1);
      auditNow();
    },
    unregisterAgent(sid) {
      const tr = tracked.get(sid);
      if (tr) batch.delete(tr.agent.id);
      tracked.delete(sid); stopReported.delete(sid);
      lastOutputAt.delete(sid);
      lastMeaningfulAt.delete(sid); lastMeaningfulPaint.delete(sid);
      lastTurnStartAt.delete(sid);
      explicitIdleAt.delete(sid); repaintSince.delete(sid); lastBurstAt.delete(sid);
      staleNotified.delete(sid);
      const t = burstTimer.get(sid);
      if (t) clearTimeout(t);
      burstTimer.delete(sid); burstStart.delete(sid); pending.delete(sid);
      decoders.delete(sid);
      clearIdle(sid);
    },
    updateAgentRef(sid, agent) {
      const tr = tracked.get(sid);
      if (!tr) return;
      tr.agent = agent;
      if (agent.status === 'done' || agent.status === 'error') staleNotified.delete(sid);
    },
    reportStatusBySession(sid, status, evidenceAt = Date.now()) {
      const tr = tracked.get(sid);
      if (!tr || destroyed) return false;
      const observed = Number.isFinite(evidenceAt) ? Math.min(Date.now(), evidenceAt) : 0;
      if (status === 'idle' && observed < (lastTurnStartAt.get(sid) ?? 0)) return false;
      const painted = (status === 'idle' ? lastMeaningfulAt.get(sid) : lastOutputAt.get(sid)) ?? 0;
      if (observed < painted && !(status === 'idle' && painted - observed <= TURN_END_PAINT_GRACE_MS)) return false;
      if (!tr.agent.wslPlanId && status === 'running' && Date.now() - observed >= inactivityIdleMs(tr.agent)) {
        explicitIdleAt.delete(sid); repaintSince.delete(sid);
        setStatus(sid, 'idle');
        return true;
      }
      if (status === 'idle') explicitIdleAt.set(sid, observed); else explicitIdleAt.delete(sid);
      repaintSince.delete(sid);
      if (status === 'running' && !tr.agent.providerState) lastOutputAt.set(sid, observed);
      if (status === 'running' && !tr.agent.providerState) lastMeaningfulAt.set(sid, observed);
      if (status === 'running' && !tr.agent.providerState) lastTurnStartAt.set(sid, observed);
      setStatus(sid, status);
      if (status === 'running' && !tr.agent.providerState) lastOutputAt.set(sid, observed);
      armIdle(sid);
      return true;
    },
    isTracked(sid) { return tracked.has(sid); },
    clearProviderStateBySession(sid) {
      setProviderBlock(sid, null);
      const timer = burstTimer.get(sid);
      if (timer) clearTimeout(timer);
      burstTimer.delete(sid); burstStart.delete(sid); pending.delete(sid); decoders.delete(sid);
      const tr = tracked.get(sid);
      if (tr) batch.delete(tr.agent.id);
      lastOutputAt.set(sid, Date.now());
      lastMeaningfulAt.set(sid, Date.now()); lastMeaningfulPaint.delete(sid);
    },
    setWorkspaceActive(workspaceId, active) {
      if (active) { activeWorkspaces.add(workspaceId); lastAudit.delete(workspaceId); } else activeWorkspaces.delete(workspaceId);
    },
    requestImmediateAudit: auditNow,
    destroy() {
      destroyed = true;
      offData();
      offExit();
      offInput();
      if (auditTimer) clearTimeout(auditTimer);
      auditTimer = null;
      if (batchTimer) clearTimeout(batchTimer);
      batchTimer = null; batch.clear();
      for (const t of burstTimer.values()) clearTimeout(t);
      for (const t of idleTimer.values()) clearTimeout(t);
      burstTimer.clear(); idleTimer.clear(); pending.clear(); decoders.clear(); tracked.clear(); lastOutputAt.clear();
      explicitIdleAt.clear(); repaintSince.clear(); lastBurstAt.clear();
      lastMeaningfulAt.clear(); lastMeaningfulPaint.clear();
      lastTurnStartAt.clear();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
