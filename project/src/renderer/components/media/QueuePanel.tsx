import React, { useCallback } from 'react';
import { Music, Film, Play, Trash2, X, ListMusic } from 'lucide-react';
import { useMediaStore, type MediaStore } from '../../stores/media-store';
import type { MediaFile } from '../../../shared/types';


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


export type QueueController = Pick<MediaStore,'queue'|'queueIndex'|'currentItem'|'isPlaying'|'removeFromQueue'|'clearQueue'|'playFromQueue'>;
export const QueuePanel: React.FC<{controller?:QueueController}> = ({controller}) => {
  const local=useMediaStore();
  const {
    queue,
    queueIndex,
    currentItem,
    isPlaying,
    removeFromQueue,
    clearQueue,
    playFromQueue,
  } = controller ?? local;

  const handlePlay = useCallback(
    (index: number) => {
      playFromQueue(index);
    },
    [playFromQueue],
  );

  const handleRemove = useCallback(
    (e: React.MouseEvent, index: number) => {
      e.stopPropagation();
      removeFromQueue(index);
    },
    [removeFromQueue],
  );

  const handleClear = useCallback(() => {
    clearQueue();
  }, [clearQueue]);

  return (
    <div className="qp-root">
      <div className="qp-header">
        <div className="qp-header-left">
          <ListMusic size={16} className="qp-header-icon" />
          <span className="qp-header-title">Queue</span>
          {queue.length > 0 && (
            <span className="qp-header-count">{queue.length}</span>
          )}
        </div>
        {queue.length > 0 && (
          <button className="qp-clear-btn" onClick={handleClear} title="Clear All">
            <Trash2 size={13} />
            Clear All
          </button>
        )}
      </div>

      <div className="qp-items">
        {queue.length === 0 ? (
          <div className="qp-empty">
            <ListMusic size={36} className="qp-empty-icon" />
            <p className="qp-empty-text">Queue is empty</p>
            <p className="qp-empty-subtext">Play a file or playlist to fill the queue</p>
          </div>
        ) : (
          queue.map((item, idx) => {
            const Icon = mediaIcon(item.mediaType);
            const isCurrent = idx === queueIndex;

            return (
              <div
                key={`${item.path}-${idx}`}
                className={`qp-item${isCurrent ? ' qp-item--current' : ''}`}
                onClick={() => handlePlay(idx)}
              >
                <div className="qp-item-indicator">
                  {isCurrent && isPlaying ? (
                    <div className="qp-now-playing">
                      <span className="qp-bar" />
                      <span className="qp-bar" />
                      <span className="qp-bar" />
                    </div>
                  ) : isCurrent ? (
                    <Play size={13} className="qp-current-icon" />
                  ) : (
                    <span className="qp-item-index">{idx + 1}</span>
                  )}
                </div>

                <div className="qp-item-icon">
                  <Icon size={14} />
                </div>

                <div className="qp-item-info">
                  <span className="qp-item-name">{item.name}</span>
                  <div className="qp-item-meta">
                    <span className="qp-format-badge">{item.format}</span>
                    {item.duration != null && (
                      <span className="qp-item-duration">{formatDuration(item.duration)}</span>
                    )}
                  </div>
                </div>

                <button
                  className="qp-remove-btn"
                  title="Remove from queue"
                  onClick={(e) => handleRemove(e, idx)}
                >
                  <X size={14} />
                </button>
              </div>
            );
          })
        )}
      </div>

      <style>{`
        .qp-root {
          display: flex;
          flex-direction: column;
          height: 100%;
          background: var(--bg-primary);
          color: var(--text-primary);
          overflow: hidden;
        }

        .qp-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: var(--space-3) var(--space-4);
          border-bottom: 1px solid var(--border-secondary);
          flex-shrink: 0;
        }

        .qp-header-left {
          display: flex;
          align-items: center;
          gap: var(--space-2);
        }

        .qp-header-icon {
          color: var(--text-accent);
          flex-shrink: 0;
        }

        .qp-header-title {
          font-size: 13px;
          font-weight: 600;
          color: var(--text-primary);
        }

        .qp-header-count {
          font-size: 11px;
          color: var(--text-tertiary);
          background: var(--bg-tertiary);
          padding: 1px 7px;
          border-radius: var(--radius-full);
        }

        .qp-clear-btn {
          display: inline-flex;
          align-items: center;
          gap: var(--space-1);
          padding: 4px 10px;
          border: none;
          border-radius: var(--radius-sm);
          background: var(--bg-tertiary);
          color: var(--text-secondary);
          font-size: 11px;
          font-weight: 500;
          font-family: var(--font-sans);
          cursor: pointer;
          transition: all 0.15s ease;
        }

        .qp-clear-btn:hover {
          background: var(--danger-subtle);
          color: var(--danger);
        }

        .qp-items {
          flex: 1;
          overflow-y: auto;
          padding: var(--space-1) 0;
        }

        .qp-item {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          padding: var(--space-2) var(--space-4);
          cursor: pointer;
          transition: background 0.12s ease;
          border-left: 2px solid transparent;
        }

        .qp-item:hover {
          background: var(--bg-hover);
        }

        .qp-item--current {
          background: var(--bg-active);
          border-left-color: var(--accent-primary);
        }

        .qp-item-indicator {
          width: 22px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }

        .qp-item-index {
          font-size: 11px;
          color: var(--text-tertiary);
          font-variant-numeric: tabular-nums;
        }

        .qp-current-icon {
          color: var(--text-accent);
        }

        .qp-now-playing {
          display: flex;
          align-items: flex-end;
          gap: 2px;
          height: 14px;
        }

        .qp-bar {
          width: 3px;
          background: var(--accent-primary);
          border-radius: 1px;
          animation: qp-bar-bounce 0.8s ease-in-out infinite alternate;
        }

        .qp-bar:nth-child(1) {
          height: 6px;
          animation-delay: 0s;
        }

        .qp-bar:nth-child(2) {
          height: 10px;
          animation-delay: 0.2s;
        }

        .qp-bar:nth-child(3) {
          height: 4px;
          animation-delay: 0.4s;
        }

        @keyframes qp-bar-bounce {
          0%   { height: 4px; }
          100% { height: 14px; }
        }

        .qp-item-icon {
          width: 28px;
          height: 28px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--bg-tertiary);
          color: var(--text-secondary);
          border-radius: var(--radius-sm);
          flex-shrink: 0;
        }

        .qp-item--current .qp-item-icon {
          background: var(--accent-primary);
          color: white;
        }

        .qp-item-info {
          flex: 1;
          min-width: 0;
        }

        .qp-item-name {
          display: block;
          font-size: 13px;
          font-weight: 500;
          color: var(--text-primary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .qp-item--current .qp-item-name {
          color: var(--text-accent);
        }

        .qp-item-meta {
          display: flex;
          align-items: center;
          gap: var(--space-2);
          margin-top: 1px;
        }

        .qp-format-badge {
          font-size: 10px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.3px;
          color: var(--text-tertiary);
          background: var(--bg-tertiary);
          padding: 1px 5px;
          border-radius: var(--radius-sm);
        }

        .qp-item-duration {
          font-size: 11px;
          color: var(--text-tertiary);
          font-variant-numeric: tabular-nums;
        }

        .qp-remove-btn {
          width: 24px;
          height: 24px;
          display: flex;
          align-items: center;
          justify-content: center;
          border: none;
          background: none;
          color: var(--text-tertiary);
          border-radius: var(--radius-sm);
          cursor: pointer;
          flex-shrink: 0;
          opacity: 0;
          transition: all 0.12s ease;
          padding: 0;
        }

        .qp-item:hover .qp-remove-btn {
          opacity: 1;
        }

        .qp-remove-btn:hover {
          background: var(--danger-subtle);
          color: var(--danger);
        }

        .qp-empty {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: var(--space-2);
          padding: var(--space-12) var(--space-6);
          text-align: center;
          height: 100%;
        }

        .qp-empty-icon {
          color: var(--text-tertiary);
          opacity: 0.4;
          margin-bottom: var(--space-2);
        }

        .qp-empty-text {
          font-size: 14px;
          font-weight: 500;
          color: var(--text-secondary);
        }

        .qp-empty-subtext {
          font-size: 12px;
          color: var(--text-tertiary);
        }
      `}</style>
    </div>
  );
};

export default QueuePanel;
