import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useDestinationStore, DESTINATION_KINDS, type DestinationKind } from '../../stores/destination-store';
import { useDockStore } from '../../stores/dock-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { TOOL_TAB, TOOL_KINDS, useOpenWorkspacesStore, workAreaEmpty } from '../../stores/open-workspaces-store';
import { motionIsReduced } from '../../lib/workspace-close-motion';
import { closeSpaleChat } from '../../lib/open-spale-chat';

const DashboardPane = React.lazy(() => import('../dashboard/DashboardPane').then(m => ({ default: m.DashboardPane })));
const BudsPage = React.lazy(() => import('../bots/BudsPage').then(m => ({ default: m.BudsPage })));
const PluginsPane = React.lazy(() => import('../plugins/PluginsPane').then(m => ({ default: m.PluginsPane })));
const AddonsPage = React.lazy(() => import('../addons/AddonsPage'));
const SpaleChatPanel = React.lazy(() => import('../panels/SpaleChatPanel').then(m => ({ default: m.SpaleChatPanel })));
import '../chat/chat-destination.css';

const TITLE: Record<DestinationKind, string> = {
  dashboard: 'Dashboard', routines: 'Spale Buds', plugins: 'Plugins', skills: 'Addons', chat: 'Chat',
};

const EXIT_MS = 120;
const ENTER_MS = 180;
const SWITCH_MS = 160;

function sweepDock(): void {
  const dock = useDockStore.getState();
  for (const kind of DESTINATION_KINDS) {
    const id = TOOL_TAB[kind];
    try {
      if (dock.model.getNodeById(id)) dock.removeTab(id);
    } catch { }
  }
  useOpenWorkspacesStore.getState().syncSwarmPresentation();
  const { entries } = useOpenWorkspacesStore.getState();
  const here = useEnhancedWorkspaceStore.getState().currentWorkspaceId;
  for (const kind of TOOL_KINDS) {
    if (kind === 'swarm') continue;
    const owner = entries.find((e) => e.contents.includes(kind));
    if (!owner || !owner.workspaceId || owner.workspaceId === here) continue;
    const id = TOOL_TAB[kind];
    try {
      if (dock.model.getNodeById(id)) dock.removeTab(id);
    } catch { }
  }
}

function paneFor(kind: DestinationKind): React.ReactNode {
  const pane = (() => {
    switch (kind) {
      case 'dashboard': return <DashboardPane />;
      case 'routines': return <BudsPage />;
      case 'plugins': return <PluginsPane />;
      case 'skills': return <AddonsPage />;
      case 'chat': return <SpaleChatPanel />;
    }
  })();
  return <React.Suspense fallback={null}>{pane}</React.Suspense>;
}

