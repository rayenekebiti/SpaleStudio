import React, { useState, useMemo, useCallback } from 'react';
import {
  Plus,
  Trash2,
  Pin,
  PinOff,
  Play,
  Music,
  Film,
  ChevronUp,
  ChevronDown,
  Edit2,
  Check,
  X,
  ListMusic,
  FolderOpen,
} from 'lucide-react';
import { useMediaStore, type MediaStore } from '../../stores/media-store';
import { usePanelLifecycleBlocker } from '../../lib/panel-lifecycle-owners';
import type { MediaFile, Playlist } from '../../../shared/types';


function formatDuration(seconds?: number): string {
  if (seconds == null || !isFinite(seconds) || seconds < 0) return '';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function mediaIcon(type: MediaFile['mediaType']) {
  if (type === 'video') return Film;
  return Music;
}


export type PlaylistController = Pick<MediaStore,'playlists'|'activePlaylistId'|'currentItem'|'deletePlaylist'|'addToPlaylist'|'removeFromPlaylist'|'reorderPlaylist'|'togglePinPlaylist'|'setActivePlaylist'|'playPlaylist'> & {createPlaylist:(name:string)=>string|Promise<string>;renamePlaylist:(id:string,name:string)=>void|Promise<void>;pickFiles?:()=>Promise<void>};
export const PlaylistPanel: React.FC<{controller?:PlaylistController}> = ({controller}) => {
  const local = useMediaStore();
  const {
    playlists,
    activePlaylistId,
    currentItem,
    createPlaylist,
    deletePlaylist,
    renamePlaylist,
    addToPlaylist,
    removeFromPlaylist,
    reorderPlaylist,
    togglePinPlaylist,
    setActivePlaylist,
    playPlaylist,
  } = controller ?? local;

  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [creatingNew, setCreatingNew] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [contextId, setContextId] = useState<string | null>(null);
  usePanelLifecycleBlocker(newPlaylistName.length > 0 || editingId !== null ? 'Finish or cancel this playlist name before moving or closing the panel.' : null);

  const sortedPlaylists = useMemo(() => {
    return [...playlists].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
  }, [playlists]);

  const activePlaylist = useMemo(
    () => playlists.find((p) => p.id === activePlaylistId) ?? null,
    [playlists, activePlaylistId],
  );


  const handleCreate = useCallback(async () => {
    const name = newPlaylistName.trim();
    if (!name) return;
    let id:string;
    try { id = await createPlaylist(name); } catch { return; }
    setActivePlaylist(id);
    setNewPlaylistName('');
    setCreatingNew(false);
  }, [newPlaylistName, createPlaylist, setActivePlaylist]);

  const handleCreateKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') handleCreate();
      if (e.key === 'Escape') {
        setCreatingNew(false);
        setNewPlaylistName('');
      }
    },
    [handleCreate],
  );


  const startRename = useCallback((playlist: Playlist) => {
    setEditingId(playlist.id);
    setEditName(playlist.name);
    setContextId(null);
  }, []);

  const confirmRename = useCallback(async () => {
    if (editingId && editName.trim()) {
      try { await renamePlaylist(editingId, editName.trim()); } catch { return; }
    }
    setEditingId(null);
    setEditName('');
  }, [editingId, editName, renamePlaylist]);

  const handleRenameKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') confirmRename();
      if (e.key === 'Escape') {
        setEditingId(null);
        setEditName('');
      }
    },
    [confirmRename],
  );


  const handleAddFiles = useCallback(async () => {
    if (!activePlaylistId) return;
    if (controller?.pickFiles) { await controller.pickFiles(); return; }
    try {
      const result = await (window as any).spalestudio.selectFile();
      if (result && Array.isArray(result)) {
        addToPlaylist(activePlaylistId, result as MediaFile[]);
      } else if (result && typeof result === 'object' && result.path) {
        addToPlaylist(activePlaylistId, [result as MediaFile]);
      }
    } catch {
    }
  }, [activePlaylistId, addToPlaylist, controller]);


  const moveItem = useCallback(
    (index: number, direction: 'up' | 'down') => {
      if (!activePlaylistId) return;
      const target = direction === 'up' ? index - 1 : index + 1;
      reorderPlaylist(activePlaylistId, index, target);
    },
    [activePlaylistId, reorderPlaylist],
  );


  const handlePlayItem = useCallback(
    (index: number) => {
      if (!activePlaylistId) return;
      playPlaylist(activePlaylistId, index);
    },
    [activePlaylistId, playPlaylist],
  );


  const toggleContext = useCallback(
    (e: React.MouseEvent, id: string) => {
      e.stopPropagation();
      setContextId(contextId === id ? null : id);
    },
    [contextId],
  );


  return (
    <div className="plp-root">
      <div className="plp-sidebar">
        <div className="plp-sidebar-header">
          <ListMusic size={16} className="plp-header-icon" />
          <span className="plp-header-title">Playlists</span>
          <button
            className="plp-icon-btn"
            title="New Playlist"
            onClick={() => setCreatingNew(true)}
          >
            <Plus size={15} />
          </button>
        </div>

        {creatingNew && (
          <div className="plp-create-row">
            <input
              className="plp-create-input"
              value={newPlaylistName}
              onChange={(e) => setNewPlaylistName(e.target.value)}
              onKeyDown={handleCreateKeyDown}
              placeholder="Playlist name..."
              autoFocus
            />
            <button className="plp-icon-btn plp-icon-btn--confirm" onClick={handleCreate}>
              <Check size={14} />
            </button>
            <button
              className="plp-icon-btn plp-icon-btn--cancel"
              onClick={() => {
                setCreatingNew(false);
                setNewPlaylistName('');
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}

        <div className="plp-list">
          {sortedPlaylists.length === 0 && !creatingNew && (
            <div className="plp-empty">
              <ListMusic size={32} className="plp-empty-icon" />
              <p className="plp-empty-text">Create your first playlist</p>
              <button className="plp-btn plp-btn--accent" onClick={() => setCreatingNew(true)}>
                <Plus size={14} />
                New Playlist
              </button>
            </div>
          )}

          {sortedPlaylists.map((pl) => (
            <div
              key={pl.id}
              className={`plp-list-item${activePlaylistId === pl.id ? ' plp-list-item--active' : ''}`}
              onClick={() => setActivePlaylist(pl.id)}
            >
              <div className="plp-list-item-main">
                {pl.pinned && <Pin size={12} className="plp-pin-indicator" />}

                {editingId === pl.id ? (
                  <input
                    className="plp-rename-input"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={handleRenameKeyDown}
                    onBlur={confirmRename}
                    autoFocus
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="plp-list-item-name">{pl.name}</span>
                )}

                <span className="plp-list-item-count">{pl.items.length}</span>
              </div>

              <div className="plp-list-item-actions">
                <button
                  className="plp-icon-btn plp-icon-btn--subtle"
                  title="More"
                  onClick={(e) => toggleContext(e, pl.id)}
                >
                  <Edit2 size={12} />
                </button>
              </div>

              {contextId === pl.id && (
                <div className="plp-context" onClick={(e) => e.stopPropagation()}>
                  <button
                    className="plp-context-item"
                    onClick={() => startRename(pl)}
                  >
                    <Edit2 size={13} />
                    Rename
                  </button>
                  <button
                    className="plp-context-item"
                    onClick={() => {
                      togglePinPlaylist(pl.id);
                      setContextId(null);
                    }}
                  >
                    {pl.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                    {pl.pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button
                    className="plp-context-item plp-context-item--danger"
                    onClick={() => {
                      deletePlaylist(pl.id);
                      setContextId(null);
                    }}
                  >
                    <Trash2 size={13} />
                    Delete
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="plp-detail">
        {!activePlaylist ? (
          <div className="plp-empty plp-empty--center">
            <ListMusic size={40} className="plp-empty-icon" />
            <p className="plp-empty-text">
              {playlists.length === 0
                ? 'Create your first playlist'
                : 'Select a playlist to view its contents'}
            </p>
          </div>
        ) : (
          <>
            <div className="plp-detail-header">
              <div className="plp-detail-title-row">
                {editingId === activePlaylist.id ? (
                  <input
                    className="plp-rename-input plp-rename-input--large"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={handleRenameKeyDown}
                    onBlur={confirmRename}
                    autoFocus
                  />
                ) : (
                  <h3
                    className="plp-detail-title"
                    onDoubleClick={() => startRename(activePlaylist)}
                    title="Double-click to rename"
                  >
                    {activePlaylist.name}
                  </h3>
                )}
                <span className="plp-detail-count">
                  {activePlaylist.items.length} item{activePlaylist.items.length !== 1 ? 's' : ''}
                </span>
              </div>
              <div className="plp-detail-actions">
                {activePlaylist.items.length > 0 && (
                  <button
                    className="plp-btn plp-btn--accent"
                    onClick={() => playPlaylist(activePlaylist.id)}
                  >
                    <Play size={14} />
                    Play All
                  </button>
                )}
                <button className="plp-btn plp-btn--secondary" onClick={handleAddFiles}>
                  <FolderOpen size={14} />
                  Add Files
                </button>
              </div>
            </div>

            <div className="plp-detail-items">
              {activePlaylist.items.length === 0 ? (
                <div className="plp-empty plp-empty--center">
                  <FolderOpen size={32} className="plp-empty-icon" />
                  <p className="plp-empty-text">Add files to this playlist</p>
                  <button className="plp-btn plp-btn--accent" onClick={handleAddFiles}>
                    <FolderOpen size={14} />
                    Add Files
                  </button>
                </div>
              ) : (
                activePlaylist.items.map((item, idx) => {
                  const Icon = mediaIcon(item.mediaType);
                  const isCurrent = currentItem?.path === item.path;

                  return (
                    <div
                      key={`${item.path}-${idx}`}
                      className={`plp-item${isCurrent ? ' plp-item--playing' : ''}`}
                    >
                      <button
                        className="plp-item-play"
                        title="Play"
                        onClick={() => handlePlayItem(idx)}
                      >
                        {isCurrent ? (
                          <Play size={14} className="plp-item-playing-icon" />
                        ) : (
                          <Icon size={14} />
                        )}
                      </button>

                      <div className="plp-item-info" onClick={() => handlePlayItem(idx)}>
                        <span className="plp-item-name">{item.name}</span>
                        <div className="plp-item-meta">
                          <span className="plp-format-badge">{item.format}</span>
                          {item.duration != null && (
                            <span className="plp-item-duration">
                              {formatDuration(item.duration)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="plp-item-controls">
                        <button
                          className="plp-icon-btn plp-icon-btn--subtle"
                          title="Move up"
                          disabled={idx === 0}
                          onClick={() => moveItem(idx, 'up')}
                        >
                          <ChevronUp size={14} />
                        </button>
                        <button
                          className="plp-icon-btn plp-icon-btn--subtle"
                          title="Move down"
                          disabled={idx === activePlaylist.items.length - 1}
                          onClick={() => moveItem(idx, 'down')}
                        >
                          <ChevronDown size={14} />
                        </button>
                        <button
                          className="plp-icon-btn plp-icon-btn--danger"
                          title="Remove"
                          onClick={() => removeFromPlaylist(activePlaylist.id, idx)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      <style>{`
        .plp-root {
          display: flex;
          height: 100%;
          background: var(--bg-primary);
          color: var(--text-primary);
          overflow: hidden;
        }

        .plp-sidebar {
          width: 240px;
          min-width: 200px;
          border-right: 1px solid var(--border-secondary);
          display: flex;
          flex-direction: column;
          background: var(--bg-secondary);
        }

        .plp-sidebar-header {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          padding: var(--space-3) var(--space-3);
          border-bottom: 1px solid var(--border-secondary);
          flex-shrink: 0;
        }

        .plp-header-icon {
          color: var(--text-accent);
          flex-shrink: 0;
        }

        .plp-header-title {
          font-size: 13px;
          font-weight: 600;
          flex: 1;
          color: var(--text-primary);
        }

        .plp-create-row {
          display: flex;
          align-items: center;
          gap: var(--space-1);
          padding: var(--space-2) var(--space-2);
          border-bottom: 1px solid var(--border-secondary);
        }

        .plp-create-input {
          flex: 1;
          background: var(--bg-input);
          border: 1px solid var(--border-primary);
          border-radius: var(--radius-sm);
          color: var(--text-primary);
          font-size: 12px;
          padding: 4px 8px;
          outline: none;
          transition: border-color 0.15s ease;
          font-family: var(--font-sans);
        }

        .plp-create-input:focus {
          border-color: var(--accent-primary);
        }

        .plp-list {
          flex: 1;
          overflow-y: auto;
          padding: var(--space-1) 0;
        }

        .plp-list-item {
          position: relative;
          display: flex;
          align-items: center;
          padding: var(--space-2) var(--space-3);
          cursor: pointer;
          transition: background 0.12s ease;
          border-left: 2px solid transparent;
        }

        .plp-list-item:hover {
          background: var(--bg-hover);
        }

        .plp-list-item--active {
          background: var(--bg-active);
          border-left-color: var(--accent-primary);
        }

        .plp-list-item-main {
          flex: 1;
          display: flex;
          align-items: center;
          gap: var(--space-2);
          min-width: 0;
        }

        .plp-pin-indicator {
          color: var(--warning);
          flex-shrink: 0;
        }

        .plp-list-item-name {
          flex: 1;
          font-size: 13px;
          font-weight: 500;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .plp-list-item-count {
          font-size: 11px;
          color: var(--text-tertiary);
          background: var(--bg-tertiary);
          padding: 1px 6px;
          border-radius: var(--radius-full);
          flex-shrink: 0;
        }

        .plp-list-item-actions {
          flex-shrink: 0;
          opacity: 0;
          transition: opacity 0.12s ease;
          margin-left: var(--space-1);
        }

        .plp-list-item:hover .plp-list-item-actions {
          opacity: 1;
        }

        .plp-rename-input {
          flex: 1;
          background: var(--bg-input);
          border: 1px solid var(--accent-primary);
          border-radius: var(--radius-sm);
          color: var(--text-primary);
          font-size: 12px;
          padding: 2px 6px;
          outline: none;
          font-family: var(--font-sans);
          min-width: 0;
        }

        .plp-rename-input--large {
          font-size: 15px;
          font-weight: 600;
          padding: 4px 8px;
        }

        .plp-context {
          position: absolute;
          top: 100%;
          right: var(--space-2);
          z-index: var(--z-dropdown);
          background: var(--bg-surface);
          border: 1px solid var(--border-primary);
          border-radius: var(--radius-md);
          box-shadow: var(--shadow-lg);
          padding: var(--space-1);
          min-width: 130px;
        }

        .plp-context-item {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          width: 100%;
          padding: 6px 10px;
          border: none;
          background: none;
          color: var(--text-secondary);
          font-size: 12px;
          font-family: var(--font-sans);
          cursor: pointer;
          border-radius: var(--radius-sm);
          transition: all 0.12s ease;
        }

        .plp-context-item:hover {
          background: var(--bg-hover);
          color: var(--text-primary);
        }

        .plp-context-item--danger:hover {
          background: var(--danger-subtle);
          color: var(--danger);
        }

        .plp-detail {
          flex: 1;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          min-width: 0;
        }

        .plp-detail-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: var(--space-3) var(--space-4);
          border-bottom: 1px solid var(--border-secondary);
          flex-shrink: 0;
          gap: var(--space-3);
        }

        .plp-detail-title-row {
          display: flex;
          align-items: baseline;
          gap: var(--space-3);
          min-width: 0;
          flex: 1;
        }

        .plp-detail-title {
          font-size: 15px;
          font-weight: 600;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          cursor: default;
        }

        .plp-detail-count {
          font-size: 12px;
          color: var(--text-tertiary);
          white-space: nowrap;
        }

        .plp-detail-actions {
          display: flex;
          gap: var(--space-2);
          flex-shrink: 0;
        }

        .plp-detail-items {
          flex: 1;
          overflow-y: auto;
          padding: var(--space-1) 0;
        }

        .plp-item {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          padding: var(--space-2) var(--space-4);
          transition: background 0.12s ease;
          border-left: 2px solid transparent;
        }

        .plp-item:hover {
          background: var(--bg-hover);
        }

        .plp-item--playing {
          background: var(--bg-active);
          border-left-color: var(--accent-primary);
        }

        .plp-item-play {
          width: 28px;
          height: 28px;
          display: flex;
          align-items: center;
          justify-content: center;
          border: none;
          background: var(--bg-tertiary);
          color: var(--text-secondary);
          border-radius: var(--radius-sm);
          cursor: pointer;
          flex-shrink: 0;
          transition: all 0.12s ease;
        }

        .plp-item-play:hover {
          background: var(--accent-primary);
          color: var(--text-inverse);
        }

        .plp-item-playing-icon {
          color: var(--text-accent);
        }

        .plp-item--playing .plp-item-play {
          background: var(--accent-primary);
          color: white;
        }

        .plp-item--playing .plp-item-playing-icon {
          color: white;
        }

        .plp-item-info {
          flex: 1;
          min-width: 0;
          cursor: pointer;
        }

        .plp-item-name {
          display: block;
          font-size: 13px;
          font-weight: 500;
          color: var(--text-primary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .plp-item-meta {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          margin-top: 1px;
        }

        .plp-format-badge {
          font-size: 10px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.3px;
          color: var(--text-tertiary);
          background: var(--bg-tertiary);
          padding: 1px 5px;
          border-radius: var(--radius-sm);
        }

        .plp-item-duration {
          font-size: 11px;
          color: var(--text-tertiary);
          font-variant-numeric: tabular-nums;
        }

        .plp-item-controls {
          display: flex;
          align-items: center;
          gap: 2px;
          flex-shrink: 0;
          opacity: 0;
          transition: opacity 0.12s ease;
        }

        .plp-item:hover .plp-item-controls {
          opacity: 1;
        }

        .plp-icon-btn {
          width: 24px;
          height: 24px;
          display: flex;
          align-items: center;
          justify-content: center;
          border: none;
          background: none;
          color: var(--text-secondary);
          border-radius: var(--radius-sm);
          cursor: pointer;
          transition: all 0.12s ease;
          padding: 0;
        }

        .plp-icon-btn:hover {
          background: var(--bg-hover);
          color: var(--text-primary);
        }

        .plp-icon-btn:disabled {
          opacity: 0.3;
          cursor: default;
          pointer-events: none;
        }

        .plp-icon-btn--confirm:hover {
          color: var(--success);
        }

        .plp-icon-btn--cancel:hover {
          color: var(--danger);
        }

        .plp-icon-btn--subtle {
          width: 22px;
          height: 22px;
        }

        .plp-icon-btn--danger:hover {
          color: var(--danger);
          background: var(--danger-subtle);
        }

        .plp-btn {
          display: inline-flex;
          align-items: center;
          gap: var(--space-2);
          padding: 5px 12px;
          border: none;
          border-radius: var(--radius-sm);
          font-size: 12px;
          font-weight: 500;
          font-family: var(--font-sans);
          cursor: pointer;
          transition: all 0.15s ease;
          white-space: nowrap;
        }

        .plp-btn--accent {
          background: var(--accent-primary);
          color: white;
        }

        .plp-btn--accent:hover {
          background: var(--accent-hover);
        }

        .plp-btn--secondary {
          background: var(--bg-tertiary);
          color: var(--text-secondary);
        }

        .plp-btn--secondary:hover {
          background: var(--bg-hover);
          color: var(--text-primary);
        }

        .plp-empty {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: var(--space-3);
          padding: var(--space-8);
          text-align: center;
        }

        .plp-empty--center {
          flex: 1;
        }

        .plp-empty-icon {
          color: var(--text-tertiary);
          opacity: 0.5;
        }

        .plp-empty-text {
          font-size: 13px;
          color: var(--text-tertiary);
        }
      `}</style>
    </div>
  );
};

export default PlaylistPanel;
