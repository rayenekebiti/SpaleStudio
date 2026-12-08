import React, { useRef, useState, useEffect, useCallback } from 'react';
import ReactDOM from 'react-dom';
import {
  Bell, BellOff, X, Check, Trash2, PanelLeft, PanelRight,
} from 'lucide-react';
import { openDiagnosticReport } from '../../stores/diagnostic-report-dialog-store';
import { useProjectStore } from '../../stores/project-store';
import { ProjectSwitcher } from './ProjectSwitcher';
import { useTerminalStore } from '../../stores/terminal-store';
import { useNotificationStore, type SpaleNotification } from '../../stores/notification-store';
import { useAndroidStore } from '../../stores/android-store';
import { goToTarget, markReadOn } from '../../lib/notify/centre';
import { kindClass, kindWord, timeAgo, toneColor } from '../../lib/notify/present';
import { HOVER_READ_DWELL_MS, readsOnTrigger } from '../../lib/notify/read';
import { SourceMark } from '../common/NotifyMarks';
import { useSettingsStore } from '../../stores/settings-store';
import { SurfaceSwitch } from './SurfaceSwitch';
import { SpaceEditButton } from './SpaceEditButton';
import { SpaceChatButton } from './SpaceChatButton';
import { SpaleAppIcon } from '../common/SpaleLogo';
import { useRightPanelStore } from '../right-panel/right-panel-store';
import { useRightPanelShortcutKeys } from '../right-panel/RightPanel';
import { useRightPanelStyles } from '../right-panel/right-panel-styles';
import { useSuppressNativeOverlay } from '../browser/browser-store';


