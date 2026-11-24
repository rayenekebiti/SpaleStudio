import { getAgentCli } from '../../../../shared/agent-clis';
import { useNotificationStore } from '../../../stores/notification-store';
import { useTerminalStore } from '../../../stores/terminal-store';
import { useEnhancedWorkspaceStore } from '../../../stores/enhanced-workspace-store';
import { swarmAgentForSession, providerForSession } from '../../permission-context';
import { raise } from '../centre';
import type { NotifySignal } from '../types';
import { oneLine, plainNotifyText, toneForRole } from '../phrasing';

interface TurnState {
  nativeId: string;
  retiredRoots: Set<string>;
  sequence: number;
  pending: boolean;
  blocked: boolean;
  completed: Set<string>;
  response?: { turn: string; summary: string };
}

const runtimes = new Map<string, TurnState>();
const MAX_RUNTIMES = 256;
const MAX_RECEIPTS = 128;
const id = (value: unknown): string => typeof value === 'string' && value.length <= 256
  && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : '';
const text = (value: unknown, limit = 200): string => typeof value === 'string'
  ? oneLine(plainNotifyText(value.slice(0, 8192)), limit) : '';
function fingerprint(value: string): string {
  let a = 2166136261, b = 3339675911;
  for (let n = 0; n < value.length; n++) {
    const c = value.charCodeAt(n);
    a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822519);
  }
  return `${value.length}:${a >>> 0}:${b >>> 0}`;
}
function remember(set: Set<string>, key: string): void {
  set.add(key);
  while (set.size > MAX_RECEIPTS) set.delete(set.values().next().value!);
}

