import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp, ChevronRight, Clock, File, Folder, FolderOpen, HardDrive,
  Home, RefreshCw, Search, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { getFileIcon } from '../files/file-icons';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import type { FileEntry, QuickPlace } from '../../../shared/types';


const SEP = /[/\\]/;

const MAX_ROWS = 600;

export interface FilePickerDialogProps {
  title?: string;
  hint?: string;
  confirmLabel?: string;
  accept?: readonly string[] | null;
  initialPath?: string | null;
  onPick: (filePath: string) => void;
  onClose: () => void;
}

function baseName(p: string): string {
  const parts = p.split(SEP).filter(Boolean);
  return parts[parts.length - 1] || p;
}

function extensionOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i).toLowerCase();
}

function isWindowsPath(p: string): boolean {
  return /^[A-Za-z]:/.test(p);
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

function parentOf(dir: string): string | null {
  const trimmed = dir.replace(/[/\\]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (idx < 0) return null;
  if (isWindowsPath(trimmed)) {
    if (idx <= 2) return trimmed.length <= 3 ? null : trimmed.slice(0, 2) + '\\';
    return trimmed.slice(0, idx);
  }
  if (idx === 0) return trimmed === '' ? null : '/';
  return trimmed.slice(0, idx);
}

function segmentsOf(dir: string): Array<{ label: string; path: string }> {
  const out: Array<{ label: string; path: string }> = [];
  if (isWindowsPath(dir)) {
    const parts = dir.split(SEP).filter(Boolean);
    let acc = parts[0];
    out.push({ label: acc, path: acc + '\\' });
    for (const part of parts.slice(1)) {
      acc = acc + '\\' + part;
      out.push({ label: part, path: acc });
    }
    return out;
  }
  out.push({ label: '/', path: '/' });
  let acc = '';
  for (const part of dir.split('/').filter(Boolean)) {
    acc += '/' + part;
    out.push({ label: part, path: acc });
  }
  return out;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

const PLACE_ICONS: Record<QuickPlace['kind'], LucideIcon> = {
  home: Home,
  desktop: Folder,
  documents: Folder,
  downloads: Folder,
  drive: HardDrive,
};

export const FilePickerDialog: React.FC<FilePickerDialogProps> = ({
  title = 'Choose a file',
  hint,
  confirmLabel = 'Choose',
  accept = null,
  initialPath = null,
  onPick,
  onClose,
}) => {
  useSuppressNativeOverlay(true);
  const rootPath = useFileExplorerStore((s) => s.rootPath);
  const recentFiles = useFileExplorerStore((s) => s.recentFiles);

  const [dir, setDir] = useState<string | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [places, setPlaces] = useState<QuickPlace[]>([]);
  const [typingPath, setTypingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState('');

  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const loadToken = useRef(0);

  const accepts = useCallback(
    (name: string) => !accept || accept.includes(extensionOf(name)),
    [accept],
  );

  const open = useCallback(async (target: string, selectAfter?: string) => {
    const token = ++loadToken.current;
    setLoading(true);
    let listing: FileEntry[] = [];
    try {
      listing = await window.spalestudio.fsReadDirectory(target);
    } catch {
      listing = [];
    }
    if (token !== loadToken.current) return;
    setEntries(listing);
    setDir(target);
    setQuery('');
    setCursor(0);
    setSelected(selectAfter ?? null);
    setLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let start: string | null = initialPath || rootPath;
      if (!start) {
        try { start = await window.spalestudio.getHomePath(); } catch { start = null; }
      }
      if (cancelled || !start) { setLoading(false); return; }
      await open(start);
      searchRef.current?.focus();
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    window.spalestudio.getPlaces().then(setPlaces).catch(() => setPlaces([]));
  }, []);

  const listedPlaces = useMemo(
    () => places.filter((p) => !rootPath || !samePath(p.path, rootPath)),
    [places, rootPath],
  );

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (e.isHidden && !needle) return false;
      if (!needle) return true;
      return e.name.toLowerCase().includes(needle);
    });
  }, [entries, query]);

  const shown = rows.slice(0, MAX_ROWS);
  const hiddenCount = rows.length - shown.length;

  useEffect(() => {
    const row = listRef.current?.querySelector('[data-row="' + cursor + '"]');
    row?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const activate = (entry: FileEntry) => {
    if (entry.isDirectory) { void open(entry.path); return; }
    if (!accepts(entry.name)) { setSelected(entry.path); return; }
    onPick(entry.path);
  };

  const goUp = () => {
    if (!dir) return;
    const up = parentOf(dir);
    if (up) void open(up, dir);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, shown.length - 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const entry = shown[cursor];
      if (entry) activate(entry);
      else if (selected && accepts(baseName(selected))) onPick(selected);
      return;
    }
    if (e.key === 'Backspace' && !query) { e.preventDefault(); goUp(); }
  };

  const selectedName = selected ? baseName(selected) : null;
  const canConfirm = !!selectedName && accepts(selectedName);

  const recent = useMemo(
    () => recentFiles.filter((p) => accepts(baseName(p))).slice(0, 5),
    [recentFiles, accepts],
  );

  return (
    <div className="fp-overlay" onClick={onClose}>
      <div
        className="fp-dialog"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="fp-header">
          <div className="fp-heading">
            <div className="fp-title">{title}</div>
            {hint && <div className="fp-hint">{hint}</div>}
          </div>
          <button className="fp-icon-btn" onClick={onClose} aria-label="Close" title="Close">
            <X size={15} />
          </button>
        </header>

        <div className="fp-pathbar">
          <button
            className="fp-icon-btn"
            onClick={goUp}
            disabled={!dir || !parentOf(dir)}
            title="Up one folder (Backspace)"
            aria-label="Up one folder"
          >
            <ArrowUp size={14} />
          </button>

          {typingPath ? (
            <input
              className="fp-path-input"
              autoFocus
              value={pathDraft}
              spellCheck={false}
              placeholder={dir || 'C:\\'}
              onChange={(e) => setPathDraft(e.target.value)}
              onBlur={() => setTypingPath(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const target = pathDraft.trim();
                  setTypingPath(false);
                  if (target) void open(target);
                }
                if (e.key === 'Escape') { e.preventDefault(); setTypingPath(false); }
              }}
            />
          ) : (
            <div
              className="fp-crumbs"
              title="Double-click to type a path"
              onDoubleClick={() => { setPathDraft(dir || ''); setTypingPath(true); }}
            >
              {dir && segmentsOf(dir).map((seg, i) => (
                <React.Fragment key={seg.path}>
                  {i > 0 && <ChevronRight size={12} className="fp-crumb-sep" />}
                  <button className="fp-crumb" onClick={() => void open(seg.path)}>
                    {seg.label}
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}

          <button
            className="fp-icon-btn"
            onClick={() => { if (dir) void open(dir, selected ?? undefined); }}
            title="Reload this folder"
            aria-label="Reload this folder"
          >
            <RefreshCw size={13} />
          </button>
        </div>

        <div className="fp-body">
          <aside className="fp-sidebar">
            {rootPath && (
              <>
                <div className="fp-side-label">Project</div>
                <button
                  className={'fp-place' + (dir === rootPath ? ' active' : '')}
                  onClick={() => void open(rootPath)}
                  title={rootPath}
                >
                  <FolderOpen size={14} />
                  <span>{baseName(rootPath)}</span>
                </button>
              </>
            )}

            <div className="fp-side-label">Places</div>
            {listedPlaces.map((place) => {
              const Icon = PLACE_ICONS[place.kind] || Folder;
              return (
                <button
                  key={place.id}
                  className={'fp-place' + (dir === place.path ? ' active' : '')}
                  onClick={() => void open(place.path)}
                  title={place.path}
                >
                  <Icon size={14} />
                  <span>{place.label}</span>
                </button>
              );
            })}

            {recent.length > 0 && (
              <>
                <div className="fp-side-label">Recent</div>
                {recent.map((p) => (
                  <button
                    key={p}
                    className="fp-place"
                    onClick={() => {
                      const parent = parentOf(p);
                      if (parent) void open(parent, p);
                    }}
                    title={p}
                  >
                    <Clock size={14} />
                    <span>{baseName(p)}</span>
                  </button>
                ))}
              </>
            )}
          </aside>

          <section className="fp-main">
            <div className="fp-search">
              <Search size={13} className="fp-search-icon" />
              <input
                ref={searchRef}
                className="fp-search-input"
                value={query}
                placeholder="Filter this folder"
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
                onKeyDown={handleKeyDown}
                aria-label="Filter this folder"
              />
            </div>

            <div className="fp-list" ref={listRef}>
              {loading && <div className="fp-empty">Reading…</div>}

              {!loading && shown.length === 0 && (
                <div className="fp-empty">
                  {query
                    ? 'Nothing here matches that.'
                    : 'This folder is empty, or it cannot be read.'}
                </div>
              )}

              {!loading && shown.map((entry, i) => {
                const usable = entry.isDirectory || accepts(entry.name);
                const icon = getFileIcon(entry.name, entry.extension);
                const classes = ['fp-row'];
                if (selected === entry.path) classes.push('selected');
                if (cursor === i) classes.push('cursor');
                if (!usable) classes.push('unusable');
                return (
                  <button
                    key={entry.path}
                    data-row={i}
                    className={classes.join(' ')}
                    onMouseEnter={() => setCursor(i)}
                    onClick={() => {
                      setCursor(i);
                      if (entry.isDirectory) { void open(entry.path); return; }
                      setSelected(entry.path);
                    }}
                    onDoubleClick={() => activate(entry)}
                    title={entry.path}
                  >
                    <span
                      className="fp-row-icon"
                      style={entry.isDirectory ? undefined : { color: icon.color }}
                    >
                      {entry.isDirectory ? <Folder size={14} /> : <File size={14} />}
                    </span>
                    <span className="fp-row-name">{entry.name}</span>
                    {!entry.isDirectory && (
                      <span className="fp-row-meta">{formatSize(entry.size)}</span>
                    )}
                  </button>
                );
              })}

              {hiddenCount > 0 && (
                <div className="fp-more">{hiddenCount} more — type to filter.</div>
              )}
            </div>
          </section>
        </div>

        <footer className="fp-footer">
          <div className="fp-selection">
            {selected ? (
              canConfirm ? (
                <span className="fp-selection-path">{selected}</span>
              ) : (
                <span className="fp-selection-warn">
                  {selectedName} is not something SpaleStudio can run.
                </span>
              )
            ) : (
              <span className="fp-selection-idle">No file chosen</span>
            )}
          </div>
          <div className="fp-actions">
            <button className="fp-btn fp-btn-secondary" onClick={onClose}>Cancel</button>
            <button
              className="fp-btn fp-btn-primary"
              disabled={!canConfirm}
              onClick={() => { if (selected) onPick(selected); }}
            >
              {confirmLabel}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
