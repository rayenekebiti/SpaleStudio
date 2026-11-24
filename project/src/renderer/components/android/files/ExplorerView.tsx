import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  ChevronLeft, ChevronRight, ArrowUp, RefreshCw, Search, Folder, FileText,
  FileImage, FileVideo, FileAudio, FileArchive, FileCode, FileQuestion,
  Upload, Download, FolderPlus, Trash2, Copy, Edit3, Info, Smartphone, X,
  Lock, AlertTriangle, HardDrive, Star, Loader,
} from 'lucide-react';
import { useAndroidFilesStore, FAVORITE_PATHS, type TransferTask } from '../../../stores/android-files-store';
import { useToastStore } from '../../../stores/toast-store';
import { useT } from '../../../lib/i18n';
import { resolveFilePath } from '../../../lib/dropped-paths';
import type { AdbFileEntry } from '../../../../shared/types';
import { RenameModal } from './RenameModal';
import { MkdirModal } from './MkdirModal';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { formatBytes } from './AndroidFilesPanel';

interface ExplorerViewProps {
  deviceId: string;
  deviceName: string;
  onSwitchDevice: () => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  entry: AdbFileEntry | null;
}

function fileIconFor(entry: AdbFileEntry): React.ReactElement {
  if (entry.isDirectory) return <Folder size={16} className="afp-row-icon-folder" />;
  const ext = (entry.name.includes('.') ? entry.name.split('.').pop() : '')?.toLowerCase() || '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic'].includes(ext))
    return <FileImage size={16} className="afp-row-icon-image" />;
  if (['mp4', 'mov', 'mkv', 'avi', 'webm', '3gp'].includes(ext))
    return <FileVideo size={16} className="afp-row-icon-video" />;
  if (['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'].includes(ext))
    return <FileAudio size={16} className="afp-row-icon-audio" />;
  if (['zip', 'tar', 'gz', 'rar', '7z', 'apk', 'aab'].includes(ext))
    return <FileArchive size={16} className="afp-row-icon-archive" />;
  if (['json', 'xml', 'js', 'ts', 'tsx', 'jsx', 'html', 'css', 'md', 'kt', 'java', 'py', 'sh'].includes(ext))
    return <FileCode size={16} className="afp-row-icon-code" />;
  if (['txt', 'log', 'csv', 'pdf', 'doc', 'docx', 'odt'].includes(ext))
    return <FileText size={16} className="afp-row-icon-text" />;
  return <FileQuestion size={16} className="afp-row-icon-unknown" />;
}

function buildBreadcrumbs(cwd: string): { label: string; path: string }[] {
  const parts = cwd.split('/').filter(Boolean);
  const crumbs: { label: string; path: string }[] = [{ label: '/', path: '/' }];
  let acc = '';
  for (const p of parts) {
    acc += '/' + p;
    crumbs.push({ label: p, path: acc });
  }
  return crumbs;
}

