import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useState, useRef, useEffect } from 'react';
import {
  Play, Square, RotateCcw, Hammer, ChevronDown, Settings2,
  FolderOpen, FilePlus, FileCode, X, Plus,
} from 'lucide-react';
import { useRunnerStore } from '../../stores/runner-store';
import { useFileExplorerStore, type OpenFile } from '../../stores/file-explorer-store';
import { useDockStore } from '../../stores/dock-store';
import { useToastStore } from '../../stores/toast-store';
import { useSettingsStore } from '../../stores/settings-store';
import type { LaunchConfig } from '../../../shared/types';
import { FilePickerDialog } from '../common/FilePickerDialog';
import { getFileIcon } from '../files/file-icons';
import { pickFolder } from '../common/FolderPicker';

function extensionOf(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return dot > slash ? filePath.slice(dot).toLowerCase() : '';
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  return norm(a) === norm(b);
}


export const RunNoFileDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useSuppressNativeOverlay(true);
  const { setRootPath } = useFileExplorerStore();
  const dockStore = useDockStore();
  const [showCreate, setShowCreate] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [newFileExt, setNewFileExt] = useState('.cpp');

  const extensions = [
    { ext: '.cpp', label: 'C++' },
    { ext: '.c', label: 'C' },
    { ext: '.py', label: 'Python' },
    { ext: '.js', label: 'JavaScript' },
    { ext: '.ts', label: 'TypeScript' },
    { ext: '.java', label: 'Java' },
    { ext: '.go', label: 'Go' },
    { ext: '.rs', label: 'Rust' },
    { ext: '.cs', label: 'C#' },
    { ext: '.php', label: 'PHP' },
    { ext: '.html', label: 'HTML' },
  ];

  const handlePickedFile = async (filePath: string) => {
    setShowPicker(false);
    const parentDir = await window.spalestudio.fsGetParent(filePath);
    setRootPath(parentDir);
    dockStore.addExplorerTab();
    await useFileExplorerStore.getState().openFile(filePath);
    onClose();
  };

  const handleSelectFolder = async () => {
    const dirPath = await pickFolder({ title: 'Open a folder', confirmLabel: 'Open', key: 'openFolder' });
    if (dirPath) {
      setRootPath(dirPath);
      dockStore.addExplorerTab();
      onClose();
    }
  };

  const handleCreateFile = async () => {
    if (!newFileName.trim()) return;
    const fileName = newFileName.trim() + (newFileName.includes('.') ? '' : newFileExt);

    const { rootPath } = useFileExplorerStore.getState();
    let targetDir = rootPath;

    if (!targetDir) {
      const dirPath = await pickFolder({ title: 'Where the new file goes', key: 'newFileDir' });
      if (!dirPath) return;
      targetDir = dirPath;
      setRootPath(targetDir);
    }

    const result = await window.spalestudio.fsCreateFile(targetDir, fileName);
    if (result.success && result.path) {
      dockStore.addExplorerTab();
      await useFileExplorerStore.getState().openFile(result.path);
      onClose();
      return;
    }

    useToastStore.getState().addToast(
      'error',
      result.error
        ? `Could not create ${fileName}: ${result.error}`
        : `Could not create ${fileName} in ${targetDir}. If this folder is not trusted yet, open it in the Explorer and choose Trust.`,
    );
  };

  return (
    <>
      <style>{RUN_DIALOG_STYLES}</style>
      <div className="rnd-overlay" onClick={onClose}>
        <div className="rnd-dialog" onClick={(e) => e.stopPropagation()}>
          <div className="rnd-header">
            <span className="rnd-title">No file open</span>
            <button className="rnd-close" onClick={onClose}><X size={14} /></button>
          </div>

          {!showCreate ? (
            <div className="rnd-body">
              <p className="rnd-desc">Select a file to run, or create a new one.</p>

              <button className="rnd-option" onClick={() => setShowPicker(true)}>
                <FolderOpen size={18} />
                <div>
                  <div className="rnd-option-title">Open File</div>
                  <div className="rnd-option-desc">Browse and select an existing file</div>
                </div>
              </button>

              <button className="rnd-option" onClick={handleSelectFolder}>
                <FolderOpen size={18} />
                <div>
                  <div className="rnd-option-title">Open Folder</div>
                  <div className="rnd-option-desc">Open a project folder in Explorer</div>
                </div>
              </button>

              <button className="rnd-option" onClick={() => setShowCreate(true)}>
                <FilePlus size={18} />
                <div>
                  <div className="rnd-option-title">Create New File</div>
                  <div className="rnd-option-desc">Create a new file and start coding</div>
                </div>
              </button>
            </div>
          ) : (
            <div className="rnd-body">
              <p className="rnd-desc">Create a new file</p>

              <div className="rnd-create-row">
                <input
                  className="rnd-input"
                  placeholder="File name (e.g. main)"
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') handleCreateFile(); }}
                />
                <select
                  className="rnd-select"
                  value={newFileExt}
                  onChange={(e) => setNewFileExt(e.target.value)}
                >
                  {extensions.map((e) => (
                    <option key={e.ext} value={e.ext}>{e.label} ({e.ext})</option>
                  ))}
                </select>
              </div>

              <div className="rnd-actions">
                <button className="rnd-btn rnd-btn-primary" onClick={handleCreateFile} disabled={!newFileName.trim()}>
                  Create & Open
                </button>
                <button className="rnd-btn rnd-btn-secondary" onClick={() => setShowCreate(false)}>
                  Back
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {showPicker && (
        <FilePickerDialog
          title="Open a file"
          hint="Its folder becomes the project, so the Explorer opens alongside it."
          confirmLabel="Open"
          onPick={(filePath) => void handlePickedFile(filePath)}
          onClose={() => setShowPicker(false)}
        />
      )}
    </>
  );
};


interface RunToolbarProps {
  files?: OpenFile[];
  activePath?: string | null;
}

export const RunToolbar: React.FC<RunToolbarProps> = ({ files, activePath }) => {
  const {
    tasks, activeTaskId, launchConfigs, activeConfigId,
    setActiveConfig, runActiveFile, runConfig, buildActiveFile,
    stopTask, restartTask,
  } = useRunnerStore();
  const { activeFilePath: globalActive, rootPath, openFiles: allOpen } = useFileExplorerStore();
  const openFiles = files ?? allOpen;
  const activeFilePath = activePath ?? globalActive;

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [showNoFileDialog, setShowNoFileDialog] = useState(false);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const dropRef = useRef<HTMLDivElement>(null);

  const [runnableExts, setRunnableExts] = useState<string[]>([]);
  useEffect(() => {
    window.spalestudio.runnerRunnableExtensions()
      .then(setRunnableExts)
      .catch(() => { });
  }, []);

  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const runTargets = settings.runTargets ?? [];

  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    if (!runTargets.length) return;
    const store = useRunnerStore.getState();
    for (const t of runTargets) {
      if (!store.launchConfigs.some((c) => c.id === t.id)) store.addConfig(t);
    }
  }, [runTargets]);

  const activeTask = tasks.find((t) => t.id === activeTaskId);
  const isRunning = activeTask?.status === 'running';
  const selectedConfig = launchConfigs.find((c) => c.id === activeConfigId);

  const activeConfig = selectedConfig
    && (!files || !selectedConfig.filePath
      || openFiles.some((f) => samePath(f.path, selectedConfig.filePath!)))
    ? selectedConfig
    : undefined;
  const effectiveConfigId = activeConfig ? activeConfigId : null;

  const openRunnable = openFiles.filter(
    (f) => runnableExts.includes(extensionOf(f.path))
      && !launchConfigs.some(
        (c) => (c.id ?? '').startsWith('target_') && c.filePath && samePath(c.filePath, f.path),
      ),
  );

  const listedConfigs = launchConfigs.filter((c) => !(c.id ?? '').startsWith('file_'));

  const openRows = openRunnable.map((f) => ({
    path: f.path, name: f.name, extension: f.extension, open: true,
  }));

  if (
    activeConfig?.filePath
    && (activeConfig.id ?? '').startsWith('file_')
    && !openRows.some((r) => samePath(r.path, activeConfig.filePath as string))
  ) {
    openRows.push({
      path: activeConfig.filePath,
      name: activeConfig.name,
      extension: extensionOf(activeConfig.filePath),
      open: false,
    });
  }

  useEffect(() => {
    if (!dropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (dropRef.current && !dropRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [dropdownOpen]);

  const handleRun = () => {
    if (isRunning && activeTaskId) {
      stopTask(activeTaskId);
      return;
    }

    if (effectiveConfigId) {
      runConfig(effectiveConfigId);
    } else if (activeFilePath) {
      runActiveFile(activeFilePath, rootPath || '.');
    } else {
      setShowNoFileDialog(true);
    }
  };

  const handleBuild = () => {
    if (activeFilePath) {
      buildActiveFile(activeFilePath, rootPath || '.');
    } else {
      setShowNoFileDialog(true);
    }
  };

  const handleRestart = () => {
    if (activeTaskId) {
      restartTask(activeTaskId);
    }
  };

  const handlePick = (id: string | null) => {
    setActiveConfig(id);
    setDropdownOpen(false);
    if (id) { void runConfig(id); return; }
    if (activeFilePath) { void runActiveFile(activeFilePath, rootPath || '.'); }
    else setShowNoFileDialog(true);
  };

  const runOpenFile = async (filePath: string) => {
    setDropdownOpen(false);

    const existing = launchConfigs.find((c) => c.filePath && samePath(c.filePath, filePath));
    if (existing) {
      setActiveConfig(existing.id);
      void runConfig(existing.id);
      return;
    }

    const resolved = await window.spalestudio.runnerResolveRun(filePath, undefined);
    if (!resolved) {
      addTargetToast(`SpaleStudio does not know how to run ${filePath.split(/[/\\]/).pop()}.`);
      return;
    }
    const target: LaunchConfig = {
      id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: filePath.split(/[/\\]/).pop() || 'file',
      type: 'run',
      language: resolved.language,
      command: resolved.command,
      cwd: resolved.cwd,
      filePath,
    };
    useRunnerStore.getState().addConfig(target);
    setActiveConfig(target.id);
    void runConfig(target.id);
  };

  const addFileTarget = async (filePath: string) => {
    const resolved = await window.spalestudio.runnerResolveRun(filePath, undefined);
    if (!resolved) {
      addTargetToast(`SpaleStudio does not know how to run ${filePath.split(/[/\\]/).pop()}.`);
      return;
    }
    const target: LaunchConfig = {
      id: `target_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: filePath.split(/[/\\]/).pop() || 'file',
      type: 'run',
      language: resolved.language,
      command: resolved.command,
      cwd: resolved.cwd,
      filePath,
    };
    await updateSettings({ runTargets: [...runTargets, target] });
    useRunnerStore.getState().addConfig(target);
  };

  const addCommandTarget = async () => {
    const text = draft.trim();
    setDraft('');
    setTyping(false);
    if (!text) return;
    const target: LaunchConfig = {
      id: `target_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: text.length > 28 ? `${text.slice(0, 28)}…` : text,
      type: 'custom',
      command: text,
      cwd: rootPath || undefined,
    };
    await updateSettings({ runTargets: [...runTargets, target] });
    useRunnerStore.getState().addConfig(target);
  };

  const removeTarget = async (id: string) => {
    await updateSettings({ runTargets: runTargets.filter((t) => t.id !== id) });
    useRunnerStore.getState().removeConfig(id);
    if (activeConfigId === id) setActiveConfig(null);
  };

  const addTargetToast = (message: string) => useToastStore.getState().addToast('error', message);

  const runLabel = activeConfig?.name || (activeFilePath ? activeFilePath.split(/[/\\]/).pop() : 'Run');

  return (
    <>
      <style>{RUN_TOOLBAR_STYLES}</style>
      <div className="run-toolbar">
        <div className="run-toolbar-selector" ref={dropRef}>
          <button
            className="run-toolbar-config-btn"
            onClick={() => setDropdownOpen(!dropdownOpen)}
            title="Select run configuration"
          >
            <span className="run-toolbar-config-label">{runLabel}</span>
            <ChevronDown size={12} />
          </button>

          {dropdownOpen && (
            <div className="run-toolbar-dropdown">
              <button
                className={`run-toolbar-dropdown-item ${!activeConfigId ? 'active' : ''}`}
                onClick={() => handlePick(null)}
              >
                Run Active File
                {activeFilePath && (
                  <span className="run-toolbar-dropdown-hint">
                    {activeFilePath.split(/[/\\]/).pop()}
                  </span>
                )}
              </button>

              {openRows.length > 0 && (
                <>
                  <div className="run-toolbar-dropdown-divider" />
                  <div className="run-toolbar-dropdown-section">Open files</div>
                  {openRows.map((f) => {
                    const icon = getFileIcon(f.name, f.extension);
                    const chosen = !!activeConfig?.filePath && samePath(activeConfig.filePath, f.path);
                    return (
                      <button
                        key={f.path}
                        className={`run-toolbar-dropdown-item ${chosen ? 'active' : ''}`}
                        onClick={() => void runOpenFile(f.path)}
                        title={f.path}
                      >
                        <span className="run-toolbar-dropdown-glyph" style={{ color: icon.color }}>
                          <FileCode size={12} />
                        </span>
                        <span className="run-toolbar-dropdown-name">{f.name}</span>
                        {!f.open && <span className="run-toolbar-dropdown-hint">closed</span>}
                        {f.open && f.path === activeFilePath && (
                          <span className="run-toolbar-dropdown-hint">in the editor</span>
                        )}
                      </button>
                    );
                  })}
                </>
              )}

              {listedConfigs.length > 0 && (
                <>
                  <div className="run-toolbar-dropdown-divider" />
                  <div className="run-toolbar-dropdown-section">Targets</div>
                </>
              )}
              {listedConfigs.map((c) => {
                const mine = runTargets.some((t) => t.id === c.id);
                return (
                  <div key={c.id} className="run-toolbar-dropdown-row">
                    <button
                      className={`run-toolbar-dropdown-item ${activeConfigId === c.id ? 'active' : ''}`}
                      onClick={() => handlePick(c.id)}
                    >
                      <span className="run-toolbar-dropdown-type">{c.type}</span>
                      {c.name}
                    </button>
                    {mine && (
                      <button
                        className="run-toolbar-dropdown-remove"
                        onClick={(e) => { e.stopPropagation(); void removeTarget(c.id); }}
                        title={`Remove ${c.name}`}
                        aria-label={`Remove ${c.name}`}
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                );
              })}

              <div className="run-toolbar-dropdown-divider" />

              <button
                className="run-toolbar-dropdown-add"
                onClick={() => { setDropdownOpen(false); setShowFilePicker(true); }}
              >
                <FilePlus size={12} />
                Add a file
              </button>

              {typing ? (
                <input
                  className="run-toolbar-dropdown-input"
                  autoFocus
                  value={draft}
                  placeholder="npm run build"
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); void addCommandTarget(); }
                    if (e.key === 'Escape') { e.preventDefault(); setDraft(''); setTyping(false); }
                  }}
                  onBlur={() => { setDraft(''); setTyping(false); }}
                />
              ) : (
                <button className="run-toolbar-dropdown-add" onClick={() => setTyping(true)}>
                  <Plus size={12} />
                  Add a command
                </button>
              )}
            </div>
          )}
        </div>

        <button
          className={`run-toolbar-btn ${isRunning ? 'run-toolbar-btn-stop' : 'run-toolbar-btn-run'}`}
          onClick={handleRun}
          title={isRunning ? 'Stop (Ctrl+Shift+F5)' : 'Run (F5)'}
        >
          {isRunning ? <Square size={14} /> : <Play size={14} />}
        </button>

        <button
          className="run-toolbar-btn"
          onClick={handleRestart}
          disabled={!activeTaskId}
          title="Restart (Ctrl+Shift+F5)"
        >
          <RotateCcw size={14} />
        </button>

        <button
          className="run-toolbar-btn run-toolbar-btn-build"
          onClick={handleBuild}
          title={`Build (${settings.shortcuts.find((x) => x.id === 'buildActiveFile')?.keys ?? 'Ctrl+Alt+B'})`}
        >
          <Hammer size={14} />
        </button>

        {activeTask && (
          <span className={`run-toolbar-status run-toolbar-status-${activeTask.status}`}>
            {activeTask.status === 'running' && 'Running...'}
            {activeTask.status === 'success' && 'Done'}
            {activeTask.status === 'failed' && 'Failed'}
            {activeTask.status === 'stopped' && 'Stopped'}
          </span>
        )}
      </div>

      {showNoFileDialog && (
        <RunNoFileDialog onClose={() => setShowNoFileDialog(false)} />
      )}

      {showFilePicker && (
        <FilePickerDialog
          title="Add a file to run"
          hint="It stays in this menu until you remove it."
          confirmLabel="Add"
          accept={runnableExts}
          initialPath={rootPath}
          onPick={(filePath) => { setShowFilePicker(false); void addFileTarget(filePath); }}
          onClose={() => setShowFilePicker(false)}
        />
      )}
    </>
  );
};


