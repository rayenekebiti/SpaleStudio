import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Archive, File, Folder, FolderOpen, Download, ChevronRight, ChevronDown,
  Package, FileText, Image, FileCode, Music, Film, Plus, Disc,
} from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import { pickFolder } from '../common/FolderPicker';
import { archivePreviews } from '../../lib/archive-previews';
import { extractZipPreview, safeEntryPath } from '../../lib/archive-preview-cache';
import type { ArchiveEntry } from '../../lib/archive-preview-cache';


interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  compressed: number;
  modified: string;
  children: TreeNode[];
}

interface ZipViewerProps {
  content: string;
  filePath: string;
  fileSize: number;
  modifiedAt: number;
}


function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function getExt(name: string): string {
  return (name.split('.').pop() || '').toLowerCase();
}

function getFileIcon(name: string) {
  const ext = getExt(name);
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext)) return <Image size={14} />;
  if (['mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(ext)) return <Music size={14} />;
  if (['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(ext)) return <Film size={14} />;
  if (['js', 'ts', 'jsx', 'tsx', 'py', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'cs', 'rb', 'php'].includes(ext)) return <FileCode size={14} />;
  if (['txt', 'md', 'json', 'xml', 'yaml', 'yml', 'csv', 'log'].includes(ext)) return <FileText size={14} />;
  if (['iso', 'img', 'bin'].includes(ext)) return <Disc size={14} />;
  return <File size={14} />;
}

function getArchiveLabel(filePath: string): string {
  const ext = getExt(filePath);
  const labels: Record<string, string> = {
    zip: 'ZIP Archive', '7z': '7-Zip Archive', rar: 'RAR Archive',
    tar: 'TAR Archive', gz: 'GZip Archive', bz2: 'BZip2 Archive',
    xz: 'XZ Archive', iso: 'ISO Disc Image', cab: 'Cabinet Archive',
    tgz: 'TAR.GZ Archive',
  };
  return labels[ext] || 'Archive';
}

function isZipFormat(filePath: string): boolean {
  return getExt(filePath) === 'zip';
}

function buildTree(entries: ArchiveEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const map = new Map<string, TreeNode>();

  const sorted = [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.path.localeCompare(b.path);
  });

  for (const entry of sorted) {
    const parts = entry.path.split('/').filter(Boolean);
    let currentChildren = root;
    let currentPath = '';

    for (let i = 0; i < parts.length; i++) {
      currentPath += (currentPath ? '/' : '') + parts[i];
      const isLast = i === parts.length - 1;

      let existing = map.get(currentPath);
      if (!existing) {
        existing = {
          name: parts[i],
          path: currentPath,
          isDir: isLast ? entry.isDir : true,
          size: isLast ? entry.size : 0,
          compressed: isLast ? entry.compressed : 0,
          modified: isLast ? entry.modified : '',
          children: [],
        };
        map.set(currentPath, existing);
        currentChildren.push(existing);
      }
      currentChildren = existing.children;
    }
  }
  return root;
}


const TreeItem: React.FC<{
  node: TreeNode;
  depth: number;
  selectedPath: string | null;
  expandedPaths: Set<string>;
  onToggle: (path: string) => void;
  onSelect: (node: TreeNode) => void;
}> = ({ node, depth, selectedPath, expandedPaths, onToggle, onSelect }) => {
  const isExpanded = expandedPaths.has(node.path);
  const isSelected = selectedPath === node.path;

  return (
    <>
      <div
        className={`zv-tree-item rail ${isSelected ? 'zv-tree-item--selected is-active' : ''}`}
        style={{ paddingLeft: 12 + depth * 18 }}
        onClick={() => {
          if (node.isDir) onToggle(node.path);
          onSelect(node);
        }}
      >
        {node.isDir ? (
          <>
            <span className="zv-tree-chevron">
              {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </span>
            {isExpanded ? <FolderOpen size={14} className="zv-icon-folder" /> : <Folder size={14} className="zv-icon-folder" />}
          </>
        ) : (
          <>
            <span className="zv-tree-chevron" />
            {getFileIcon(node.name)}
          </>
        )}
        <span className="zv-tree-name">{node.name}</span>
        {!node.isDir && node.size > 0 && (
          <span className="zv-tree-size">{formatSize(node.size)}</span>
        )}
      </div>
      {node.isDir && isExpanded && node.children.map((child) => (
        <TreeItem
          key={child.path}
          node={child}
          depth={depth + 1}
          selectedPath={selectedPath}
          expandedPaths={expandedPaths}
          onToggle={onToggle}
          onSelect={onSelect}
        />
      ))}
    </>
  );
};


export const ZipViewer: React.FC<ZipViewerProps> = ({ content, filePath, fileSize, modifiedAt }) => {
  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [selectedNode, setSelectedNode] = useState<TreeNode | null>(null);
  const [extracting, setExtracting] = useState(false);
  const { addToast } = useToastStore();

  const fileName = filePath.split(/[/\\]/).pop() || 'archive';
  const archiveLabel = getArchiveLabel(filePath);
  const useJsZip = isZipFormat(filePath);

  const preview = useCallback(() => archivePreviews.get({ path: filePath, content, modifiedAt }), [filePath, content, modifiedAt]);

  useEffect(() => {
    let current = true;
    const loadArchive = async () => {
      setLoading(true);
      setError(null);
      setSelectedNode(null);
      try {
        const { entries: items } = await preview();
        if (!current) return;

        setEntries(items);

        const firstLevel = new Set<string>();
        for (const item of items) {
          const parts = item.path.split('/').filter(Boolean);
          if (parts.length === 1 && item.isDir) firstLevel.add(item.path);
        }
        if (firstLevel.size <= 2) {
          for (const item of items) {
            const parts = item.path.split('/').filter(Boolean);
            if (parts.length <= 2 && item.isDir) firstLevel.add(item.path);
          }
        }
        setExpandedPaths(firstLevel);
      } catch (err: any) {
        if (current) setError(err.message || 'Failed to read archive');
      }
      if (current) setLoading(false);
    };
    void loadArchive();
    return () => { current = false; };
  }, [preview]);

  const tree = useMemo(() => buildTree(entries), [entries]);
  const totalFiles = entries.filter(e => !e.isDir).length;
  const totalDirs = entries.filter(e => e.isDir).length;
  const totalSize = entries.reduce((sum, e) => sum + e.size, 0);

  const handleToggle = useCallback((path: string) => {
    setExpandedPaths(prev => {
      const next = new Set(prev);
      next.has(path) ? next.delete(path) : next.add(path);
      return next;
    });
  }, []);

  const handleSelect = useCallback((node: TreeNode) => {
    setSelectedNode(node);
  }, []);

  const handleExtractAll = useCallback(async () => {
    const destDir = await pickFolder({ title: 'Extract everything to', confirmLabel: 'Extract here', key: 'extractTo' });
    if (!destDir) return;

    setExtracting(true);
    try {
      if (useJsZip) {
        const archive = await preview();
        await extractZipPreview(filePath, archive, destDir, null, window.spalestudio);
      } else {
        const result = await window.spalestudio.archiveExtractAll(filePath, destDir);
        if (!result.success) {
          addToast('error', result.error || 'Extraction failed');
          setExtracting(false);
          return;
        }
      }
      addToast('success', `Extracted to ${destDir}`);
      window.spalestudio.fsReveal(destDir);
    } catch (err: any) {
      addToast('error', `Extract failed: ${err.message}`);
    }
    setExtracting(false);
  }, [useJsZip, preview, filePath, addToast]);

  const handleExtractFile = useCallback(async (entryPath: string) => {
    const destDir = await pickFolder({ title: 'Extract this file to', confirmLabel: 'Extract here', key: 'extractTo' });
    if (!destDir) return;

    try {
      if (useJsZip) {
        const archive = await preview();
        const name = safeEntryPath(entryPath).split('/').pop()!;
        await extractZipPreview(filePath, archive, destDir, entryPath, window.spalestudio);
        addToast('success', `Extracted ${name}`);
        window.spalestudio.fsReveal(destDir + '/' + name);
      } else {
        const result = await window.spalestudio.archiveExtractFile(filePath, entryPath, destDir);
        if (result.success) {
          addToast('success', `Extracted ${entryPath.split('/').pop()}`);
          window.spalestudio.fsReveal(result.outputPath || destDir);
        } else {
          addToast('error', result.error || 'Extraction failed');
        }
      }
    } catch (err: any) {
      addToast('error', `Extract failed: ${err.message}`);
    }
  }, [useJsZip, preview, filePath, addToast]);

  const handleExpandAll = useCallback(() => {
    const all = new Set<string>();
    entries.forEach(e => { if (e.isDir) all.add(e.path); });
    setExpandedPaths(all);
  }, [entries]);

  const handleCollapseAll = useCallback(() => setExpandedPaths(new Set()), []);


  if (loading) {
    return (
      <>
        <style>{ZIP_VIEWER_STYLES}</style>
        <div className="zv-loading">
          <Archive size={32} className="zv-loading-icon" />
          <span>Reading archive...</span>
        </div>
      </>
    );
  }

  if (error) {
    return (
      <>
        <style>{ZIP_VIEWER_STYLES}</style>
        <div className="zv-error">
          <Archive size={32} />
          <span>Failed to read archive</span>
          <span className="zv-error-detail">{error}</span>
        </div>
      </>
    );
  }

  return (
    <>
      <style>{ZIP_VIEWER_STYLES}</style>
      <div className="zv-root">
        <div className="zv-toolbar">
          <div className="zv-toolbar-info">
            {getExt(filePath) === 'iso' ? <Disc size={16} /> : <Package size={16} />}
            <div className="zv-toolbar-text">
              <span className="zv-toolbar-name">{fileName}</span>
              <span className="zv-toolbar-type">{archiveLabel}</span>
            </div>
            <span className="zv-toolbar-meta">
              {totalFiles} files, {totalDirs} folders — {formatSize(totalSize)}
            </span>
          </div>
          <div className="zv-toolbar-actions">
            <button className="zv-btn zv-btn-ghost" onClick={handleExpandAll} title="Expand All">
              <FolderOpen size={14} />
            </button>
            <button className="zv-btn zv-btn-ghost" onClick={handleCollapseAll} title="Collapse All">
              <Folder size={14} />
            </button>
            <button
              className="zv-btn zv-btn-primary"
              onClick={handleExtractAll}
              disabled={extracting}
            >
              <Download size={14} />
              {extracting ? 'Extracting...' : 'Extract All'}
            </button>
          </div>
        </div>

        <div className="zv-content">
          <div className="zv-tree">
            {tree.length === 0 ? (
              <div className="zv-empty empty">
                <div className="empty-icon"><Package size={20} /></div>
                <div className="empty-title">Nothing packed in here</div>
                <div className="empty-desc">
                  This archive has no entries. Open a different one to browse its contents.
                </div>
              </div>
            ) : (
              tree.map((node) => (
                <TreeItem
                  key={node.path}
                  node={node}
                  depth={0}
                  selectedPath={selectedNode?.path || null}
                  expandedPaths={expandedPaths}
                  onToggle={handleToggle}
                  onSelect={handleSelect}
                />
              ))
            )}
          </div>

          {selectedNode && (
            <div className="zv-detail">
              <div className="zv-detail-header">
                {selectedNode.isDir ? <Folder size={20} /> : getFileIcon(selectedNode.name)}
                <span className="zv-detail-name">{selectedNode.name}</span>
              </div>
              <div className="zv-detail-info">
                <div className="zv-detail-row">
                  <span className="zv-detail-label">Path</span>
                  <span className="zv-detail-value">{selectedNode.path}</span>
                </div>
                <div className="zv-detail-row">
                  <span className="zv-detail-label">Type</span>
                  <span className="zv-detail-value">{selectedNode.isDir ? 'Folder' : getExt(selectedNode.name).toUpperCase() || 'File'}</span>
                </div>
                {!selectedNode.isDir && (
                  <>
                    <div className="zv-detail-row">
                      <span className="zv-detail-label">Size</span>
                      <span className="zv-detail-value">{formatSize(selectedNode.size)}</span>
                    </div>
                    {selectedNode.compressed > 0 && (
                      <div className="zv-detail-row">
                        <span className="zv-detail-label">Compressed</span>
                        <span className="zv-detail-value">{formatSize(selectedNode.compressed)}</span>
                      </div>
                    )}
                    {selectedNode.size > 0 && selectedNode.compressed > 0 && (
                      <div className="zv-detail-row">
                        <span className="zv-detail-label">Ratio</span>
                        <span className="zv-detail-value">
                          {Math.round((1 - selectedNode.compressed / selectedNode.size) * 100)}%
                        </span>
                      </div>
                    )}
                  </>
                )}
                {selectedNode.modified && (
                  <div className="zv-detail-row">
                    <span className="zv-detail-label">Modified</span>
                    <span className="zv-detail-value">
                      {new Date(selectedNode.modified).toLocaleDateString()}
                    </span>
                  </div>
                )}
              </div>
              {!selectedNode.isDir && (
                <button
                  className="zv-btn zv-btn-primary zv-detail-extract"
                  onClick={() => handleExtractFile(selectedNode.path)}
                >
                  <Download size={14} />
                  Extract File
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
};


const ZIP_VIEWER_STYLES = `
.zv-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: inherit;
}

.zv-loading, .zv-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 100%;
  color: var(--text-secondary);
  font-size: var(--text-md);
  animation: spv-fade-in var(--dur-quick) var(--ease-out) both;
}

.zv-error > svg { color: var(--danger); }

.zv-loading-icon {
  animation: spv-spin 1.5s linear infinite;
}

.zv-error-detail {
  font-size: var(--text-sm);
  color: var(--text-quaternary);
}

.zv-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-secondary);
  gap: 12px;
  flex-shrink: 0;
}

.zv-toolbar-info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.zv-toolbar-info > svg {
  color: var(--text-accent);
  flex-shrink: 0;
}

.zv-toolbar-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.zv-toolbar-name {
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.zv-toolbar-type {
  font-size: var(--text-xs);
  color: var(--text-tertiary);
}

.zv-toolbar-meta {
  font-size: var(--text-sm);
  color: var(--text-tertiary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.zv-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.zv-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.zv-btn:active:not(:disabled) {
  transform: scale(0.97);
  transition-duration: var(--dur-instant);
}

.zv-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.zv-btn-primary {
  background: linear-gradient(180deg, var(--brass-300), var(--brass-500));
  border-color: var(--brass-600);
  color: var(--text-on-accent);
  font-weight: var(--weight-semibold);
}

.zv-btn-primary:hover:not(:disabled) {
  background: linear-gradient(180deg, var(--brass-200), var(--brass-400));
  border-color: var(--brass-500);
  box-shadow: 0 2px 8px -1px rgba(var(--brass-rgb), 0.4);
}

.zv-btn-ghost {
  background: transparent;
  color: var(--text-tertiary);
  padding: 6px 8px;
}

.zv-btn-ghost:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.zv-content {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.zv-tree {
  flex: 1;
  overflow-y: auto;
  padding: 4px 0;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar-thumb) transparent;
}

.zv-tree::-webkit-scrollbar { width: 6px; }
.zv-tree::-webkit-scrollbar-track { background: var(--scrollbar-track); }
.zv-tree::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: var(--radius-xs); }

.zv-empty {
  height: 100%;
}

.zv-tree-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  cursor: pointer;
  font-size: var(--text-base);
  color: var(--text-secondary);
  user-select: none;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.zv-tree-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.zv-tree-item--selected {
  background: var(--bg-active);
  color: var(--text-primary);
}

.zv-tree-item--selected:hover {
  background: var(--bg-selected);
}

.zv-tree-chevron {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  flex-shrink: 0;
  color: var(--text-quaternary);
}

.zv-icon-folder {
  color: var(--yellow);
}

.zv-tree-name {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.zv-tree-size {
  font-size: var(--text-xs);
  color: var(--text-quaternary);
  margin-left: auto;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.zv-detail {
  width: 260px;
  flex-shrink: 0;
  border-left: 1px solid var(--border-secondary);
  padding: 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
  animation: spv-slide-left var(--dur-normal) var(--ease-out) both;
}

.zv-detail-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

.zv-detail-header > svg {
  color: var(--text-accent);
  flex-shrink: 0;
}

.zv-detail-name {
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  word-break: break-all;
}

.zv-detail-info {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.zv-detail-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}

.zv-detail-label {
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  letter-spacing: var(--track-caps);
  color: var(--text-quaternary);
  flex-shrink: 0;
}

.zv-detail-value {
  font-size: var(--text-sm);
  color: var(--text-primary);
  text-align: right;
  word-break: break-all;
  font-variant-numeric: tabular-nums;
}

.zv-detail-extract {
  margin-top: auto;
  width: 100%;
  justify-content: center;
}
`;
