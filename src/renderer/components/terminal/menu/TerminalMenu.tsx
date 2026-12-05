import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight, FileText, GitBranch, PanelRight, Copy, ClipboardList, FolderOpen,
  TerminalSquare, ShieldAlert, Check, Circle,
} from 'lucide-react';
import type { DetectedShell, TerminalSession } from '../../../../shared/types';
import { agentDisplayName } from '../../../../shared/agent-clis';
import { useMenuPrefs, COPY_LINE_CHOICES, copyLinesBadge } from './copy-store';
import { HANDOFF_AGENTS, agentLabel } from './handoff-engine';
import { OpenMark, openMarkKind } from '../../layout/open-marks';

export interface TerminalMenuProps {
  session: TerminalSession;
  anchor: DOMRect;
  cwd: string;
  handoffBusy: boolean;
  shells: DetectedShell[] | null;
  worktreeDisabledReason: string | null;
  onClose: () => void;
  onHandoff: (agentId: string) => void;
  onWorktree: () => void;
  onOpenGitPanel: () => void;
  onCopyPath: () => void;
  onCopyOutput: (lines: number) => void;
  onOpenDirectory: () => void;
  onReopenWith: (shell: DetectedShell) => void;
  onRunElevated: (shell: DetectedShell) => void;
}

type Sub = 'handoff' | 'copy' | 'shells' | 'elevated' | null;

const SUB_GAP = 4;