const RUN_TOOLBAR_STYLES = `
.run-toolbar-btn {
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    opacity var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.run-toolbar-btn:active:not(:disabled) {
  transform: scale(0.97);
  transition-duration: var(--dur-instant);
}

.run-toolbar-btn-run {
  color: var(--success);
}

.run-toolbar-btn-run:hover:not(:disabled) {
  color: var(--success);
  background: var(--success-subtle);
}

.run-toolbar-btn-stop {
  color: var(--danger);
}

.run-toolbar-btn-stop:hover:not(:disabled) {
  color: var(--danger);
  background: var(--danger-subtle);
}

.run-toolbar-btn-build:hover:not(:disabled) {
  color: var(--text-accent);
  background: var(--accent-muted);
}

.run-toolbar-status {
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.run-toolbar-status-running {
  color: var(--success);
  background: var(--success-subtle);
  animation: spv-breathe 2s var(--ease-io) infinite;
}

.run-toolbar-status-success {
  color: var(--success);
  background: var(--success-subtle);
}

.run-toolbar-status-failed {
  color: var(--danger);
  background: var(--danger-subtle);
}

.run-toolbar-status-stopped {
  color: var(--text-tertiary);
  background: var(--bg-hover);
}

@media (prefers-reduced-motion: reduce) {
  .run-toolbar-status-running { animation: none; }
}
`;


