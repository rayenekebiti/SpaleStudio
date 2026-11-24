import React, { useCallback, useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import {
  ChevronDown, FolderOpen, Check, Plus, Save,
} from 'lucide-react';
import { useProjectStore } from '../../stores/project-store';


const STYLE_ID = 'psw-dropdown-styles';

const stylesheet = `
  @keyframes psw-pop-up {
    from { opacity: 0; transform: translateY(4px) scale(0.98); }
    to   { opacity: 1; transform: translateY(0) scale(1); }
  }

  .psw-root { position: relative; display: inline-flex; box-sizing: border-box; }
  .psw-root *, .psw-root *::before, .psw-root *::after { box-sizing: border-box; }

  .psw-trigger {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    height: 22px;
    max-width: 200px;
    padding: 0 var(--space-2);
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: 12px;
    font-family: var(--font-sans);
    line-height: 1.2;
    cursor: pointer;
    user-select: none;
    outline: none;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .psw-trigger:hover { background: var(--bg-tertiary); color: var(--text-primary); }
  .psw-trigger.psw-open { background: var(--bg-tertiary); color: var(--text-primary); }

  .psw-trigger-name {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .psw-chevron {
    flex-shrink: 0;
    color: var(--text-tertiary);
    transition: transform 0.15s ease;
  }
  .psw-trigger.psw-open .psw-chevron { transform: rotate(180deg); }

  .psw-menu {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 0;
    z-index: var(--z-dropdown);
    display: flex;
    flex-direction: column;
    min-width: 240px;
    max-width: 320px;
    max-height: min(70vh, 520px);
    padding: 5px;
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    border: 1px solid var(--border-primary);
    box-shadow: var(--shadow-lg);
    animation: psw-pop-up 0.12s ease-out both;
  }

  .psw-group-label {
    padding: var(--space-1) var(--space-2);
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-tertiary);
  }

  .psw-item {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: 6px var(--space-2);
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: 13px;
    font-family: var(--font-sans);
    line-height: 1.2;
    text-align: left;
    cursor: pointer;
    user-select: none;
    outline: none;
    transition: background 0.12s ease, color 0.12s ease;
  }
  .psw-item:hover { background: var(--bg-tertiary); color: var(--text-primary); }
  .psw-item.psw-current { color: var(--text-accent); }

  .psw-item-ico { flex-shrink: 0; display: inline-flex; color: var(--text-tertiary); }
  .psw-item:hover .psw-item-ico { color: var(--text-secondary); }
  .psw-item.psw-current .psw-item-ico { color: var(--text-accent); }

  .psw-item-text { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
  .psw-item-name { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .psw-item-sub {
    min-width: 0;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-tertiary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .psw-item-check { flex-shrink: 0; color: var(--text-accent); }

  .psw-empty {
    padding: 6px var(--space-2);
    font-size: 13px;
    color: var(--text-tertiary);
  }

  .psw-divider { height: 1px; margin: 5px 4px; background: var(--border-primary); flex: 0 0 auto; }

  .psw-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }

  .psw-fixed { flex: 0 0 auto; }
`;


export const ProjectSwitcher: React.FC = () => {
  const currentProject = useProjectStore((s) => s.currentProject);
  const isDirty = useProjectStore((s) => s.isDirty);
  const recentProjects = useProjectStore((s) => s.recentProjects);

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const place = useCallback(() => {
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = menuRef.current?.offsetWidth ?? 260;
    setPos({
      top: Math.round(r.bottom + 6),
      left: Math.round(Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - width - 8))),
    });
  }, []);

  useEffect(() => {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = stylesheet;
      document.head.appendChild(el);
    }
  }, []);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    void useProjectStore.getState().loadRecent();
  }, [open, currentProject?.metadata.id]);

  useEffect(() => {
    if (!open) return;
    place();
    const id = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener('resize', place);
    };
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  const currentPath = useProjectStore((s) => s.currentFilePath);
  const name = currentProject?.metadata.name || 'Untitled project';

  const sortedProjects = [...recentProjects].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return (b.lastOpened || '').localeCompare(a.lastOpened || '');
  });

  const switchProject = (filePath: string) => {
    close();
    if (filePath === currentPath) return;
    void useProjectStore.getState().requestOpenProjectFromPath(filePath);
  };

  return (
    <div className="psw-root" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`psw-trigger${open ? ' psw-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={name}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="psw-trigger-name">{name}{isDirty ? ' *' : ''}</span>
        <ChevronDown className="psw-chevron" size={12} strokeWidth={2} aria-hidden="true" />
      </button>

      {open && ReactDOM.createPortal(
        <div
          className="psw-menu"
          role="menu"
          aria-label="Switch project"
          ref={menuRef}
          style={{ position: 'fixed', top: pos.top, left: pos.left, bottom: 'auto' }}
        >
          <div className="psw-scroll">
          <div className="psw-group-label">Projects</div>
          {sortedProjects.length > 0 ? (
            sortedProjects.map((p) => {
              const isCurrent = p.filePath === currentPath;
              return (
                <button
                  key={p.filePath}
                  type="button"
                  role="menuitem"
                  className={`psw-item${isCurrent ? ' psw-current' : ''}`}
                  onClick={() => switchProject(p.filePath)}
                  title={p.filePath}
                >
                  <span className="psw-item-ico"><FolderOpen size={15} strokeWidth={1.9} /></span>
                  <span className="psw-item-text">
                    <span className="psw-item-name">{p.name}</span>
                    <span className="psw-item-sub">{p.filePath}</span>
                  </span>
                  {isCurrent && <Check className="psw-item-check" size={14} strokeWidth={2} />}
                </button>
              );
            })
          ) : (
            <div className="psw-empty">Nothing saved yet — a project lands here once you save it</div>
          )}

          </div>

          <div className="psw-divider" role="separator" />

          <div className="psw-fixed">
            {currentProject && (
              <button
                type="button"
                role="menuitem"
                className="psw-item"
                onClick={() => { close(); void useProjectStore.getState().saveProject(); }}
              >
                <span className="psw-item-ico"><Save size={15} strokeWidth={1.9} /></span>
                <span className="psw-item-text">
                  <span className="psw-item-name">{currentPath ? 'Save project' : 'Save project…'}</span>
                  {!currentPath && <span className="psw-item-sub">Not on disk yet</span>}
                </span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="psw-item"
              onClick={() => { close(); useProjectStore.getState().openProjectManager(); }}
            >
              <span className="psw-item-ico"><Plus size={15} strokeWidth={1.9} /></span>
              <span className="psw-item-text"><span className="psw-item-name">Create New Project</span></span>
            </button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
};

export default ProjectSwitcher;
