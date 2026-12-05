import React, { useState, useCallback, useRef } from 'react';
import { Plus, X, Terminal, File, Sparkles } from 'lucide-react';
import { useTerminalStore } from '../../stores/terminal-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useWorkspaceStore } from '../../stores/workspace-store';
import { useAgentsStore } from '../../stores/agents-store';
import { ContextMenu, ContextMenuItem } from '../common/ContextMenu';
import { getFileIcon } from '../files/file-icons';
import { AgentMark, DEFAULT_AGENT_MARK } from '../agents/AgentAvatar';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import type { TerminalSession } from '../../../shared/types';

interface TerminalTabsProps {
  onNewTerminal: () => void;
  onNewAgent?: () => void;
  onEditAgent?: (agentId: number) => void;
}

export const TerminalTabs: React.FC<TerminalTabsProps> = ({ onNewTerminal, onNewAgent, onEditAgent }) => {
  const { sessions, activeId, setActive, removeSession, renameSession, reorderSession } = useTerminalStore();
  const { openFiles, activeFilePath, setActiveFile, closeFile } = useFileExplorerStore();
  const { setFocusedPanel } = useWorkspaceStore();
  const { duplicateAgent, deleteAgent } = useAgentsStore();

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; session: TerminalSession } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const dragRef = useRef<{ from: number; to: number; startX: number; widths: number[]; els: HTMLElement[]; pointerId: number } | null>(null);
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const GAP = 0;

  const tabEls = useCallback((): HTMLElement[] => {
    const strip = stripRef.current;
    if (!strip) return [];
    return Array.from(strip.querySelectorAll<HTMLElement>('.terminal-tab:not(.file-tab)'));
  }, []);

  const layoutShift = useCallback((d: NonNullable<typeof dragRef.current>) => {
    d.els.forEach((el, i) => {
      if (i === d.from) return;
      let shift = 0;
      if (d.from < d.to && i > d.from && i <= d.to) shift = -d.widths[d.from];
      else if (d.from > d.to && i >= d.to && i < d.from) shift = d.widths[d.from];
      el.style.transition = reduceMotion ? 'none' : 'transform 220ms cubic-bezier(.2,.8,.2,1)';
      el.style.transform = shift ? `translateX(${shift}px)` : '';
    });
  }, [reduceMotion]);

  const handlePointerDown = useCallback((e: React.PointerEvent, index: number) => {
    if (e.button !== 0 || renaming !== null) return;
    if ((e.target as HTMLElement).closest('.terminal-tab-close, input')) return;
    const els = tabEls();
    if (!els[index]) return;
    const widths = els.map((el) => el.getBoundingClientRect().width + GAP);
    dragRef.current = { from: index, to: index, startX: e.clientX, widths, els, pointerId: e.pointerId };
    els[index].setPointerCapture(e.pointerId);
  }, [renaming, tabEls]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    if (dragIndex === null) {
      if (Math.abs(dx) < 4) return;
      setDragIndex(d.from);
    }
    const el = d.els[d.from];
    el.style.transition = 'none';
    el.style.transform = `translateX(${dx}px)`;

    let next = d.from, walked = 0;
    if (dx > 0) {
      for (let i = d.from + 1; i < d.els.length; i++) { walked += d.widths[i]; if (dx > walked - d.widths[i] / 2) next = i; else break; }
    } else {
      for (let j = d.from - 1; j >= 0; j--) { walked += d.widths[j]; if (-dx > walked - d.widths[j] / 2) next = j; else break; }
    }
    if (next !== d.to) { d.to = next; layoutShift(d); }
  }, [dragIndex, layoutShift]);

  const handlePointerUp = useCallback(() => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    const el = d.els[d.from];
    const wasDrag = dragIndex !== null;
    setDragIndex(null);
    if (!wasDrag) { el.style.transform = ''; el.style.transition = ''; return; }

    let rest = 0;
    if (d.to > d.from) for (let i = d.from + 1; i <= d.to; i++) rest += d.widths[i];
    else for (let j = d.from - 1; j >= d.to; j--) rest -= d.widths[j];

    const commit = () => {
      d.els.forEach((x) => { x.style.transition = 'none'; x.style.transform = ''; });
      if (d.to !== d.from) reorderSession(d.from, d.to);
      void stripRef.current?.offsetWidth;
      d.els.forEach((x) => { x.style.transition = ''; });
    };
    if (reduceMotion || rest === 0) { commit(); return; }
    el.style.transition = 'transform 220ms cubic-bezier(.2,.8,.2,1)';
    el.style.transform = `translateX(${rest}px)`;
    el.addEventListener('transitionend', commit, { once: true });
  }, [dragIndex, reorderSession, reduceMotion]);

  const hasAnyTabs = sessions.length > 0 || openFiles.length > 0;
  if (!hasAnyTabs) return null;

  const handleTerminalTabClick = (id: string) => {
    setActive(id);
    setFocusedPanel('terminal');
  };

  const handleFileTabClick = (path: string) => {
    setActiveFile(path);
    setFocusedPanel('editor');
  };

  const handleTabContextMenu = useCallback((e: React.MouseEvent, session: TerminalSession) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY, session });
  }, []);

  const startRename = useCallback((session: TerminalSession) => {
    setRenaming(session.id);
    setRenameValue(session.name);
    setCtxMenu(null);
    setTimeout(() => renameInputRef.current?.focus(), 50);
  }, []);

  const commitRename = useCallback(() => {
    if (renaming && renameValue.trim()) {
      renameSession(renaming, renameValue.trim());
    }
    setRenaming(null);
    setRenameValue('');
  }, [renaming, renameValue, renameSession]);

  const buildContextMenuItems = useCallback((session: TerminalSession): ContextMenuItem[] => {
    const isAgent = session.type === 'agent';
    const items: ContextMenuItem[] = [];

    if (isAgent && session.agentId) {
      items.push({
        label: 'Edit Agent',
        onClick: () => {
          setCtxMenu(null);
          onEditAgent?.(session.agentId!);
        },
      });
      items.push({
        label: 'Rename',
        onClick: () => startRename(session),
      });
      items.push({
        label: 'Duplicate Agent',
        onClick: () => {
          setCtxMenu(null);
          duplicateAgent(session.agentId!);
        },
      });
      items.push({ divider: true });
      items.push({
        label: 'Delete Agent',
        onClick: () => {
          setCtxMenu(null);
          if (confirm(`Delete agent "${session.name}"? This removes the agent permanently.`)) {
            deleteAgent(session.agentId!);
            removeSession(session.id);
          }
        },
      });
    } else {
      items.push({
        label: 'Rename',
        onClick: () => startRename(session),
      });
    }

    items.push({ divider: true });
    items.push({
      label: 'Close',
      onClick: () => {
        setCtxMenu(null);
        removeSession(session.id);
      },
    });

    return items;
  }, [onEditAgent, duplicateAgent, deleteAgent, removeSession, startRename]);

  return (
    <div className="terminal-tabs" ref={stripRef}>
      {sessions.map((session, index) => (
        <button
          key={session.id}
          className={`terminal-tab ${session.id === activeId ? 'active' : ''} ${session.type === 'agent' ? 'agent-tab' : ''} ${dragIndex === index ? 'lifting' : ''}`}
          onClick={() => { if (dragIndex === null) handleTerminalTabClick(session.id); }}
          onContextMenu={(e) => handleTabContextMenu(e, session)}
          onPointerDown={(e) => handlePointerDown(e, index)}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          {session.type === 'agent' ? (
            <span className="terminal-tab-agent-avatar">
              {session.cliId
                ? <OpenMark kind={openMarkKind(session.cliId)} size={13} />
                : <AgentMark mark={session.agentAvatar || DEFAULT_AGENT_MARK} size={13} />}
            </span>
          ) : (
            <Terminal size={13} />
          )}
          {renaming === session.id ? (
            <input
              ref={renameInputRef}
              className="terminal-tab-rename-input"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') { setRenaming(null); setRenameValue(''); }
              }}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span>{session.name}</span>
          )}
          <button
            className="terminal-tab-close"
            onClick={(e) => {
              e.stopPropagation();
              removeSession(session.id);
            }}
            aria-label={`Close ${session.name}`}
          >
            <X size={12} />
          </button>
        </button>
      ))}

      {sessions.length > 0 && openFiles.length > 0 && (
        <div className="terminal-tab-separator" />
      )}

      {openFiles.map((file) => {
        const icon = getFileIcon(file.name, file.extension);
        const isActive = file.path === activeFilePath;
        return (
          <button
            key={`file:${file.path}`}
            className={`terminal-tab file-tab ${isActive ? 'active' : ''}`}
            onClick={() => handleFileTabClick(file.path)}
            title={file.path}
          >
            <span className="file-tab-icon" style={{ color: icon.color }}>
              <File size={12} />
            </span>
            <span>{file.name}</span>
            {file.isDirty && <span className="file-tab-dirty" />}
            <button
              className="terminal-tab-close"
              onClick={(e) => {
                e.stopPropagation();
                closeFile(file.path);
              }}
              aria-label={`Close ${file.name}`}
            >
              <X size={12} />
            </button>
          </button>
        );
      })}

      <button
        className="terminal-tab-add"
        onClick={onNewTerminal}
        title="New Terminal"
        aria-label="New terminal"
      >
        <Plus size={14} />
      </button>
      {onNewAgent && (
        <button
          className="terminal-tab-add agent"
          onClick={onNewAgent}
          title="New Agent"
          aria-label="New agent"
        >
          <Sparkles size={14} />
        </button>
      )}

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildContextMenuItems(ctxMenu.session)}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
};
