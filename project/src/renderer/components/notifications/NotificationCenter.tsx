import { PermissionActions } from './PermissionActions';

import { openDiagnosticReport } from '../../stores/diagnostic-report-dialog-store';
import React, { useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  Sparkles,
  Cpu,
  Download,
  Zap,
  Terminal,
  PackageCheck,
  XCircle,
  ShieldAlert,
  HardDrive,
  Mic,
  Clock,
  X,
  Check,
  Trash2,
} from 'lucide-react';
import { useNotificationStore } from '../../stores/notification-store';
import { HOVER_READ_DWELL_MS, readsOnTrigger } from '../../lib/notify/read';
import { type AgentPrompt } from '../../../shared/agent-prompt';
import { activateNotification } from '../../lib/notify/activate';
import type { NotifyTarget } from '../../lib/notify/types';
import '../../styles/notification-center.css';


export type NotificationCenterType =
  | 'anthropic-update'
  | 'claude-model-update'
  | 'agent-finished'
  | 'terminal-error'
  | 'build-success'
  | 'build-failed'
  | 'security-warning'
  | 'voice-command-result'
  | 'notify-error'
  | 'notify-done'
  | 'notify-info'
  | 'notify-input'
  | 'storage-error'
  | 'resource-pressure';

export type NotificationPriority = 'low' | 'normal' | 'high' | 'critical';

interface CenterNotification {
  id: string;
  title: string;
  body?: string;
  type: string;
  source?: string;
  priority?: NotificationPriority;
  timestamp: number;
  read?: boolean;
  snoozedUntil?: number | null;
  target?: NotifyTarget;
  sessionId?: string;
  agentId?: number;
  actionLabel?: string;
  apkPath?: string;
  prompt?: AgentPrompt;
  promptId?: string;
  promptError?: string;
  diagnosticId?: string;
  diagnosticCode?: import('../../../shared/types').DiagnosticCode;
}

interface TypeMeta {
  label: string;
  Icon: React.ComponentType<{ size?: number | string; className?: string }>;
  tone: 'accent' | 'warm' | 'success' | 'error' | 'warning' | 'info';
}


const TYPE_META: Record<NotificationCenterType, TypeMeta> = {
  'anthropic-update':     { label: 'Anthropic',      Icon: Sparkles,     tone: 'warm' },
  'claude-model-update':  { label: 'Claude model',   Icon: Cpu,          tone: 'warm' },
  'agent-finished':       { label: 'Agent',          Icon: Zap,          tone: 'accent' },
  'terminal-error':       { label: 'Terminal',       Icon: Terminal,     tone: 'error' },
  'build-success':        { label: 'Build',          Icon: PackageCheck, tone: 'success' },
  'build-failed':         { label: 'Build',          Icon: XCircle,      tone: 'error' },
  'security-warning':     { label: 'Security',       Icon: ShieldAlert,  tone: 'warning' },
  'voice-command-result': { label: 'Voice command',  Icon: Mic,          tone: 'accent' },
  'notify-error':         { label: 'Error',          Icon: XCircle,      tone: 'error' },
  'notify-done':          { label: 'Done',           Icon: Check,        tone: 'success' },
  'notify-info':          { label: 'Update',         Icon: Bell,         tone: 'info' },
  'notify-input':         { label: 'Input needed',   Icon: ShieldAlert,  tone: 'warning' },
  'storage-error':        { label: 'Storage', Icon: HardDrive, tone: 'error' },
  'resource-pressure':    { label: 'Resources', Icon: Cpu, tone: 'warning' },
};

const FALLBACK_META: TypeMeta = { label: 'Notification', Icon: Bell, tone: 'info' };

function metaFor(type: string): TypeMeta {
  return (TYPE_META as Record<string, TypeMeta>)[type] ?? FALLBACK_META;
}


const SNOOZE_MS = 15 * 60 * 1000;