export const DestinationOverlay: React.FC = () => {
  const open = useDestinationStore((s) => s.open);
  const close = useDestinationStore((s) => s.close);
  const land = useDestinationStore((s) => s.land);
  const currentWorkspaceId = useEnhancedWorkspaceStore((s) => s.currentWorkspaceId);
  const activeRowKey = useOpenWorkspacesStore((s) => s.activeKey);
  const openRows = useOpenWorkspacesStore((s) => s.entries);
  const dockVersion = useDockStore((s) => s._version);
  const dockModel = useDockStore((s) => s.model);
  const resting = useMemo(() => openRows.length === 0 && workAreaEmpty(), [openRows, dockModel, dockVersion]);
  const dismiss = React.useCallback(() => {
    if (open !== 'chat') { (resting ? land : close)(); return; }
    void closeSpaleChat().then(ok => {
      if (ok && useDestinationStore.getState().open === 'chat') (resting ? land : close)();
    });
  }, [open, resting, land, close]);
  const [host, setHost] = useState<Element | null>(null);

  const [view, setView] = useState<{ requested: DestinationKind | null; shown: DestinationKind | null; ghost: DestinationKind | null }>({ requested: open, shown: open, ghost: null });
  if (view.requested !== open) {
    setView({ requested: open, shown: open ?? view.shown,
      ghost: open && view.shown !== open ? view.shown : !open ? view.ghost : null });
  }
  const { shown, ghost } = view;
  const mounted = !!shown;
  const leaving = !open;
  const cardRef = useRef<HTMLDivElement>(null);
  const cardAnimation = useRef<Animation | null>(null);
  const previousCard = useRef<HTMLDivElement | null>(null);
  const paneAnimations = useRef(new Map<Element, Animation>());

  useEffect(() => {
    sweepDock();
  }, [currentWorkspaceId, dockVersion, activeRowKey, openRows]);

  const isOpen = !!open;
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    el.inert = !isOpen;
    const first = previousCard.current !== el;
    previousCard.current = el;
    const style = getComputedStyle(el);
    const opacity = !first && cardAnimation.current ? style.opacity : first ? '0' : '1';
    const transform = !first && cardAnimation.current ? style.transform : first ? 'translateY(4px)' : 'none';
    cardAnimation.current?.cancel();
    cardAnimation.current = null;
    const finishExit = () => setView(current => current.requested === null
      ? { requested: null, shown: null, ghost: null } : current);
    if (motionIsReduced() || typeof el.animate !== 'function') {
      if (!isOpen) finishExit();
      return;
    }
    const animation = el.animate([
      { opacity, transform },
      { opacity: isOpen ? 1 : 0, transform: isOpen ? 'none' : 'translateY(-2px)' },
    ], { duration: isOpen ? ENTER_MS : EXIT_MS, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' });
    cardAnimation.current = animation;
    let current = true;
    void animation.finished.then(() => {
      if (!current) return;
      if (!isOpen) finishExit();
      else { animation.cancel(); cardAnimation.current = null; }
    }).catch(() => {});
    return () => { current = false; };
  }, [isOpen, host]);

  useLayoutEffect(() => {
    for (const [el, animation] of paneAnimations.current) {
      if (!el.isConnected) { animation.cancel(); paneAnimations.current.delete(el); }
    }
    const card = cardRef.current;
    if (!card) return;
    for (const pane of card.querySelectorAll<HTMLElement>('.dest-pane')) {
      pane.inert = pane.dataset.destination !== shown;
    }
    if (!ghost || !shown || ghost === shown) return;
    const outgoing = card.querySelector<HTMLElement>(`[data-destination="${ghost}"]`);
    const incoming = card.querySelector<HTMLElement>(`[data-destination="${shown}"]`);
    const finish = () => setView(current => current.shown === shown && current.ghost === ghost
      ? { ...current, ghost: null } : current);
    if (motionIsReduced() || typeof card.animate !== 'function') {
      finish();
      return;
    }
    for (const [el, entering] of [[outgoing, false], [incoming, true]] as const) {
      if (!el) continue;
      const old = paneAnimations.current.get(el);
      const style = getComputedStyle(el);
      const opacity = old ? style.opacity : '1';
      const transform = old ? style.transform : 'none';
      old?.cancel();
      const animation = el.animate([{ opacity, transform }, { opacity: entering ? 1 : 0, transform: 'none' }],
        { duration: SWITCH_MS, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' });
      paneAnimations.current.set(el, animation);
      void animation.finished.then(() => {
        if (entering && paneAnimations.current.get(el) === animation) {
          animation.cancel(); paneAnimations.current.delete(el);
        }
      }).catch(() => {});
    }
    const timer = window.setTimeout(finish, SWITCH_MS);
    return () => window.clearTimeout(timer);
  }, [shown, ghost, host]);

  useLayoutEffect(() => () => {
    cardAnimation.current?.cancel();
    for (const animation of paneAnimations.current.values()) animation.cancel();
    paneAnimations.current.clear();
  }, []);

  if (mounted) {
    const el = host && host.isConnected ? host : document.querySelector('.app-main');
    if (el !== host) setHost(el);
  } else if (host) {
    setHost(null);
  }

  useLayoutEffect(() => {
    if (!mounted || (host && host.isConnected)) return;
    const el = document.querySelector('.app-main');
    if (el && el !== host) setHost(el);
  }, [mounted, host]);

  const dismissible = !!open && !(resting && open === 'dashboard');
  useEffect(() => {
    if (!dismissible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); dismiss(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dismissible, dismiss]);

  if (!mounted || !shown) return null;

  const card = (
    <div ref={cardRef} className={`dest-overlay${shown === 'chat' ? ' dest-overlay--chat' : ''}${!host ? ' dest-overlay--floating' : ''}${leaving ? ' is-leaving' : ''}`} role="dialog" aria-modal="false" aria-label={TITLE[shown]}>
      {!(resting && shown === 'dashboard') && (
        <button type="button" className="dest-close" aria-label={`Close ${TITLE[shown]}`} onClick={dismiss}>
          <X size={16} strokeWidth={2} />
        </button>
      )}
      <div className="dest-body">
        {ghost && ghost !== shown && (
          <div className="dest-pane is-out" data-destination={ghost} key={ghost} aria-hidden="true">
            {paneFor(ghost)}
          </div>
        )}
        <div className={`dest-pane${ghost && ghost !== shown ? ' is-in' : ''}`} data-destination={shown} key={shown}>
          {paneFor(shown)}
        </div>
      </div>
    </div>
  );

  return host ? createPortal(card, host) : card;
};
