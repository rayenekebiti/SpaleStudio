import { PermissionActions } from '../notifications/PermissionActions';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { notificationNeedsAction, toastDurationMs, useNotificationStore, type SpaleNotification } from '../../stores/notification-store';
import { useSettingsStore } from '../../stores/settings-store';
import { activateNotification } from '../../lib/notify/activate';
import { kindClass, kindOf, kindWord, toneColor } from '../../lib/notify/present';
import { HOVER_READ_DWELL_MS, readsOnTrigger } from '../../lib/notify/read';
import { DismissMark, SourceMark } from './NotifyMarks';



const NotificationItem: React.FC<{
  notification: SpaleNotification;
  onDismiss: (id: string) => void;
  onClick: (notification: SpaleNotification) => void;
  onRead: (id: string) => void;
  isExiting: boolean;
  isPaused: boolean;
}> = ({ notification: n, onDismiss, onClick, onRead, isExiting, isPaused }) => {
  const [isVisible, setIsVisible] = useState(false);
  const card = useRef<HTMLDivElement>(null);

  const waiting = notificationNeedsAction(n);
  const ttl = toastDurationMs(n);

  useEffect(() => {
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setIsVisible(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, []);

  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearHover = (): void => {
    if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
  };
  const onHoverIn = (): void => {
    useNotificationStore.getState().pauseToast(n.id, 'pointer');
    if (!readsOnTrigger('hovered', n.read === true)) return;
    clearHover();
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null;
      onRead(n.id);
    }, HOVER_READ_DWELL_MS);
  };
  const onHoverOut = (): void => {
    clearHover();
    useNotificationStore.getState().resumeToast(n.id, 'pointer');
  };
  useEffect(() => clearHover, []);

  const word = kindWord(n.type);
  const rolled = (n.count ?? 1) > 1;
  const actionLabel = !waiting && n.target && (n.actionLabel || (kindOf(n.type) === 'completed' ? 'View result' : undefined));

  return (
    <div
      ref={card}
      data-notification-id={n.id}
      className={[
        'zenith-notification',
        kindClass(n.type),
        isVisible ? 'visible' : '',
        isExiting ? 'exiting' : '',
        waiting ? 'waiting' : '',
      ].filter(Boolean).join(' ')}
      style={{
        ['--notif-ttl' as string]: `${ttl}ms`,
        ['--notif-actor' as string]: toneColor(n.tone),
      }}
      onClick={() => onClick(n)}
      onMouseEnter={onHoverIn}
      onMouseLeave={onHoverOut}
      onFocusCapture={() => useNotificationStore.getState().pauseToast(n.id, 'focus')}
      onBlurCapture={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) useNotificationStore.getState().resumeToast(n.id, 'focus');
      }}
      tabIndex={0}
      onKeyDown={e => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick(n); }
      }}
      role={waiting ? 'alertdialog' : 'alert'}
      aria-label={n.title}
    >
      <span className="zenith-notification-edge" aria-hidden="true" />

      <div className="zenith-notification-icon">
        {n.notifySource
          ? <SourceMark source={n.notifySource} size={15} />
          : <span className="zenith-notification-dot" aria-hidden="true" />}
      </div>

      <div className="zenith-notification-content">
        <div className="zenith-notification-title">
          {n.actor && n.predicate ? (
            <>
              <span className="zenith-notification-actor">{n.actor}</span>
              {' '}
              <span className="zenith-notification-said">{n.predicate}</span>
            </>
          ) : n.title}
        </div>

        {n.body && (
          <div className="zenith-notification-body">{n.body}</div>
        )}

        {actionLabel && <div className="nc-item-actions"><button type="button" className="nc-action" onClick={e => {
          e.stopPropagation(); onClick(n);
        }}>{actionLabel}</button></div>}


        {waiting && n.prompt && n.sessionId && <PermissionActions notification={n} />}

        {(n.type === 'storage-error' || n.type === 'resource-pressure') && <button type="button" className="nc-action" onClick={e => {
          e.stopPropagation(); useSettingsStore.getState().openSettings('performance'); onRead(n.id);
        }}>Performance settings</button>}

        {(n.source || word) && (
          <div className="zenith-notification-meta">
            {n.source && <span className="zenith-notification-origin">{n.source}</span>}
            {n.source && word && <span className="zenith-notification-sep" aria-hidden="true">·</span>}
            {word && <span className="zenith-notification-word">{word}</span>}
            {rolled && <span className="zenith-notification-count">{n.count}</span>}
          </div>
        )}
      </div>

      <button
        type="button"
        className="zenith-notification-close"
        aria-label="Dismiss"
        onClick={(e) => {
          e.stopPropagation();
          onDismiss(n.id);
        }}
      >
        <DismissMark size={13} />
      </button>

      {ttl > 0 && <div className="zenith-notification-progress" style={{ animationPlayState: isPaused ? 'paused' : 'running' }} aria-hidden="true" />}
    </div>
  );
};

export const NotificationContainer: React.FC = () => {
  const { notifications, toastQueue, closeToast, markRead, pausedToastIds, exitingToastIds } = useNotificationStore();
  const { settings } = useSettingsStore();
  const position = settings.notifications?.position || 'top-right';
  const stack = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const placement = useRef('');
  const [safeTop, setSafeTop] = useState(96);

  useLayoutEffect(() => {
    if (notifications.length === 0) return;
    let headers: Element[] = [];
    const measure = () => {
      const bottoms = headers.map(el => el.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0 && r.bottom > 0).map(r => r.bottom + 12);
      setSafeTop(Math.max(96, ...bottoms));
    };
    const observer = new ResizeObserver(measure);
    const watchHeaders = () => {
      observer.disconnect();
      headers = [...document.querySelectorAll('.ssv-header')];
      headers.forEach(el => observer.observe(el));
      measure();
    };
    watchHeaders();
    const headerChanges = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches('.ssv-header') || node.querySelector('.ssv-header')),
      ))) watchHeaders();
    });
    headerChanges.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); headerChanges.disconnect(); window.removeEventListener('resize', measure); };
  }, [notifications.length]);

  useLayoutEffect(() => {
    const next = new Map<string, number>();
    const location = `${position}:${safeTop}`;
    const samePlacement = placement.current === location;
    placement.current = location;
    stack.current?.querySelectorAll<HTMLElement>('[data-notification-id]').forEach(el => {
      const id = el.dataset.notificationId!;
      const top = el.getBoundingClientRect().top;
      const previous = positions.current.get(id);
      next.set(id, top);
      if (samePlacement && previous !== undefined && Math.abs(previous - top) > 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.animate([{ translate: `0 ${previous - top}px` }, { translate: '0 0' }], { duration: 180, easing: 'ease-out' });
      }
    });
    positions.current = next;
  }, [notifications, position, safeTop]);

  const handleClick = activateNotification;

  if (notifications.length === 0) return null;

  return (
    <div ref={stack} className={`zenith-notification-container ${position}`} style={{ ['--toast-safe-top' as string]: `${safeTop}px`, pointerEvents: 'none' }}>
      {notifications.map((n) => (
        <NotificationItem
          key={n.id}
          notification={n}
          onDismiss={closeToast}
          onClick={handleClick}
          onRead={markRead}
          isPaused={pausedToastIds.includes(n.id)}
          isExiting={exitingToastIds.includes(n.id)}
        />
      ))}
      {toastQueue.length > 0 && <div className="zenith-notification-queued" role="status">{toastQueue.length} more notification{toastQueue.length === 1 ? '' : 's'} queued</div>}
    </div>
  );
};