function timeAgo(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function isSnoozed(n: CenterNotification): boolean {
  return typeof n.snoozedUntil === 'number' && n.snoozedUntil > Date.now();
}


const NotificationRow: React.FC<{
  n: CenterNotification;
  onDismiss: (id: string) => void;
  onActivate: (n: CenterNotification) => void;
}> = ({ n, onDismiss, onActivate }) => {
  const meta = metaFor(n.type);
  const { Icon } = meta;
  const priority = n.priority ?? 'normal';
  const snoozed = isSnoozed(n);

  const handleSnooze = (e: React.MouseEvent) => {
    e.stopPropagation();
    useNotificationStore.getState().snooze(n.id, Date.now() + SNOOZE_MS);
  };

  const hasDeepLink = Boolean(n.target || n.sessionId || n.agentId != null);

  const hoverTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearHover = (): void => {
    if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
  };
  React.useEffect(() => clearHover, []);

  return (
    <div
      className={`nc-item rail tone-${meta.tone}${!n.read ? ' unread' : ''}${snoozed ? ' snoozed' : ''} priority-${priority}`}
      data-state={n.read ? undefined : priority === 'critical' ? 'alert' : 'focused'}
      onClick={() => onActivate(n)}
      tabIndex={0}
      onKeyDown={event=>{
        if(event.target===event.currentTarget && (event.key==='Enter' || event.key===' ')) {event.preventDefault();onActivate(n);}
      }}
      onMouseEnter={() => {
        if (!readsOnTrigger('hovered', n.read === true)) return;
        clearHover();
        hoverTimer.current = setTimeout(() => {
          hoverTimer.current = null;
          useNotificationStore.getState().markRead(n.id);
        }, HOVER_READ_DWELL_MS);
      }}
      onMouseLeave={clearHover}
      role="listitem"
    >
      <div className="nc-item-icon">
        <Icon size={16} />
      </div>

      <div className="nc-item-main">
        <div className="nc-item-head">
          <span className="nc-item-title">{n.title}</span>
          {(priority === 'high' || priority === 'critical') && (
            <span className={`nc-item-priority ${priority}`}>
              {priority === 'critical' ? 'Critical' : 'High'}
            </span>
          )}
        </div>

        {n.body && <div className="nc-item-body">{n.body}</div>}

        <div className="nc-item-meta">
          <span className="nc-item-source">{n.source || meta.label}</span>
          <span className="nc-item-dot">·</span>
          <span className="nc-item-time">{timeAgo(n.timestamp)}</span>
          {snoozed && (
            <>
              <span className="nc-item-dot">·</span>
              <span className="nc-item-snoozed"><Clock size={11} /> Snoozed</span>
            </>
          )}
        </div>


        {n.prompt && n.sessionId && <PermissionActions notification={n} />}

        {(hasDeepLink || n.apkPath) && (
          <div className="nc-item-actions">
            {hasDeepLink && (
              <button
                type="button"
                className="nc-action"
                onClick={(e) => { e.stopPropagation(); onActivate(n); }}
              >
                {n.actionLabel || 'View'}
              </button>
            )}
            {n.apkPath && (
              <button
                type="button"
                className="nc-action"
                onClick={(e) => {
                  e.stopPropagation();
                  try {
                    const dir = n.apkPath!.replace(/[/\\][^/\\]+$/, '');
                    window.spalestudio?.androidRevealInExplorer?.(dir);
                  } catch { }
                }}
              >
                <Download size={11} /> Reveal build
              </button>
            )}
          </div>
        )}
      </div>

      <div className="nc-item-controls">
        <button
          type="button"
          className="nc-ctl"
          title="Snooze 15 min"
          aria-label="Snooze 15 minutes"
          onClick={handleSnooze}
          disabled={snoozed}
        >
          <Clock size={14} />
        </button>
        <button
          type="button"
          className="nc-ctl danger"
          title="Dismiss"
          aria-label="Dismiss"
          onClick={(e) => { e.stopPropagation(); onDismiss(n.id); }}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
};


export const NotificationCenter: React.FC = () => {
  const history = useNotificationStore((s) => s.history) as unknown as CenterNotification[];
  const markAllRead = () => history.forEach(notice => useNotificationStore.getState().markRead(notice.id));
  const clearAll = () => history.forEach(notice => useNotificationStore.getState().dismissFromHistory(notice.id));
  const markRead = useNotificationStore((s) => s.markRead);
  const dismissFromHistory = useNotificationStore((s) => s.dismissFromHistory);

  const [, setTick] = useState(0);
  React.useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const handleActivate = (n: CenterNotification) => {
    if (!n.read) markRead(n.id);
    if (openDiagnosticReport(n)) return;
    activateNotification(n);
  };

  const { unread, read } = useMemo(() => {
    const sorted = [...history].sort((a, b) => b.timestamp - a.timestamp);
    return {
      unread: sorted.filter((n) => !n.read && !isSnoozed(n)),
      read: sorted.filter((n) => n.read || isSnoozed(n)),
    };
  }, [history]);

  const total = history.length;
  const muted = useNotificationStore((s) => s.muted);

  return (
    <div className="notification-center" role="list">
      <div className="nc-header">
        <div className="nc-header-left">
          <Bell size={14} className="nc-header-icon" />
          <span className="nc-header-title">Notifications</span>
          {unread.length > 0 && (
            <span className="badge badge-accent nc-header-badge">{unread.length}</span>
          )}
        </div>
        <div className="nc-header-actions">
          <button
            type="button"
            className={`btn btn-sm btn-ghost nc-mute${muted ? ' is-on' : ''}`}
            onClick={() => useNotificationStore.getState().setMuted(!muted)}
            aria-pressed={muted}
            title={muted ? 'Muted — no Windows notifications and no sound. Everything still lands here.' : 'Mute — keep notifications here, without Windows notifications or sound.'}
          >
            <BellOff size={12} /> {muted ? 'Muted' : 'Mute'}
          </button>
          {total > 0 && (
            <>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => markAllRead()}>
                <Check size={12} /> Mark all read
              </button>
              <button type="button" className="btn btn-sm btn-ghost nc-danger" onClick={() => clearAll()}>
                <Trash2 size={12} /> Clear
              </button>
            </>
          )}
        </div>
      </div>

      <div className="nc-body">
        {total === 0 ? (
          <div className="empty">
            <div className="empty-icon"><BellOff size={22} /></div>
            <div className="empty-title">Nothing needs you right now</div>
            <div className="empty-desc">
              Finished agents, build results and security alerts land here
              the moment they happen.
            </div>
          </div>
        ) : (
          <>
            {unread.length > 0 && (
              <section className="nc-group">
                <div className="nc-group-label">Unread</div>
                {unread.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    onDismiss={dismissFromHistory}
                    onActivate={handleActivate}
                  />
                ))}
              </section>
            )}
            {read.length > 0 && (
              <section className="nc-group">
                <div className="nc-group-label">Earlier</div>
                {read.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    onDismiss={dismissFromHistory}
                    onActivate={handleActivate}
                  />
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default NotificationCenter;