export const ExplorerView: React.FC<ExplorerViewProps> = ({ deviceId, deviceName, onSwitchDevice }) => {
  const t = useT();
  const addToast = useToastStore((s) => s.addToast);
  const {
    cwd, history, forwardStack, entries, loading, error, errorMessage, selectedPaths,
    searchQuery, storageInfo, tasks,
    navigateTo, goBack, goForward, goUp, refresh, toggleSelected, clearSelection, setSelected,
    setSearchQuery, rename, remove, mkdir, pullToLocal, pushFromLocal,
    copyPathToClipboard, dismissTask, selectDevice,
  } = useAndroidFilesStore();

  const [addressEditing, setAddressEditing] = useState(false);
  const [addressDraft, setAddressDraft] = useState(cwd);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [renameTarget, setRenameTarget] = useState<AdbFileEntry | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<AdbFileEntry[] | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [showTasks, setShowTasks] = useState(true);

  useEffect(() => {
    setAddressDraft(cwd);
  }, [cwd]);

  useEffect(() => {
    if (deviceId && useAndroidFilesStore.getState().selectedDeviceId !== deviceId) {
      void selectDevice(deviceId);
    }
  }, [deviceId]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Delete' && selectedPaths.size > 0) {
        const targets = entries.filter((x) => selectedPaths.has(x.path));
        if (targets.length) setDeleteTargets(targets);
      } else if (e.key === 'F2' && selectedPaths.size === 1) {
        const target = entries.find((x) => selectedPaths.has(x.path));
        if (target) setRenameTarget(target);
      } else if (e.key === 'F5') {
        e.preventDefault();
        void refresh();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
        e.preventDefault();
        setSelected(entries.map((x) => x.path));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [entries, selectedPaths.size, refresh, setSelected]);

  const breadcrumbs = useMemo(() => buildBreadcrumbs(cwd), [cwd]);
  const filteredEntries = useMemo(() => {
    if (!searchQuery.trim()) return entries;
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, searchQuery]);

  const handleAddressSubmit = useCallback(() => {
    setAddressEditing(false);
    if (addressDraft && addressDraft.startsWith('/') && addressDraft !== cwd) {
      void navigateTo(addressDraft);
    }
  }, [addressDraft, cwd, navigateTo]);

  const handleRowClick = useCallback((e: React.MouseEvent, entry: AdbFileEntry) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      toggleSelected(entry.path, true);
    } else {
      setSelected([entry.path]);
    }
  }, [toggleSelected, setSelected]);

  const handleRowDoubleClick = useCallback((entry: AdbFileEntry) => {
    if (entry.isDirectory) void navigateTo(entry.path);
  }, [navigateTo]);

  const handleRowContextMenu = useCallback((e: React.MouseEvent, entry: AdbFileEntry) => {
    e.preventDefault();
    if (!selectedPaths.has(entry.path)) setSelected([entry.path]);
    setContextMenu({ x: e.clientX, y: e.clientY, entry });
  }, [selectedPaths, setSelected]);

  const handleEmptyAreaContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, entry: null });
  }, []);

  const handleUpload = useCallback(async () => {
    const paths = await window.spalestudio.systemSelectFiles?.({ title: t('common.upload') });
    if (!paths || !paths.length) return;
    for (const p of paths) {
      const ok = await pushFromLocal(p);
      const name = p.split(/[\\/]/).pop() || p;
      if (ok) addToast('success', t('android.files.upload_done', { name }));
      else addToast('error', t('android.files.upload_failed', { name }));
    }
  }, [pushFromLocal, addToast, t]);

  const handleDownload = useCallback(async (entry: AdbFileEntry) => {
    if (entry.isDirectory) {
      addToast('warning', t('android.files.forbidden'));
      return;
    }
    const localPath = await window.spalestudio.systemSaveFile?.({
      title: t('common.download'),
      defaultName: entry.name,
    });
    if (!localPath) return;
    const ok = await pullToLocal(entry.path, localPath);
    if (ok) addToast('success', t('android.files.download_done', { name: entry.name }));
    else addToast('error', t('android.files.download_failed', { name: entry.name }));
  }, [pullToLocal, addToast, t]);

  const handleCopyPath = useCallback((path: string) => {
    copyPathToClipboard(path);
    addToast('success', t('common.copied'));
  }, [copyPathToClipboard, addToast, t]);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;
    for (const f of files) {
      const localPath = resolveFilePath(f);
      if (!localPath) {
        addToast('warning', t('android.files.upload_failed', { name: f.name }));
        continue;
      }
      const ok = await pushFromLocal(localPath);
      if (ok) addToast('success', t('android.files.upload_done', { name: f.name }));
      else addToast('error', t('android.files.upload_failed', { name: f.name }));
    }
  }, [pushFromLocal, addToast, t]);

  const selectedEntries = entries.filter((x) => selectedPaths.has(x.path));

  return (
    <div
      className={`afp-explorer ${isDragOver ? 'afp-explorer-drag-over' : ''}`}
      onDragEnter={(e) => { e.preventDefault(); setIsDragOver(true); }}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragOver(false);
      }}
      onDrop={handleDrop}
    >
      <div className="afp-toolbar">
        <button className="afp-icon-btn" onClick={goBack} disabled={!history.length} title={t('common.back')}>
          <ChevronLeft size={14} />
        </button>
        <button className="afp-icon-btn" onClick={goForward} disabled={!forwardStack.length} title={t('common.forward')}>
          <ChevronRight size={14} />
        </button>
        <button className="afp-icon-btn" onClick={goUp} title={t('common.up')}>
          <ArrowUp size={14} />
        </button>
        <button className="afp-icon-btn" onClick={() => refresh()} title={t('common.refresh')}>
          <RefreshCw size={14} className={loading ? 'spin' : ''} />
        </button>

        <div className="afp-address">
          {addressEditing ? (
            <input
              className="afp-address-input"
              value={addressDraft}
              autoFocus
              onChange={(e) => setAddressDraft(e.target.value)}
              onBlur={handleAddressSubmit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAddressSubmit();
                if (e.key === 'Escape') { setAddressDraft(cwd); setAddressEditing(false); }
              }}
              placeholder={t('android.files.address_placeholder')}
            />
          ) : (
            <div className="afp-breadcrumbs" onClick={() => setAddressEditing(true)}>
              {breadcrumbs.map((b, i) => (
                <React.Fragment key={b.path}>
                  {i > 0 && <span className="afp-breadcrumb-sep">/</span>}
                  <button
                    className={`afp-breadcrumb ${i === breadcrumbs.length - 1 ? 'current' : ''}`}
                    onClick={(e) => { e.stopPropagation(); if (b.path !== cwd) void navigateTo(b.path); }}
                  >
                    {i === 0 ? <HardDrive size={11} /> : b.label}
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}
        </div>

        <div className="afp-search">
          <Search size={12} />
          <input
            className="afp-search-input"
            placeholder={t('android.files.search_placeholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <button className="afp-toolbar-btn" onClick={handleUpload} title={t('common.upload')}>
          <Upload size={12} /> <span>{t('common.upload')}</span>
        </button>
        <button className="afp-toolbar-btn" onClick={() => setMkdirOpen(true)} title={t('common.new_folder')}>
          <FolderPlus size={12} /> <span>{t('common.new_folder')}</span>
        </button>

        <div className="afp-toolbar-sep" />

        <button className="afp-device-pill" onClick={onSwitchDevice} title={t('android.files.select_device')}>
          <Smartphone size={12} />
          <span className="afp-device-pill-name">{deviceName}</span>
        </button>
      </div>

      <div className="afp-body">
        <aside className="afp-sidebar">
          <div className="afp-sidebar-section">
            <div className="afp-sidebar-label"><Star size={11} /> {t('android.files.favorites')}</div>
            {FAVORITE_PATHS.map((f) => (
              <button
                key={f.id}
                className={`afp-sidebar-item ${cwd === f.path ? 'active' : ''}`}
                onClick={() => navigateTo(f.path)}
              >
                <Folder size={13} />
                <span>{t(f.labelKey)}</span>
              </button>
            ))}
          </div>

          {storageInfo && storageInfo.totalBytes > 0 && (
            <div className="afp-sidebar-storage">
              <div className="afp-sidebar-label"><HardDrive size={11} /> {t('android.files.storage')}</div>
              <div className="afp-storage-bar">
                <div
                  className="afp-storage-bar-fill"
                  style={{
                    width: `${Math.min(100, (storageInfo.usedBytes / storageInfo.totalBytes) * 100)}%`,
                  }}
                />
              </div>
              <div className="afp-storage-text">
                {formatBytes(storageInfo.freeBytes, t)} {t('android.files.free')} {formatBytes(storageInfo.totalBytes, t)}
              </div>
            </div>
          )}
        </aside>

        <main className="afp-main" onContextMenu={handleEmptyAreaContextMenu}>
          {loading ? (
            <div className="afp-skeleton-list">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="afp-skeleton-row" style={{ animationDelay: `${i * 60}ms` }} />
              ))}
            </div>
          ) : error === 'permission_denied' ? (
            <div className="afp-error-state">
              <Lock size={32} />
              <span className="afp-error-title">{t('android.files.permission_denied')}</span>
              <span className="afp-error-desc">{t('android.files.permission_denied_hint')}</span>
            </div>
          ) : error === 'not_found' ? (
            <div className="afp-error-state">
              <AlertTriangle size={32} />
              <span className="afp-error-title">{t('android.files.not_found')}</span>
              <span className="afp-error-desc">{errorMessage || ''}</span>
              <button className="afp-toolbar-btn" onClick={() => navigateTo('/sdcard')}>/sdcard</button>
            </div>
          ) : error === 'offline' ? (
            <div className="afp-error-state">
              <AlertTriangle size={32} />
              <span className="afp-error-title">{t('android.files.offline_title')}</span>
              <span className="afp-error-desc">{t('android.files.offline_hint')}</span>
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="afp-empty-state">
              <Folder size={36} strokeWidth={1.2} />
              <span className="afp-empty-state-title">{t('common.empty')}</span>
            </div>
          ) : (
            <div className="afp-list">
              <div className="afp-list-header">
                <div className="afp-col-name">{t('common.name')}</div>
                <div className="afp-col-size">{t('common.size')}</div>
                <div className="afp-col-modified">{t('common.modified')}</div>
              </div>
              {filteredEntries.map((entry) => {
                const isSelected = selectedPaths.has(entry.path);
                return (
                  <div
                    key={entry.path}
                    className={`afp-row ${isSelected ? 'selected' : ''} ${entry.isDirectory ? 'is-dir' : 'is-file'}`}
                    onClick={(e) => handleRowClick(e, entry)}
                    onDoubleClick={() => handleRowDoubleClick(entry)}
                    onContextMenu={(e) => handleRowContextMenu(e, entry)}
                  >
                    <div className="afp-col-name">
                      {fileIconFor(entry)}
                      <span className="afp-row-name">{entry.name}</span>
                      {entry.isSymlink && <span className="afp-row-link-tag">link</span>}
                    </div>
                    <div className="afp-col-size">
                      {entry.isDirectory ? '—' : formatBytes(entry.size, t)}
                    </div>
                    <div className="afp-col-modified">{entry.modifiedAt}</div>
                  </div>
                );
              })}
            </div>
          )}
        </main>
      </div>

      {tasks.length > 0 && showTasks && (
        <div className="afp-tasks">
          <div className="afp-tasks-head">
            <span>{t('android.files.transfer_panel')}</span>
            <button className="afp-icon-btn" onClick={() => setShowTasks(false)}>
              <X size={12} />
            </button>
          </div>
          <div className="afp-tasks-list">
            {tasks.slice(-6).map((task: TransferTask) => (
              <div key={task.id} className={`afp-task afp-task-${task.status}`}>
                {task.status === 'running' && <Loader size={11} className="spin" />}
                {task.kind === 'upload' && <Upload size={11} />}
                {task.kind === 'download' && <Download size={11} />}
                {task.kind === 'delete' && <Trash2 size={11} />}
                <span className="afp-task-name">{task.name}</span>
                <span className="afp-task-status">{task.status}</span>
                {task.status !== 'running' && (
                  <button className="afp-task-dismiss" onClick={() => dismissTask(task.id)}>
                    <X size={10} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="afp-statusbar">
        <span>
          {filteredEntries.length} {t('common.items')}
        </span>
        {selectedPaths.size > 0 && (
          <span className="afp-status-sel">
            {selectedPaths.size} {t('common.selected')}
          </span>
        )}
        <div style={{ flex: 1 }} />
        <span className="afp-status-path">{cwd}</span>
      </div>

      {isDragOver && (
        <div className="afp-drop-overlay">
          <Upload size={36} />
          <span>{t('android.files.upload_drop_hint', { path: cwd })}</span>
        </div>
      )}

      {contextMenu && (
        <div
          className="afp-ctx-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {contextMenu.entry ? (
            <>
              {contextMenu.entry.isDirectory && (
                <button onClick={() => { if (contextMenu.entry) void navigateTo(contextMenu.entry.path); setContextMenu(null); }}>
                  <Folder size={12} /> {t('common.open')}
                </button>
              )}
              {!contextMenu.entry.isDirectory && (
                <button onClick={() => { if (contextMenu.entry) handleDownload(contextMenu.entry); setContextMenu(null); }}>
                  <Download size={12} /> {t('common.download')}
                </button>
              )}
              <button onClick={() => { if (contextMenu.entry) handleCopyPath(contextMenu.entry.path); setContextMenu(null); }}>
                <Copy size={12} /> {t('common.copy_path')}
              </button>
              <button onClick={() => { setRenameTarget(contextMenu.entry); setContextMenu(null); }}>
                <Edit3 size={12} /> {t('common.rename')}
              </button>
              <button
                className="afp-ctx-danger"
                onClick={() => {
                  setDeleteTargets(selectedEntries.length > 0 ? selectedEntries : (contextMenu.entry ? [contextMenu.entry] : []));
                  setContextMenu(null);
                }}
              >
                <Trash2 size={12} /> {t('common.delete')}
              </button>
              <div className="afp-ctx-divider" />
              <button onClick={() => setContextMenu(null)}>
                <Info size={12} /> {t('common.properties')}
              </button>
            </>
          ) : (
            <>
              <button onClick={() => { handleUpload(); setContextMenu(null); }}>
                <Upload size={12} /> {t('common.upload')}
              </button>
              <button onClick={() => { setMkdirOpen(true); setContextMenu(null); }}>
                <FolderPlus size={12} /> {t('common.new_folder')}
              </button>
              <button onClick={() => { void refresh(); setContextMenu(null); }}>
                <RefreshCw size={12} /> {t('common.refresh')}
              </button>
              <div className="afp-ctx-divider" />
              <button onClick={() => { handleCopyPath(cwd); setContextMenu(null); }}>
                <Copy size={12} /> {t('common.copy_path')}
              </button>
            </>
          )}
        </div>
      )}

      {renameTarget && (
        <RenameModal
          entry={renameTarget}
          onCancel={() => setRenameTarget(null)}
          onConfirm={async (newName) => {
            const ok = await rename(renameTarget.path, newName);
            if (!ok) addToast('error', t('android.files.forbidden'));
            setRenameTarget(null);
          }}
        />
      )}
      {mkdirOpen && (
        <MkdirModal
          onCancel={() => setMkdirOpen(false)}
          onConfirm={async (name) => {
            const ok = await mkdir(name);
            if (!ok) addToast('error', t('android.files.forbidden'));
            setMkdirOpen(false);
          }}
        />
      )}
      {deleteTargets && deleteTargets.length > 0 && (
        <DeleteConfirmModal
          targets={deleteTargets}
          onCancel={() => setDeleteTargets(null)}
          onConfirm={async () => {
            const paths = deleteTargets.map((d) => d.path);
            await remove(paths);
            setDeleteTargets(null);
          }}
        />
      )}
    </div>
  );
};
