import React, { useCallback, Suspense, lazy } from 'react';
import { createPortal } from 'react-dom';
import {
  Save, ExternalLink, FolderOpen, Copy, File, ChevronRight, TerminalSquare, X,
  Pin, PinOff, PanelLeft, Minus, Maximize2, ChevronLeft,
} from 'lucide-react';
import { useFileExplorerStore, type OpenFile } from '../../stores/file-explorer-store';
import { getViewerType, getLanguageFromExtension, formatFileSize } from './ViewerRegistry';
import { getFileIcon } from './file-icons';
import { ImageViewer } from './ImageViewer';
import { UnsupportedViewer } from './UnsupportedViewer';
import { VideoPlayer } from '../media/VideoPlayer';
import { AudioPlayer } from '../media/AudioPlayer';
import { useToastStore } from '../../stores/toast-store';
import { EditorTerminalDock } from './EditorTerminalDock';
import { useEditorTerminalStore } from '../../stores/editor-terminal-store';
import {
  useEditorAssistStore, assistWidthFor, ASSIST_MIN_WIDTH, ASSIST_MAX_PANE_FRACTION,
} from '../../stores/editor-assist-store';
import { createTerminalSession, isTrustRefusal } from '../../lib/create-terminal-session';
import { useDockStore } from '../../stores/dock-store';
import { useSettingsStore } from '../../stores/settings-store';
import { parseShortcut, matchesShortcut } from '../../hooks/useShortcuts';
import { AssistMark } from '../assist/AssistMark';
import { RunToolbar } from '../ide/RunToolbar';
import type { EditorMarker } from '../../lib/presence/editor';

const LEGACY_ASSIST_TAB_ID = 'dock_spale_assist';

const CodeEditor = lazy(() => import('./CodeEditor').then(m => ({ default: m.CodeEditor })));
const MarkdownViewer = lazy(() => import('./MarkdownViewer').then(m => ({ default: m.MarkdownViewer })));
const PdfViewer = lazy(() => import('./PdfViewer').then(m => ({ default: m.PdfViewer })));
const CsvViewer = lazy(() => import('./CsvViewer').then(m => ({ default: m.CsvViewer })));
const OfficeViewer = lazy(() => import('./OfficeViewer').then(m => ({ default: m.OfficeViewer })));
const HtmlPreview = lazy(() => import('./HtmlPreview').then(m => ({ default: m.HtmlPreview })));
const ZipViewer = lazy(() => import('./ZipViewer').then(m => ({ default: m.ZipViewer })));
const SpaleAssistPanel = lazy(() => import('../assist/SpaleAssistPanel').then(m => ({ default: m.SpaleAssistPanel })));

function usesCrlf(text: string): boolean {
  return text.includes('\r\n') && !/(?:^|[^\r])\n/.test(text);
}

interface FileViewerProps {
  sidebar?: {
    files: OpenFile[];
    active: boolean;
    onClose: (path: string) => void | Promise<void>;
    onEdit: () => void;
    presence: readonly EditorMarker[];
    revealPos: number | null;
    wrap?: boolean;
  };
  filePath?: string;
  onUndock?: () => void;
  isFloating?: boolean;
  alwaysOnTop?: boolean;
  onTogglePin?: () => void;
  onDockBack?: () => void;
  onFloatingMinimize?: () => void;
  onFloatingMaximize?: () => void;
  onFloatingClose?: () => void;
  floatingPanelId?: string;
}