const RUN_DIALOG_STYLES = `
.rnd-overlay {
  position: fixed;
  inset: 0;
  background: var(--bg-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
  backdrop-filter: blur(6px) saturate(80%);
  -webkit-backdrop-filter: blur(6px) saturate(80%);
  animation: spv-fade-in var(--dur-quick) var(--ease-out) both;
}

.rnd-dialog {
  background: var(--modal-bg);
  border: 1px solid var(--modal-border);
  border-radius: var(--radius-xl);
  width: 400px;
  max-width: 90vw;
  box-shadow: var(--shadow-xl);
  animation: spv-modal-in var(--dur-normal) var(--ease-out) both;
  overflow: hidden;
}

.rnd-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px 12px;
  border-bottom: 1px solid var(--border-secondary);
}

.rnd-title {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  color: var(--text-primary);
}

.rnd-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.rnd-close:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.rnd-close:active {
  transform: scale(0.92);
  transition-duration: var(--dur-instant);
}

.rnd-body {
  padding: 16px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rnd-desc {
  font-size: var(--text-base);
  color: var(--text-secondary);
  margin: 0 0 4px;
}

.rnd-option {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
  background: var(--bg-hover);
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.rnd-option:hover {
  border-color: var(--border-focus);
  background: var(--accent-muted);
}

.rnd-option:active {
  transform: scale(0.97);
  transition-duration: var(--dur-instant);
}

.rnd-option svg {
  color: var(--text-accent);
  flex-shrink: 0;
}

.rnd-option-title {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
}

.rnd-option-desc {
  font-size: var(--text-xs);
  color: var(--text-tertiary);
  margin-top: 2px;
}

.rnd-create-row {
  display: flex;
  gap: 8px;
}

.rnd-input {
  flex: 1;
  padding: 10px 12px;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  background: var(--input-bg);
  color: var(--input-text);
  font-size: var(--text-base);
  font-family: inherit;
  transition:
    border-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);
}

.rnd-input::placeholder {
  color: var(--input-placeholder);
}

.rnd-input:hover {
  border-color: var(--border-strong);
}

.rnd-input:focus {
  border-color: var(--input-focus-border);
  box-shadow: 0 0 0 3px rgba(var(--brass-rgb), 0.16);
}

.rnd-select {
  padding: 10px 12px;
  border: 1px solid var(--input-border);
  border-radius: var(--radius-md);
  background: var(--input-bg);
  color: var(--input-text);
  font-size: var(--text-base);
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out);
}

.rnd-select:hover {
  border-color: var(--border-strong);
}

.rnd-select:focus {
  border-color: var(--input-focus-border);
  box-shadow: 0 0 0 3px rgba(var(--brass-rgb), 0.16);
}

.rnd-select option {
  background: var(--bg-secondary);
  color: var(--text-primary);
}

.rnd-actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.rnd-btn {
  padding: 9px 18px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.rnd-btn:active:not(:disabled) {
  transform: scale(0.97);
  transition-duration: var(--dur-instant);
}

.rnd-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.rnd-btn-primary {
  background: linear-gradient(180deg, var(--brass-300), var(--brass-500));
  border-color: var(--brass-600);
  color: var(--text-on-accent);
  font-weight: var(--weight-semibold);
}

.rnd-btn-primary:hover:not(:disabled) {
  background: linear-gradient(180deg, var(--brass-200), var(--brass-400));
  border-color: var(--brass-500);
  box-shadow: 0 2px 8px -1px rgba(var(--brass-rgb), 0.4);
}

.rnd-btn-secondary {
  background: var(--btn-secondary-bg);
  color: var(--btn-secondary-text);
  border-color: var(--border-secondary);
}

.rnd-btn-secondary:hover {
  background: var(--btn-secondary-hover);
  border-color: var(--border-primary);
}
`;