export const TerminalMenu: React.FC<TerminalMenuProps> = ({
  session, anchor, cwd, handoffBusy, shells, worktreeDisabledReason,
  onClose, onHandoff, onWorktree, onOpenGitPanel, onCopyPath, onCopyOutput,
  onOpenDirectory, onReopenWith, onRunElevated,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [pos, setPos] = useState({ left: anchor.right, top: anchor.bottom + SUB_GAP });
  const [sub, setSub] = useState<Sub>(null);
  const [subRect, setSubRect] = useState<DOMRect | null>(null);
  const { preferredAgent, copyLines } = useMenuPrefs();
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let left = anchor.right - r.width;
    let top = anchor.bottom + SUB_GAP;
    if (left < 8) left = 8;
    if (top + r.height > window.innerHeight - 8) top = Math.max(8, anchor.top - r.height - SUB_GAP);
    setPos({ left, top });
    requestAnimationFrame(() => setVisible(true));
  }, [anchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (sub) setSub(null); else onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose, sub]);

  const openSub = useCallback((which: Sub, el: HTMLElement) => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setSubRect(el.getBoundingClientRect());
    setSub(which);
  }, []);
  const scheduleClose = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setSub(null), 180);
  }, []);
  const keepOpen = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  const isAgent = session.type === 'agent';
  const elevatable = (shells ?? []).filter((s) => s.kind === 'powershell' || s.kind === 'pwsh' || s.kind === 'cmd');

  const row = (
    key: Sub | string,
    icon: React.ReactNode,
    label: string,
    opts: {
      onClick?: () => void;
      sub?: Sub;
      badge?: string;
      disabled?: boolean;
      title?: string;
    } = {},
  ) => (
    <button
      key={String(key)}
      type="button"
      role="menuitem"
      className={`tmenu-item${sub && sub === opts.sub ? ' open' : ''}`}
      aria-disabled={opts.disabled ? 'true' : undefined}
      aria-haspopup={opts.sub ? 'menu' : undefined}
      aria-expanded={opts.sub ? sub === opts.sub : undefined}
      title={opts.title}
      onMouseEnter={(e) => {
        if (opts.sub) openSub(opts.sub, e.currentTarget);
        else scheduleClose();
      }}
      onClick={(e) => {
        if (opts.disabled) return;
        if (opts.sub) { openSub(opts.sub, e.currentTarget); return; }
        opts.onClick?.();
        onClose();
      }}
      onKeyDown={(e) => {
        if (opts.sub && (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          openSub(opts.sub, e.currentTarget);
        }
      }}
    >
      <span className="tmenu-item-icon">{icon}</span>
      <span className="tmenu-item-label">{label}</span>
      {opts.badge && <span className="tmenu-item-badge">{opts.badge}</span>}
      {opts.sub && <span className="tmenu-item-chev"><ChevronRight size={13} /></span>}
    </button>
  );

  const subStyle = (): React.CSSProperties => {
    if (!subRect) return { left: 0, top: 0 };
    const width = 200;
    let left = subRect.right + SUB_GAP;
    if (left + width > window.innerWidth - 8) left = subRect.left - width - SUB_GAP;
    return { left, top: subRect.top - 4 };
  };

  return createPortal(
    <>
      <div className="tmenu-overlay" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div
        ref={menuRef}
        className={`tmenu${visible ? ' visible' : ''}`}
        style={{ left: pos.left, top: pos.top }}
        role="menu"
        aria-label="Terminal actions"
        onMouseDown={(e) => e.stopPropagation()}
        onMouseLeave={scheduleClose}
      >
        <div className="tmenu-head">
          <span className="tmenu-head-title">Terminal</span>
          <span className={`tmenu-head-cwd${cwd ? '' : ' empty'}`} title={cwd || undefined}>
            {cwd || 'Current directory'}
          </span>
        </div>
        {isAgent && (
          <div className="tmenu-agent">
            <div className="tmenu-agent-row">
              {session.cliId
                ? <span className="tmenu-agent-badge is-logo" aria-hidden="true"><OpenMark kind={openMarkKind(session.cliId)} size={16} /></span>
                : <span className="tmenu-agent-badge" aria-hidden="true">{agentDisplayName(session.cliId).slice(0, 1)}</span>}
              <span className="tmenu-agent-name">{agentDisplayName(session.cliId)}</span>
            </div>
            <span className="tmenu-agent-waiting">No activity from this agent yet…</span>
          </div>
        )}
        <div className="tmenu-sep" />

        {row('handoff', <FileText size={13} />, 'Generate handoff', { sub: 'handoff', disabled: handoffBusy, title: handoffBusy ? 'A handoff is already running' : undefined })}
        {row('worktree', <GitBranch size={13} />, 'Create Git worktree…', {
          onClick: onWorktree,
          disabled: !!worktreeDisabledReason,
          title: worktreeDisabledReason ?? (cwd ? `From ${cwd}` : undefined),
        })}
        {row('git', <PanelRight size={13} />, 'Open Git panel', { onClick: onOpenGitPanel })}
        {row('path', <Copy size={13} />, 'Copy current path', { onClick: onCopyPath, disabled: !cwd })}
        {row('copy', <ClipboardList size={13} />, 'Copy output', { sub: 'copy', badge: copyLinesBadge(copyLines) })}
        {row('open', <FolderOpen size={13} />, 'Open current directory', { onClick: onOpenDirectory, disabled: !cwd })}
        <div className="tmenu-sep" />
        {row('shells', <TerminalSquare size={13} />, 'Reopen with shell', { sub: 'shells' })}
        {row('elevated', <ShieldAlert size={13} />, 'Run as administrator', { sub: 'elevated' })}
      </div>

      {sub && subRect && (
        <div
          className="tmenu-sub"
          style={subStyle()}
          role="menu"
          onMouseEnter={keepOpen}
          onMouseLeave={scheduleClose}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {sub === 'handoff' && HANDOFF_AGENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              className="tmenu-item"
              aria-disabled={handoffBusy ? 'true' : undefined}
              onClick={() => { if (handoffBusy) return; onHandoff(a.id); onClose(); }}
            >
              <span className="tmenu-agent-badge" aria-hidden="true">{agentLabel(a.id).slice(0, 1)}</span>
              <span className="tmenu-item-label">{agentLabel(a.id)}</span>
              {preferredAgent === a.id && <span className="tmenu-preferred">Preferred</span>}
            </button>
          ))}

          {sub === 'copy' && COPY_LINE_CHOICES.map((c) => (
            <button
              key={c.lines}
              type="button"
              role="menuitemradio"
              aria-checked={copyLines === c.lines}
              className="tmenu-item"
              onClick={() => { onCopyOutput(c.lines); onClose(); }}
            >
              <span className="tmenu-radio">{copyLines === c.lines ? <Check size={13} /> : <Circle size={6} strokeWidth={3} opacity={0.35} />}</span>
              <span className="tmenu-item-label">{c.label}</span>
            </button>
          ))}

          {sub === 'shells' && (
            shells === null
              ? <div className="tmenu-sub-empty">Looking for shells…</div>
              : shells.length === 0
                ? <div className="tmenu-sub-empty">No shells found</div>
                : shells.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="menuitem"
                    className="tmenu-item"
                    title={s.path}
                    onClick={() => { onReopenWith(s); onClose(); }}
                  >
                    <span className="tmenu-item-icon"><TerminalSquare size={13} /></span>
                    <span className="tmenu-item-label">{s.name}</span>
                    {s.isDefault && <span className="tmenu-shell-default">Default</span>}
                  </button>
                ))
          )}

          {sub === 'elevated' && (
            shells === null
              ? <div className="tmenu-sub-empty">Looking for shells…</div>
              : elevatable.length === 0
                ? <div className="tmenu-sub-empty">No PowerShell or Command Prompt found</div>
                : elevatable.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="menuitem"
                    className="tmenu-item"
                    title={`Opens an elevated ${s.name} in ${cwd || 'the default folder'} — a separate window`}
                    onClick={() => { onRunElevated(s); onClose(); }}
                  >
                    <span className="tmenu-item-icon"><ShieldAlert size={13} /></span>
                    <span className="tmenu-item-label">{s.name}</span>
                  </button>
                ))
          )}
        </div>
      )}
    </>,
    document.body,
  );
};