export const FileViewer: React.FC<FileViewerProps> = ({
  filePath, onUndock, sidebar,
  isFloating, alwaysOnTop, onTogglePin, onDockBack,
  onFloatingMinimize, onFloatingMaximize, onFloatingClose, floatingPanelId,
}) => {
  const {
    openFiles, activeFilePath,
    updateFileContent, saveFile, reopenClosedTab, requestCloseFile: closeSharedFile, moveOpenFile,
  } = useFileExplorerStore();
  const requestCloseFile = sidebar?.onClose ?? closeSharedFile;
  const { addToast } = useToastStore();
  const rootRef = React.useRef<HTMLDivElement>(null);
  const closeKeys = useSettingsStore(
    (st) => st.settings.shortcuts.find((sc) => sc.id === 'closeFile')?.keys ?? 'Ctrl+W',
  );

  const [floatViewPath, setFloatViewPath] = React.useState<string | null>(null);
  const targetPath = (isFloating ? floatViewPath : null) ?? filePath ?? activeFilePath;

  const terminalOpen = useEditorTerminalStore((s) => {
    const pane = s.paneFor(targetPath);
    return pane.open && pane.ids.length > 0;
  });
  const assistShowing = useEditorAssistStore((s) => (targetPath ? !!s.openFor[targetPath] : false));
  const assistWidth = useEditorAssistStore((s) => s.width);
  const setAssistWidth = useEditorAssistStore((s) => s.setWidth);
  const toggleAssistOpen = useEditorAssistStore((s) => s.toggle);

  const toggleAssist = useCallback(() => {
    if (!targetPath) return;
    const dock = useDockStore.getState();
    if (dock.getModel().getNodeById(LEGACY_ASSIST_TAB_ID)) dock.removeTab(LEGACY_ASSIST_TAB_ID);
    toggleAssistOpen(targetPath);
  }, [toggleAssistOpen, targetPath]);

  const tabsRef = React.useRef<HTMLDivElement>(null);
  const [tabOverflow, setTabOverflow] = React.useState({ left: false, right: false });

  const measureTabs = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft < max - 1;
    setTabOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  React.useEffect(() => {
    measureTabs();
    const el = tabsRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measureTabs);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureTabs, openFiles.length]);

  React.useEffect(() => {
    const el = tabsRef.current;
    if (!el || !targetPath) return;
    const active = el.querySelector('.fv-tab--active');
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [targetPath, openFiles.length]);

  const dockVersion = useDockStore((s) => s._version);
  const group = React.useMemo(
    () => (isFloating || sidebar ? null : useDockStore.getState().editorGroup(targetPath)),
    [isFloating, !!sidebar, targetPath, dockVersion, openFiles.length],
  );
  const stripFiles = React.useMemo(() => {
    if (sidebar) return sidebar.files;
    if (isFloating || !group) return openFiles;
    return group.paths
      .map((p) => openFiles.find((f) => f.path === p))
      .filter((f): f is OpenFile => !!f);
  }, [isFloating, group, openFiles, sidebar?.files]);

  const paneVisible = sidebar ? sidebar.active : isFloating || (group && group.paths.length ? group.selected : targetPath === activeFilePath);

  const showTabs = !sidebar && stripFiles.length > 0 && paneVisible;

  const nudgeTabs = useCallback((direction: -1 | 1) => {
    const el = tabsRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(140, el.clientWidth * 0.6), behavior: 'smooth' });
  }, []);

  const switchTo = useCallback((path: string) => {
    if (isFloating) { setFloatViewPath(path); return; }
    useDockStore.getState().activateTab(`dock_editor_${path.replace(/[^a-zA-Z0-9]/g, '_')}`);
    useFileExplorerStore.getState().setActiveFile(path);
  }, [isFloating]);

  const tabEls = React.useRef(new Map<string, HTMLElement>());
  const stripRef = React.useRef<HTMLDivElement>(null);
  const dragRef = React.useRef<{
    path: string;
    pointerId: number;
    startX: number;
    grabDX: number;
    shift: number;
    lastX: number;
    lastY: number;
    lastScreenX: number;
    lastScreenY: number;
    active: boolean;
    out: boolean;
    joinPath: string | null;
    joinIndex: number;
  } | null>(null);
  const [draggingPath, setDraggingPath] = React.useState<string | null>(null);

  const dropRectRef = React.useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const [dropRect, setDropRect] = React.useState<typeof dropRectRef.current>(null);
  const [dragOutName, setDragOutName] = React.useState<string | null>(null);
  const ghostRef = React.useRef<HTMLDivElement>(null);

  const placeGhost = useCallback((x: number, y: number) => {
    const el = ghostRef.current;
    if (el) el.style.transform = `translate(${Math.round(x) + 14}px, ${Math.round(y) + 14}px)`;
  }, []);

  const endTabDrag = useCallback(() => {
    const d = dragRef.current;
    if (!d) return;
    const el = tabEls.current.get(d.path);
    if (el) {
      el.style.transform = '';
      try { el.releasePointerCapture(d.pointerId); } catch { }
    }
    if (d.out && isFloating) {
      const file = openFiles.find((f) => f.path === d.path);
      const assist = useEditorAssistStore.getState();
      window.spalestudio.floatTabDrag?.({
        panelId: floatingPanelId ?? '',
        filePath: d.path,
        fileName: file?.name,
        screenX: d.lastScreenX,
        screenY: d.lastScreenY,
        phase: 'drop',
        content: file?.isDirty ? file.content : undefined,
        assist: { open: !!assist.openFor[d.path], width: assist.width },
      });
    }
    if (d.out && !isFloating && dropRectRef.current) {
      const dock = useDockStore.getState();
      const moved = d.joinPath
        ? dock.joinEditorGroup(d.path, d.joinPath, d.joinIndex)
        : dock.dropEditorAt(d.path, d.lastX, d.lastY);
      if (moved) useFileExplorerStore.getState().setActiveFile(d.path);
    }
    dragRef.current = null;
    dropRectRef.current = null;
    setDraggingPath(null);
    setDropRect(null);
    setDragOutName(null);
  }, [isFloating, floatingPanelId, openFiles]);

  React.useEffect(() => {
    if (!draggingPath) return;
    const finish = () => endTabDrag();
    const cancel = () => { dropRectRef.current = null; endTabDrag(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel(); };
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onKey);
    };
  }, [draggingPath, endTabDrag]);

  const onTabPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>, path: string) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.fv-tab-close')) return;
    const el = e.currentTarget;
    dragRef.current = {
      path,
      pointerId: e.pointerId,
      startX: e.clientX,
      grabDX: e.clientX - el.getBoundingClientRect().left,
      shift: 0,
      lastX: e.clientX,
      lastY: e.clientY,
      lastScreenX: e.screenX,
      lastScreenY: e.screenY,
      active: false,
      out: false,
      joinPath: null,
      joinIndex: -1,
    };
    try { el.setPointerCapture(e.pointerId); } catch { }
  }, []);

  const onTabPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    d.lastScreenX = e.screenX;
    d.lastScreenY = e.screenY;
    if (!d.active) {
      if (Math.abs(e.clientX - d.startX) < 4) return;
      d.active = true;
      setDraggingPath(d.path);
    }
    const el = tabEls.current.get(d.path);
    const strip = tabsRef.current;
    if (!el || !strip) return;

    const band = stripRef.current?.getBoundingClientRect();
    const leftStrip = !!band
      && (e.clientY > band.bottom + 20 || e.clientY < band.top - 20);

    if (leftStrip) {
      if (!d.out) {
        d.out = true;
        d.shift = 0;
        el.style.transform = '';
        setDragOutName(stripFiles.find((f) => f.path === d.path)?.name ?? null);
      }
      placeGhost(e.clientX, e.clientY);

      if (isFloating) {
        window.spalestudio.floatTabDrag?.({
          panelId: floatingPanelId ?? '',
          filePath: d.path,
          fileName: stripFiles.find((f) => f.path === d.path)?.name,
          screenX: e.screenX,
          screenY: e.screenY,
          phase: 'move',
        });
        return;
      }

      const dock = useDockStore.getState();
      const strip = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)
        ?.closest('.fv-tabstrip') as HTMLElement | null;
      const host = strip?.dataset.groupPath;
      if (host && host !== targetPath) {
        d.joinPath = host;
        let index = 0;
        for (const other of Array.from(strip!.querySelectorAll('.fv-tab'))) {
          const r = other.getBoundingClientRect();
          if (r.left + r.width / 2 < e.clientX) index++;
        }
        d.joinIndex = index;
        const rect = dock.editorGroupRect(host);
        const was = dropRectRef.current;
        const unchanged = rect && was && rect.left === was.left && rect.top === was.top
          && rect.width === was.width && rect.height === was.height;
        if (!unchanged) { dropRectRef.current = rect; setDropRect(rect); }
        return;
      }
      d.joinPath = null;

      const next = dock.editorDropTarget(d.path, e.clientX, e.clientY);
      const prev = dropRectRef.current;
      const same = next && prev
        && next.left === prev.left && next.top === prev.top
        && next.width === prev.width && next.height === prev.height;
      if (!same && (next || prev)) {
        dropRectRef.current = next;
        setDropRect(next);
      }
      return;
    }

    if (d.out) {
      d.out = false;
      dropRectRef.current = null;
      setDropRect(null);
      setDragOutName(null);
      if (isFloating) {
        window.spalestudio.floatTabDrag?.({
          panelId: floatingPanelId ?? '',
          filePath: d.path,
          screenX: e.screenX,
          screenY: e.screenY,
          phase: 'cancel',
        });
      }
    }

    const homeLeft = el.getBoundingClientRect().left - d.shift;
    d.shift = e.clientX - d.grabDX - homeLeft;
    el.style.transform = `translateX(${d.shift}px)`;

    const center = el.getBoundingClientRect().left + el.offsetWidth / 2;
    let target = 0;
    let restLeft = Infinity;
    let restRight = -Infinity;
    for (const f of stripFiles) {
      if (f.path === d.path) continue;
      const other = tabEls.current.get(f.path);
      if (!other) continue;
      const r = other.getBoundingClientRect();
      if (r.left + r.width / 2 < center) target++;
      restLeft = Math.min(restLeft, r.left);
      restRight = Math.max(restRight, r.right);
    }
    if (target !== stripFiles.findIndex((f) => f.path === d.path)) {
      if (isFloating) moveOpenFile(d.path, target);
      else useDockStore.getState().moveEditorTab(d.path, target);
    }

    const box = strip.getBoundingClientRect();
    if (e.clientX > box.right - 28 && restRight > box.right) strip.scrollLeft += 12;
    else if (e.clientX < box.left + 28 && restLeft < box.left) strip.scrollLeft -= 12;
  }, [stripFiles, moveOpenFile, isFloating, placeGhost, floatingPanelId, targetPath]);

  React.useLayoutEffect(() => {
    const d = dragRef.current;
    if (!d?.active) return;
    if (d.out) { placeGhost(d.lastX, d.lastY); return; }
    const el = tabEls.current.get(d.path);
    if (!el) return;
    const homeLeft = el.getBoundingClientRect().left - d.shift;
    d.shift = d.lastX - d.grabDX - homeLeft;
    el.style.transform = `translateX(${d.shift}px)`;
  });

  const [paneWidth, setPaneWidth] = React.useState(0);
  React.useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const read = () => {
      const next = Math.round(el.clientWidth);
      setPaneWidth((prev) => (prev === next ? prev : next));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [targetPath]);

  const activeFile = openFiles.find(f => f.path === targetPath);

  const handleSave = useCallback(async () => {
    if (!targetPath) return;
    const success = await saveFile(targetPath);
    if (success) {
      addToast('success', 'File saved');
    }
  }, [targetPath, saveFile, addToast]);

  const handleChange = useCallback((content: string) => {
    if (targetPath) {
      const file = useFileExplorerStore.getState().getOpenFile(targetPath);
      const next = file && usesCrlf(file.originalContent) ? content.replace(/\n/g, '\r\n') : content;
      if (file?.content === next) return;
      sidebar?.onEdit();
      updateFileContent(targetPath, next);
    }
  }, [targetPath, updateFileContent, sidebar?.onEdit]);


  const toggleTerminal = useCallback(async () => {
    if (!targetPath) return;
    const dock = useEditorTerminalStore.getState();
    const pane = dock.paneFor(targetPath);
    if (pane.ids.length > 0) {
      dock.setOpen(targetPath, !pane.open);
      return;
    }
    const folder = targetPath.replace(/[\\/][^\\/]*$/, '');
    try {
      const session = await createTerminalSession({ cwd: folder, name: 'Terminal' }, true);
      useEditorTerminalStore.getState().attach(targetPath, session.id);
    } catch (err) {
      if (!isTrustRefusal(err)) addToast('error', 'Could not open a terminal here');
    }
  }, [targetPath, addToast]);

  const startAssistResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const pane = Math.round(rootRef.current?.clientWidth ?? 0);
    const startWidth = assistWidthFor(assistWidth, pane);
    const maxWidth = Math.max(ASSIST_MIN_WIDTH, Math.round((pane || 900) * ASSIST_MAX_PANE_FRACTION));
    const onMove = (ev: PointerEvent) => {
      setAssistWidth(Math.min(maxWidth, Math.max(ASSIST_MIN_WIDTH, startWidth + (startX - ev.clientX))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.classList.remove('is-resizing-ew');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    document.body.classList.add('is-resizing-ew');
  }, [assistWidth, setAssistWidth]);

  const goToSegment = useCallback((index: number, parts: string[]) => {
    const windows = /^[A-Za-z]:$/.test(parts[0] ?? '');
    const isFile = index === parts.length - 1;
    const upto = parts.slice(0, isFile ? index : index + 1);
    if (!upto.length) return;
    const folder = windows
      ? (upto.length === 1 ? `${upto[0]}\\` : upto.join('\\'))
      : `/${upto.filter(Boolean).join('/')}`;

    const files = useFileExplorerStore.getState();
    if (isFloating) {
      window.spalestudio.fsReveal(isFile ? activeFile!.path : folder);
      return;
    }
    useDockStore.getState().addExplorerTab();
    void files.setRootPath(folder);
    if (isFile && activeFile) files.setActiveFile(activeFile.path);
  }, [isFloating, activeFile]);

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (sidebar && !sidebar.active) return;
      if (e.defaultPrevented) return;

      if ((e.ctrlKey || e.metaKey) && e.key === 's' && targetPath) {
        const focusedRoot = (document.activeElement as HTMLElement | null)?.closest('.fv-container');
        if (focusedRoot ? focusedRoot !== rootRef.current : targetPath !== activeFilePath) return;
        e.preventDefault();
        handleSave();
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'T') {
        e.preventDefault();
        reopenClosedTab();
      }
      if (targetPath && matchesShortcut(e, parseShortcut(closeKeys))) {
        const focusedRoot = (document.activeElement as HTMLElement | null)?.closest('.fv-container');
        if (focusedRoot ? focusedRoot !== rootRef.current : targetPath !== activeFilePath) return;
        e.preventDefault();
        void requestCloseFile(targetPath);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave, reopenClosedTab, requestCloseFile, targetPath, activeFilePath, closeKeys, sidebar?.active]);

  if (!activeFile) {
    return (
      <div className="fv-empty">
        <File size={48} className="fv-empty-icon" />
        <h3 className="fv-empty-title">No file selected</h3>
        <p className="fv-empty-desc">
          Open a file from the explorer to view or edit it.
        </p>
      </div>
    );
  }

  const dragStyle = isFloating ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties) : undefined;
  const noDragStyle = isFloating ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined;

  return (
    <div className={`fv-container${isFloating ? ' fv-container--floating' : ''}`} ref={rootRef} data-file-path={targetPath}>
      {showTabs && (
        <div className="fv-tabstrip" ref={stripRef} data-group-path={targetPath ?? undefined}>
          {tabOverflow.left && (
            <button
              className="fv-tabs-arrow"
              onClick={() => nudgeTabs(-1)}
              title="Scroll left"
              aria-label="Scroll tabs left"
            >
              <ChevronLeft size={14} />
            </button>
          )}
        <div
          className={`fv-tabs${tabOverflow.right ? ' fv-tabs--more-right' : ''}${tabOverflow.left ? ' fv-tabs--more-left' : ''}`}
          ref={tabsRef}
          onScroll={measureTabs}
          onWheel={(e) => {
            if (e.deltaY === 0) return;
            e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {stripFiles.map((f) => {
            const icon = getFileIcon(f.name, f.extension);
            const isActive = f.path === targetPath;
            return (
              <div
                key={f.path}
                ref={(el) => {
                  if (el) tabEls.current.set(f.path, el);
                  else tabEls.current.delete(f.path);
                }}
                className={`fv-tab${isActive ? ' fv-tab--active' : ''}${draggingPath === f.path ? ' fv-tab--dragging' : ''}${f.isPreview ? ' fv-tab--preview' : ''}`}
                onClick={() => switchTo(f.path)}
                onDoubleClick={() => { if (f.isPreview) useFileExplorerStore.getState().promotePreview(f.path); }}
                onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void requestCloseFile(f.path); } }}
                onPointerDown={(e) => onTabPointerDown(e, f.path)}
                onPointerMove={onTabPointerMove}
                onPointerUp={endTabDrag}
                onPointerCancel={endTabDrag}
                title={f.isPreview ? `${f.path} — preview; double-click to keep open` : f.path}
                role="tab"
                aria-selected={isActive}
              >
                <span className="fv-tab-icon" style={{ color: icon.color }}><File size={12} /></span>
                <span className="fv-tab-name">{f.name}</span>
                {f.isDirty && <span className="fv-tab-dot" aria-label="Unsaved changes" />}
                <button
                  className="fv-tab-close"
                  onClick={(e) => { e.stopPropagation(); void requestCloseFile(f.path); }}
                  title={`Close ${f.name}`}
                  aria-label={`Close ${f.name}`}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
          {tabOverflow.right && (
            <button
              className="fv-tabs-arrow"
              onClick={() => nudgeTabs(1)}
              title="Scroll right"
              aria-label="Scroll tabs right"
            >
              <ChevronRight size={14} />
            </button>
          )}
        </div>
      )}

      <div className="fv-header" style={sidebar ? { flexWrap: 'wrap', gap: 4 } : dragStyle}>
        <div className="fv-header-path">
          {activeFile.path.split(/[/\\]/).map((segment, i, arr) => (
            <React.Fragment key={i}>
              {i > 0 && <ChevronRight size={10} className="fv-path-sep" />}
              <button
                type="button"
                className={`fv-path-segment${i === arr.length - 1 ? ' fv-path-current' : ''}`}
                onClick={() => goToSegment(i, arr)}
                title={i === arr.length - 1 ? `Show ${segment} in the Explorer` : `Open ${segment} in the Explorer`}
              >
                {segment}
              </button>
            </React.Fragment>
          ))}
        </div>

        <div className="fv-header-actions" style={sidebar ? { flexWrap: 'wrap', minWidth: 0 } : noDragStyle}>
          {paneVisible && <RunToolbar files={stripFiles} activePath={targetPath} />}
          <span className="fv-header-info">
            {formatFileSize(activeFile.size)}
            {activeFile.isReadOnly && <span className="fv-readonly-badge">Read-only</span>}
          </span>
          {activeFile.isDirty && (
            <button className="fv-header-btn" onClick={handleSave} title="Save (Ctrl+S)">
              <Save size={14} />
            </button>
          )}
          <button
            className={`fv-header-btn${assistShowing ? ' fv-header-btn--on' : ''}`}
            onClick={toggleAssist}
            title={assistShowing ? 'Hide SpaleAssist' : 'SpaleAssist — ask about this file, or say what to change'}
          >
            <AssistMark size={14} />
          </button>
          <button
            className={`fv-header-btn${terminalOpen ? ' fv-header-btn--on' : ''}`}
            onClick={toggleTerminal}
            title={terminalOpen ? 'Hide terminal' : 'Terminal'}
          >
            <TerminalSquare size={14} />
          </button>
          <button
            className="fv-header-btn"
            onClick={() => navigator.clipboard.writeText(activeFile.path)}
            title="Copy Path"
          >
            <Copy size={14} />
          </button>
          <button
            className="fv-header-btn"
            onClick={() => window.spalestudio.fsReveal(activeFile.path)}
            title="Reveal in Folder"
          >
            <FolderOpen size={14} />
          </button>
          {onUndock && (
            <button
              className="fv-header-btn"
              onClick={onUndock}
              title="Detach to separate window"
              aria-label={`Detach ${activeFile.name} to its own window`}
            >
              <ExternalLink size={14} />
            </button>
          )}

          <button
            className="fv-header-btn fv-header-btn--close"
            onClick={() => { void requestCloseFile(activeFile.path); }}
            title={`Close file (${closeKeys})`}
            aria-label={`Close ${activeFile.name}`}
          >
            <X size={14} />
          </button>

          {isFloating && (
            <div className="fv-header-window">
              {onTogglePin && (
                <button
                  className={`fv-header-btn${alwaysOnTop ? ' fv-header-btn--on' : ''}`}
                  onClick={onTogglePin}
                  title={alwaysOnTop ? 'Unpin (allow behind other windows)' : 'Pin (always on top)'}
                  aria-label="Toggle always on top"
                >
                  {alwaysOnTop ? <PinOff size={14} /> : <Pin size={14} />}
                </button>
              )}
              {onDockBack && (
                <button
                  className="fv-header-btn"
                  onClick={onDockBack}
                  title="Dock back into main window"
                  aria-label="Dock back"
                >
                  <PanelLeft size={14} />
                </button>
              )}
              {onFloatingMinimize && (
                <button
                  className="fv-header-btn"
                  onClick={onFloatingMinimize}
                  title="Minimize"
                  aria-label="Minimize window"
                >
                  <Minus size={14} />
                </button>
              )}
              {onFloatingMaximize && (
                <button
                  className="fv-header-btn"
                  onClick={onFloatingMaximize}
                  title="Maximize"
                  aria-label="Maximize window"
                >
                  <Maximize2 size={13} />
                </button>
              )}
              {onFloatingClose && (
                <button
                  className="fv-header-btn fv-header-btn--close"
                  onClick={onFloatingClose}
                  title="Close window"
                  aria-label="Close window"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="fv-split">
        <div className="fv-main">
          <div className="fv-content">
            <Suspense fallback={<div className="skeleton" style={{ position: 'absolute', inset: 12 }} />}>
              <FileContent
                file={activeFile}
                onChange={handleChange}
                onSave={handleSave}
                presence={sidebar?.presence}
                revealPos={sidebar?.revealPos}
                wrap={sidebar?.wrap}
              />
            </Suspense>
          </div>

          <EditorTerminalDock filePath={targetPath ?? undefined} />
        </div>

        {assistShowing && paneVisible && (
          <>
            <div
              className="fv-assist-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize SpaleAssist"
              onPointerDown={startAssistResize}
            />
            <aside className="fv-assist" style={{ width: assistWidthFor(assistWidth, paneWidth) }}>
              <Suspense fallback={<div className="skeleton" style={{ position: 'absolute', inset: 12 }} />}>
                <SpaleAssistPanel />
              </Suspense>
            </aside>
          </>
        )}
      </div>

      {dropRect && createPortal(
        <div className="fv-drop-outline" style={dropRect} aria-hidden="true" />,
        document.body,
      )}
      {dragOutName && createPortal(
        <div className="fv-drag-ghost" ref={ghostRef} aria-hidden="true">
          <File size={12} />
          <span>{dragOutName}</span>
        </div>,
        document.body,
      )}
    </div>
  );
};


const FileContent: React.FC<{
  file: OpenFile;
  onChange: (content: string) => void;
  onSave: () => void;
  presence?: readonly EditorMarker[];
  revealPos?: number | null;
  wrap?: boolean;
}> = ({ file, onChange, onSave, presence, revealPos, wrap }) => {
  const viewerType = getViewerType(`.${file.extension}`);
  const language = getLanguageFromExtension(`.${file.extension}`);

  if (presence?.length && !file.isBinary && (viewerType === 'markdown' || viewerType === 'html-preview')) {
    return <CodeEditor key={file.path} automationPath={file.path} content={file.content} language={language}
      readOnly={file.isReadOnly} onChange={file.isReadOnly ? undefined : onChange} onSave={onSave}
      presence={presence} revealPos={revealPos} wordWrap={wrap || undefined} />;
  }
  switch (viewerType) {
    case 'markdown':
      return (
        <MarkdownViewer
          key={file.path}
          filePath={file.path}
          content={file.content}
          onChange={file.isReadOnly ? undefined : onChange}
          onSave={onSave}
          readOnly={file.isReadOnly}
        />
      );

    case 'code':
      return (
        <CodeEditor
          key={file.path}
          automationPath={file.path}
          content={file.content}
          language={language}
          readOnly={file.isReadOnly}
          onChange={file.isReadOnly ? undefined : onChange}
          onSave={onSave}
          onCursorChange={(line, col) => useFileExplorerStore.getState().setCursorPosition(line, col)}
          presence={presence}
          revealPos={revealPos}
          wordWrap={wrap || undefined}
        />
      );

    case 'image':
      return (
        <ImageViewer
          content={file.content}
          extension={file.extension}
          filePath={file.path}
          fileSize={file.size}
        />
      );

    case 'pdf':
      return (
        <PdfViewer
          content={file.content}
          filePath={file.path}
        />
      );

    case 'csv':
      return (
        <CsvViewer
          key={file.path}
          filePath={file.path}
          content={file.content}
          onChange={file.isReadOnly ? undefined : onChange}
          onSave={onSave}
          readOnly={file.isReadOnly}
        />
      );

    case 'html-preview':
      return (
        <HtmlPreview
          key={file.path}
          content={file.content}
          filePath={file.path}
          readOnly={file.isReadOnly}
          onChange={file.isReadOnly ? undefined : onChange}
          onSave={onSave}
        />
      );

    case 'video':
      return (
        <VideoPlayer
          filePath={file.path}
          fileName={file.name}
        />
      );

    case 'audio':
      return (
        <AudioPlayer
          filePath={file.path}
          fileName={file.name}
        />
      );

    case 'office':
      return (
        <OfficeViewer
          content={file.content}
          extension={file.extension}
          filePath={file.path}
          fileSize={file.size}
        />
      );

    case 'zip':
      return (
        <ZipViewer
          content={file.content}
          filePath={file.path}
          fileSize={file.size}
          modifiedAt={file.modifiedAt}
        />
      );

    case 'unsupported':
    default:
      return (
        <UnsupportedViewer
          filePath={file.path}
          extension={file.extension}
          fileSize={file.size}
        />
      );
  }
};