const NotifItem: React.FC<{ n: SpaleNotification; onClose: () => void }> = ({ n, onClose }) => {
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearHover = useCallback(() => {
    if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
  }, []);
  useEffect(() => clearHover, [clearHover]);

  const follow = () => {
    useNotificationStore.getState().markRead(n.id);
    if (openDiagnosticReport(n)) { onClose(); return; }
    if (n.target) goToTarget(n.target);
    else if (n.sessionId) useTerminalStore.getState().setActive(n.sessionId);
    onClose();
  };

  const word = kindWord(n.type);

  return (
    <div
      className={`notif-item ${kindClass(n.type)}${!n.read ? ' unread' : ''}`}
      style={{ ['--notif-actor' as string]: toneColor(n.tone) }}
      onClick={follow}
      tabIndex={0}
      onKeyDown={event => {
        if(event.target===event.currentTarget && (event.key==='Enter' || event.key===' ')) {event.preventDefault();follow();}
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
      {!n.read && <span className="notif-item-unread" aria-hidden="true" />}

      <div className="notif-item-mark">
        {n.notifySource
          ? <SourceMark source={n.notifySource} size={15} />
          : <Bell size={14} />}
      </div>

      <div className="notif-item-content">
        <div className="notif-item-head">
          <span className="notif-item-title">
            {n.actor && n.predicate ? (
              <>
                <span className="notif-item-actor">{n.actor}</span>
                {' '}
                <span className="notif-item-said">{n.predicate}</span>
              </>
            ) : n.title}
          </span>
          <span className="notif-item-time">{timeAgo(n.timestamp)}</span>
        </div>

        {n.body && <div className="notif-item-body" title={n.body}>{n.body}</div>}

        <div className="notif-item-meta">
          {n.source && <span className="notif-item-origin">{n.source}</span>}
          {n.source && word && <span className="notif-item-sep" aria-hidden="true">·</span>}
          {word && <span className="notif-item-word">{word}</span>}
        </div>

        {n.apkPath && (
          <div className="notif-item-actions">
            <button
              type="button"
              className="notif-item-action"
              onClick={(e) => {
                e.stopPropagation();
                const dir = n.apkPath!.replace(/[/\\][^/\\]+$/, '');
                window.spalestudio.androidRevealInExplorer(dir);
              }}
            >
              Open folder
            </button>
            <button
              type="button"
              className="notif-item-action primary"
              onClick={(e) => {
                e.stopPropagation();
                const store = useAndroidStore.getState();
                const deviceId = store.selectedDeviceId
                  || store.devices.find((d) => d.status === 'online')?.id;
                if (!deviceId || !n.apkPath) return;
                void window.spalestudio.androidInstallApk(n.apkPath, deviceId).then((result) => {
                  if (!result.success) return;
                  const pkg = store.projectInfo?.packageName;
                  if (pkg) void window.spalestudio.androidLaunchApp(deviceId, pkg);
                });
              }}
            >
              {n.actionLabel || 'Install'}
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        className="notif-item-close"
        aria-label="Dismiss"
        onClick={(e) => {
          e.stopPropagation();
          useNotificationStore.getState().dismissFromHistory(n.id);
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
};

const NOTIF_PANEL_MAX_H = 480;

type NotifPanelPos =
  | { placement: 'below'; top: number; right: number }
  | { placement: 'above'; bottom: number; left: number };


const RightPanelToggle: React.FC = () => {
  useRightPanelStyles();
  const collapsed = useRightPanelStore((s) => s.collapsed);
  const keys = useRightPanelShortcutKeys();
  const label = collapsed ? 'Show right panel' : 'Hide right panel';
  return (
    <button
      type="button"
      className="topbar-rp-btn no-drag"
      onClick={() => useRightPanelStore.getState().toggleCollapsed()}
      title={`${label} (${keys})`}
      aria-label={label}
      aria-pressed={!collapsed}
    >
      <span><PanelRight size={13} strokeWidth={2} aria-hidden /></span>
    </button>
  );
};



interface TopBarProps {
  onAbout?: () => void;
  onToggleSidebar?: () => void;
  sidebarCollapsed?: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({ onToggleSidebar, sidebarCollapsed }) => {
  const toggleSidebarKeys = useSettingsStore(
    (s) => s.settings.shortcuts.find((b) => b.id === 'toggleSidebar')?.keys ?? null,
  );
  const currentProject = useProjectStore((s) => s.currentProject);

  const { history } = useNotificationStore();
  const unreadCount = history.filter(notice => !notice.read).length;
  const markAllRead = () => history.forEach(notice => useNotificationStore.getState().markRead(notice.id));
  const clearVisibleHistory = () => history.forEach(notice => useNotificationStore.getState().dismissFromHistory(notice.id));
  const notifMuted = useNotificationStore((s) => s.muted);
  const [showNotifPanel, setShowNotifPanel] = useState(false);
  useSuppressNativeOverlay(showNotifPanel);
  const [notifPanelPos, setNotifPanelPos] = useState<NotifPanelPos | null>(null);
  const notifBtnRef = useRef<HTMLButtonElement>(null);
  const notifPanelRef = useRef<HTMLDivElement>(null);

  const placeNotifPanel = useCallback(() => {
    const btn = notifBtnRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const above = r.top;
    if (below < NOTIF_PANEL_MAX_H + 20 && above > below) {
      setNotifPanelPos({
        placement: 'above',
        bottom: window.innerHeight - r.top + 6,
        left: Math.max(8, r.left),
      });
      return;
    }
    setNotifPanelPos({
      placement: 'below',
      top: r.bottom + 6,
      right: Math.max(8, window.innerWidth - r.right),
    });
  }, []);

  const openNotifPanel = useCallback(() => {
    if (!showNotifPanel) {
      placeNotifPanel();
      markReadOn({ what: 'notifications' });
    }
    setShowNotifPanel(!showNotifPanel);
  }, [placeNotifPanel, showNotifPanel]);

  useEffect(() => {
    if (!showNotifPanel) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        notifPanelRef.current && !notifPanelRef.current.contains(target) &&
        notifBtnRef.current && !notifBtnRef.current.contains(target)
      ) {
        setShowNotifPanel(false);
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowNotifPanel(false); };
    const onResize = () => placeNotifPanel();
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [showNotifPanel, placeNotifPanel]);

  const [isMaximized, setIsMaximized] = useState(false);
  useEffect(() => {
    if (!window.spalestudio) return;
    void window.spalestudio.windowIsMaximized().then(setIsMaximized);
    const off = window.spalestudio.onWindowMaximizedChange(setIsMaximized);
    return off;
  }, []);

  return (
    <div className="topbar">
      <div className="topbar-brand">
        <SpaleAppIcon size={18} className="topbar-brand-mark" />
        <span className="topbar-brand-name">SpaleStudio</span>
      </div>

      {onToggleSidebar && (
        <button
          className={`topbar-menu-btn no-drag${sidebarCollapsed === false ? ' is-open' : ''}`}
          onClick={onToggleSidebar}
          aria-label="Toggle workspace sidebar"
          aria-pressed={sidebarCollapsed === undefined ? undefined : !sidebarCollapsed}
          title={`${sidebarCollapsed ? 'Expand' : 'Collapse'} the workspace list${toggleSidebarKeys ? ` (${toggleSidebarKeys})` : ''}`}
        >
          <PanelLeft size={18} />
        </button>
      )}
      <div className="topbar-project no-drag">
        <ProjectSwitcher />
      </div>

      <SurfaceSwitch />
      <div className="topbar-gap" aria-hidden="true" />

      <div className="topbar-actions">

        <SpaceChatButton />
        <SpaceEditButton />

        <button
          ref={notifBtnRef}
          type="button"
          aria-label="Notifications"
          className={`topbar-notif-btn ${showNotifPanel ? 'active' : ''} ${unreadCount > 0 ? 'has-unread' : ''}`}
          onClick={openNotifPanel}
          title="Notifications"
        >
          {notifMuted ? <BellOff size={17} /> : <Bell size={17} />}
          {unreadCount > 0 && <span className="topbar-notif-badge">{unreadCount > 9 ? '9+' : unreadCount}</span>}
        </button>


        {showNotifPanel && notifPanelPos && ReactDOM.createPortal(
          <div
            ref={notifPanelRef}
            className={`notif-panel notif-panel--${notifPanelPos.placement}`}
            style={notifPanelPos.placement === 'above'
              ? { position: 'fixed', bottom: notifPanelPos.bottom, left: notifPanelPos.left }
              : { position: 'fixed', top: notifPanelPos.top, right: notifPanelPos.right }}
            role="dialog"
            aria-label="Notifications"
          >
            <div className="notif-panel-header">
              <div className="notif-panel-header-left">
                <Bell size={14} className="notif-panel-header-icon" />
                <span className="notif-panel-header-title">Notifications</span>
                {unreadCount > 0 && (
                  <span className="notif-panel-count">{unreadCount} unread</span>
                )}
              </div>
              <div className="notif-panel-header-actions">
                <button
                  type="button"
                  className={`notif-panel-header-btn notif-mute${notifMuted ? ' is-on' : ''}`}
                  onClick={() => useNotificationStore.getState().setMuted(!notifMuted)}
                  aria-pressed={notifMuted}
                  title={notifMuted ? 'Muted: no Windows notifications, no sound. Everything still lands here.' : 'Mute: keep notifications here, without Windows notifications or sound.'}
                  aria-label={notifMuted ? 'Unmute notifications' : 'Mute notifications'}
                >
                  <BellOff size={13} />
                </button>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    className="notif-panel-header-btn"
                    onClick={() => markAllRead()}
                    title="Mark all read"
                    aria-label="Mark all read"
                  >
                    <Check size={13} />
                  </button>
                )}
                {history.length > 0 && (
                  <button
                    type="button"
                    className="notif-panel-header-btn danger"
                    onClick={clearVisibleHistory}
                    title="Clear all"
                    aria-label="Clear all"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="notif-panel-header-btn"
                  onClick={() => setShowNotifPanel(false)}
                  title="Close"
                  aria-label="Close"
                >
                  <X size={13} />
                </button>
              </div>
            </div>

            <div className="notif-panel-body" role="list">
              {history.length === 0 ? (
                <div className="notif-panel-empty">
                  <Bell size={22} strokeWidth={1.5} className="notif-panel-empty-icon" />
                  <div className="notif-panel-empty-title">No notifications yet</div>
                  <div className="notif-panel-empty-desc">
                    Agents post here when they finish or need something from you.
                  </div>
                </div>
              ) : (
                [...history].reverse().map((n) => (
                  <NotifItem key={n.id} n={n} onClose={() => setShowNotifPanel(false)} />
                ))
              )}
            </div>
          </div>,
          document.body
        )}


        <RightPanelToggle />

        <div className={`topbar-window-controls${isMaximized ? ' maximized' : ''}`}>
          <button
            className="topbar-wc-btn"
            onClick={() => window.spalestudio?.windowMinimize()}
            title="Minimize"
            aria-label="Minimize"
          >
            <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false">
              <path d="M0 5 H10" />
            </svg>
          </button>
          <button
            className="topbar-wc-btn"
            onClick={() => window.spalestudio?.windowToggleMaximize()}
            title={isMaximized ? 'Restore' : 'Maximize'}
            aria-label={isMaximized ? 'Restore' : 'Maximize'}
          >
            {isMaximized ? (
              <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false">
                <path d="M2.5 2.5 V0.5 H9.5 V7.5 H7.5" />
                <rect x="0.5" y="2.5" width="7" height="7" />
              </svg>
            ) : (
              <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false">
                <rect x="0.5" y="0.5" width="9" height="9" />
              </svg>
            )}
          </button>
          <button
            className="topbar-wc-btn close"
            onClick={() => window.spalestudio?.windowClose()}
            title="Close"
            aria-label="Close"
          >
            <svg viewBox="0 0 10 10" aria-hidden="true" focusable="false">
              <path d="M0.5 0.5 L9.5 9.5 M9.5 0.5 L0.5 9.5" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
};