export function wireHookNotifications(): () => void {
  const permissionTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; archive: string }>();
  const cancelPermission = (sessionId: string) => {
    const waiting = permissionTimers.get(sessionId);
    if (waiting) clearTimeout(waiting.timer);
    permissionTimers.delete(sessionId);
  };
  const offSessions = useTerminalStore.subscribe(({ sessions }) => {
    for (const [sessionId, waiting] of permissionTimers) {
      const live = sessions.find(s => s.id === sessionId);
      if (!live?.isActive || live.archiveId !== waiting.archive || live.runtimeState === 'shell' || live.runtimeState === 'ended') cancelPermission(sessionId);
    }
  });
  const offHooks = window.spalestudio.onClaudeHookEvent?.(({ agentId, event }) => {
    const sessionId = agentId.split('.')[0];
    const session = useTerminalStore.getState().sessions.find(s => s.id === sessionId);
    if (!session?.isActive || session.runtimeState === 'shell' || session.runtimeState === 'ended') return;
    if (!session.archiveId || event.spale_archive_id !== session.archiveId || event.parent_session_id) return;
    const provider = providerForSession(sessionId);
    const reportedProvider = event.cli ?? event.agent ?? 'claude';
    if (!provider || reportedProvider !== provider) return;
    const name = event.hook_event_name;
    if (!['SessionStart', 'UserPromptSubmit', 'AgentResponse', 'Notification', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd'].includes(String(name))) return;
    const nativeId = id(event.session_id);
    if (!nativeId) return;
    const owned = swarmAgentForSession(sessionId);
    if (owned?.agent.nativeSessionId && owned.agent.nativeSessionId !== nativeId) return;
    const runtimeKey = JSON.stringify([session.id, session.archiveId, session.runtimeProcessId, session.pid, provider]);
    let state = runtimes.get(runtimeKey);
    if (!state) {
      state = { nativeId, retiredRoots: new Set(), sequence: 0, pending: false, blocked: false, completed: new Set() };
      runtimes.set(runtimeKey, state);
      while (runtimes.size > MAX_RUNTIMES) runtimes.delete(runtimes.keys().next().value!);
    }
    if (state.nativeId !== nativeId) {
      if (name !== 'SessionStart' || state.pending || state.retiredRoots.has(nativeId)) return;
      remember(state.retiredRoots, state.nativeId);
      state.nativeId = nativeId;
    }
    const project = text(session.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop(), 48);
    const providerName = getAgentCli(provider)?.name ?? provider;
    const label = text(owned?.agent.label || session.name || providerName, 64);
    const actor = [label, label.toLowerCase() === providerName.toLowerCase() ? '' : providerName, project].filter(Boolean).join(' · ');
    const task = owned?.swarm.tasks.find(t => t.id === owned.agent.currentTaskId);
    const taskTitle = text(task?.title, 140);
    const workspaceId = owned?.swarm.workspaceId ?? session.workspaceId
      ?? useEnhancedWorkspaceStore.getState().currentWorkspaceId ?? undefined;
    const publish = (signal: NotifySignal) => {
      if (event.spale_notifications_enabled !== false) raise(signal);
    };
    const signalBase = {
      source: owned ? 'swarm' as const : 'space' as const, actor,
      tone: owned ? toneForRole(owned.agent.role) : undefined,
      target: { surface: owned ? 'swarm' as const : 'space' as const, sessionId, workspaceId, entityId: owned?.agent.id },
      extra: { actionLabel: 'View result' },
    };
    if (name === 'Notification') {
      if (!['permission_prompt', 'agent_needs_input'].includes(String(event.notification_type)) || state.blocked) return;
      if (permissionTimers.has(sessionId)) return;
      const question = text(event.message) || 'The agent needs your permission to continue.';
      const receipt = JSON.stringify([nativeId, 'permission', state.sequence, id(event.tool_use_id), question]);
      if (state.completed.has(receipt)) return;
      const archive = session.archiveId;
      const timer = setTimeout(() => {
        permissionTimers.delete(sessionId);
        const live = useTerminalStore.getState().sessions.find(s => s.id === sessionId);
        if (!live?.isActive || live.archiveId !== archive || live.runtimeProcessId !== session.runtimeProcessId
          || live.pid !== session.pid || live.cliId !== session.cliId || live.runtimeState === 'shell' || live.runtimeState === 'ended' || state.blocked) return;
        remember(state.completed, receipt);
        const store = useNotificationStore.getState();
        if ([...store.notifications, ...store.toastQueue].some(n => n.sessionId === sessionId && n.prompt)) return;
        publish({ ...signalBase, kind: 'needs-input', subject: sessionId, predicate: 'needs your permission', body: question,
          extra: { actionLabel: 'View request', prompt: { kind: 'permission', question, options: [] } } });
      }, 800);
      permissionTimers.set(sessionId, { timer, archive });
      return;
    }
    if (['UserPromptSubmit', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd'].includes(String(name))) cancelPermission(sessionId);
    if (name === 'StopFailure') {
      state.blocked = true;
      state.pending = false; state.response = undefined;
      const reason = text(event.reason ?? event.message) || 'The agent reported that this turn stopped before completing.';
      const receipt = JSON.stringify([nativeId, 'failure', id(event.turn_id) || state.sequence, reason]);
      if (state.completed.has(receipt)) return;
      remember(state.completed, receipt);
      publish({ ...signalBase, kind: 'error', subject: `${runtimeKey}:${receipt}`, predicate: 'stopped before completing', body: reason });
      return;
    }
    if (name === 'AgentResponse') {
      const turn = id(event.turn_id), summary = text(event.last_assistant_message, 8192);
      if (turn && summary) state.response = { turn, summary };
      return;
    }
    if (name === 'UserPromptSubmit') {
      state.blocked = false;
      if (!state.pending) state.sequence++;
      state.pending = true;
      return;
    }
    if (name === 'SessionStart') return;
    if (name !== 'Stop' || event.is_interrupt === true || event.stop_hook_active === true
      || (typeof event.status === 'string' && !['completed', 'complete', 'success', 'succeeded'].includes(event.status))) {
      state.pending = false;
      state.blocked = true;
      state.response = undefined;
      return;
    }

    if (state.blocked) return;
    const turnId = id(event.turn_id);
    const summary = text(event.last_assistant_message, 8192)
      || (turnId && state.response?.turn === turnId ? state.response.summary : '');
    if (!turnId && !state.pending && !summary) return;
    const receipt = JSON.stringify([nativeId, turnId ? ['turn', turnId]
      : state.pending ? ['prompt', state.sequence] : ['summary', fingerprint(summary)]]);
    const summaryReceipt = summary ? JSON.stringify([nativeId, ['summary', fingerprint(summary)]]) : '';
    if (state.completed.has(receipt)) return;
    if (!turnId && !state.pending && summaryReceipt && state.completed.has(summaryReceipt)) return;
    remember(state.completed, receipt);
    if (summaryReceipt) remember(state.completed, summaryReceipt);
    state.pending = false;
    state.response = undefined;

    publish({
      ...signalBase, kind: 'completed',
      subject: `${runtimeKey}:${receipt}`, actor, predicate: 'finished',
      body: text(summary) || (taskTitle ? `Finished this turn on: ${taskTitle}` : 'The agent reported that this turn is complete.'),
      extra: { actionLabel: 'View result' },
    });
  }) ?? (() => {});
  return () => { offHooks(); offSessions(); for (const id of permissionTimers.keys()) cancelPermission(id); };
}
