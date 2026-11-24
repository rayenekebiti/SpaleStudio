import React, { useEffect, useRef } from 'react';
import { Compass, CodeXml, GitBranch, SquareTerminal, Wrench, Glasses, Smartphone, Monitor, PanelRightClose } from 'lucide-react';
import { RIGHT_PANEL_VIEW_LABELS, type RightPanelView } from './right-panel-store';

const VIEW_ICONS = { browser: Compass, editor: CodeXml, git: GitBranch, terminal: SquareTerminal, skills: Wrench, review: Glasses, emulator: Smartphone, computers: Monitor };
export const RightPanelViewIcon: React.FC<{ view: RightPanelView; size?: number }> = ({ view, size = 14 }) => {
  const Icon = VIEW_ICONS[view];
  return <Icon size={size} strokeWidth={1.85} aria-hidden />;
};


interface TabDef {
  view: RightPanelView;
  label: string;
  icon: React.ReactNode;
  needsWorkspace: boolean;
  tooltip: string;
  hideWhenUnavailable?: boolean;
}

const TABS: TabDef[] = [
  { view: 'browser', label: RIGHT_PANEL_VIEW_LABELS.browser, icon: <RightPanelViewIcon view="browser" />, needsWorkspace: false, tooltip: 'Browser' },
  { view: 'editor', label: RIGHT_PANEL_VIEW_LABELS.editor, icon: <RightPanelViewIcon view="editor" />, needsWorkspace: true, tooltip: 'Editor' },
  { view: 'git', label: RIGHT_PANEL_VIEW_LABELS.git, icon: <RightPanelViewIcon view="git" />, needsWorkspace: true, tooltip: 'Git' },
  { view: 'terminal', label: RIGHT_PANEL_VIEW_LABELS.terminal, icon: <RightPanelViewIcon view="terminal" />, needsWorkspace: false, tooltip: 'Terminal: a shell in this folder' },
  { view: 'skills', label: RIGHT_PANEL_VIEW_LABELS.skills, icon: <RightPanelViewIcon view="skills" />, needsWorkspace: false, tooltip: 'Skills — drag onto a terminal to paste' },
  { view: 'review', label: RIGHT_PANEL_VIEW_LABELS.review, icon: <RightPanelViewIcon view="review" />, needsWorkspace: false, tooltip: 'Review — the pair’s thread', hideWhenUnavailable: true },
  { view: 'emulator', label: RIGHT_PANEL_VIEW_LABELS.emulator, icon: <RightPanelViewIcon view="emulator" />, needsWorkspace: false, tooltip: 'Emulator' },
  { view: 'computers', label: RIGHT_PANEL_VIEW_LABELS.computers, icon: <RightPanelViewIcon view="computers" />, needsWorkspace: false, tooltip: 'Computers — the files on your other computers', hideWhenUnavailable: true },
];

interface RightPanelTabsProps {
  view: RightPanelView;
  available: Record<RightPanelView, boolean>;
  onSelect: (view: RightPanelView) => void;
  onHide: () => void;
  hideTitle: string;
}

export const RightPanelTabs: React.FC<RightPanelTabsProps> = ({ view, available, onSelect, onHide, hideTitle }) => {
  const tabsRef = useRef<HTMLDivElement>(null);
  const wheelBurst = useRef({ lastAt: -Infinity, delta: 0, handled: false });
  useEffect(() => {
    const tabs = tabsRef.current;
    if (!tabs) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || tabs.closest('[hidden], [inert], [aria-hidden="true"]') || !tabs.getClientRects().length) return;
      const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      if (!Number.isFinite(delta) || delta === 0) return;
      const choices = TABS.filter(tab => available[tab.view]);
      if (choices.length < 2) return;
      const now = performance.now();
      const burst = wheelBurst.current;
      if (now - burst.lastAt > 180) { burst.delta = 0; burst.handled = false; }
      burst.lastAt = now;
      if (burst.handled) { event.preventDefault(); return; }
      burst.delta += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? tabs.clientHeight : 1);
      const index = choices.findIndex(tab => tab.view === view);
      const next = choices[index + Math.sign(burst.delta)];
      if (index < 0 || !next) return;
      event.preventDefault();
      if (Math.abs(burst.delta) < 24) return;
      burst.handled = true;
      onSelect(next.view);
    };
    tabs.addEventListener('wheel', onWheel, { passive: false });
    return () => tabs.removeEventListener('wheel', onWheel);
  }, [available, onSelect, view]);

  return (
  <div className="rp-strip">
    <div ref={tabsRef} className="rp-tabs" role="tablist" aria-label="Right panel view">
      {TABS.filter((t) => !t.hideWhenUnavailable || available[t.view]).map((t) => {
        const enabled = available[t.view];
        const active = view === t.view;
        const title = enabled ? t.tooltip : `Open a workspace to use ${t.label}`;
        return (
          <div className="rp-tab-wrap" key={t.view}>
            <button
              type="button"
              className="rp-tab"
              role="tab"
              aria-selected={active}
              aria-label={t.label}
              aria-disabled={!enabled || undefined}
              data-variant={t.view}
              data-active={active}
              data-no-workspace={!enabled ? 'true' : undefined}
              title={title}
              onClick={() => onSelect(t.view)}
            >
              {t.icon}
              <span className="rp-tab-label">{t.label}</span>
            </button>
          </div>
        );
      })}
    </div>
    <span className="rp-strip-spacer" />
    <button type="button" className="rp-icon-btn" onClick={onHide} title={hideTitle} aria-label="Hide right panel">
      <PanelRightClose size={14} strokeWidth={1.85} aria-hidden />
    </button>
  </div>
  );
};
