import React from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Repeat,
  Repeat1,
  Shuffle,
  Music,
  Film,
  X,
} from 'lucide-react';
import { useMediaStore } from '../../stores/media-store';
import type { RepeatMode } from '../../../shared/types';

function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '00:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

export const NowPlayingBar: React.FC = () => {
  const {
    currentItem,
    isPlaying,
    position,
    duration,
    volume,
    muted,
    repeat,
    shuffle,
    togglePlay,
    stop,
    seek,
    setVolume,
    toggleMute,
    setRepeat,
    toggleShuffle,
    playNext,
    playPrevious,
  } = useMediaStore();

  if (!currentItem) return null;

  const seekRatio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const volumeRatio = muted ? 0 : volume;
  const isVideo = currentItem.mediaType === 'video';

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    seek(parseFloat(e.target.value));
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setVolume(parseFloat(e.target.value));
  };

  const cycleRepeat = () => {
    const modes: RepeatMode[] = ['off', 'all', 'one'];
    const idx = modes.indexOf(repeat);
    setRepeat(modes[(idx + 1) % modes.length]);
  };

  const handleDismiss = () => {
    stop();
    useMediaStore.setState({ currentItem: null, duration: 0 });
  };

  return (
    <div className="npb-container">
      <div
        className="npb-seek-track npb-slider"
        style={{ '--npb-fill': seekRatio } as React.CSSProperties}
      >
        <div className="npb-slider-rail"><div className="npb-slider-fill" /></div>
        <input
          type="range"
          className="npb-seek npb-slider-input"
          min={0}
          max={duration || 0}
          step={0.1}
          value={position}
          onChange={handleSeekChange}
          aria-label="Seek"
        />
      </div>

      <div className="npb-inner">
        <div className="npb-info">
          <div className="npb-icon">
            {isVideo ? <Film size={16} /> : <Music size={16} />}
          </div>
          <span className="npb-name" title={currentItem.name}>{currentItem.name}</span>
        </div>

        <div className="npb-transport">
          <button className="npb-btn" onClick={playPrevious} title="Previous">
            <SkipBack size={14} />
          </button>
          <button className="npb-btn npb-btn-play" onClick={togglePlay} title={isPlaying ? 'Pause' : 'Play'}>
            {isPlaying ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <button className="npb-btn" onClick={playNext} title="Next">
            <SkipForward size={14} />
          </button>
          <span className="npb-time">
            {formatTime(position)} / {formatTime(duration)}
          </span>
        </div>

        <div className="npb-right">
          <button
            className={`npb-btn ${shuffle ? 'npb-btn-active' : ''}`}
            onClick={toggleShuffle}
            title="Shuffle"
          >
            <Shuffle size={13} />
          </button>
          <button
            className={`npb-btn ${repeat !== 'off' ? 'npb-btn-active' : ''}`}
            onClick={cycleRepeat}
            title={`Repeat: ${repeat}`}
          >
            {repeat === 'one' ? <Repeat1 size={13} /> : <Repeat size={13} />}
          </button>
          <button className="npb-btn" onClick={toggleMute} title={muted ? 'Unmute' : 'Mute'}>
            {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
          <div
            className="npb-volume npb-slider"
            style={{ '--npb-fill': volumeRatio } as React.CSSProperties}
          >
            <div className="npb-slider-rail"><div className="npb-slider-fill npb-slider-fill--quiet" /></div>
            <input
              type="range"
              className="npb-volume-input npb-slider-input"
              min={0}
              max={1}
              step={0.01}
              value={volumeRatio}
              onChange={handleVolumeChange}
              aria-label="Volume"
            />
          </div>
          <button className="npb-btn npb-btn-close" onClick={handleDismiss} title="Dismiss">
            <X size={14} />
          </button>
        </div>
      </div>

      <style>{`
        .npb-container {
          position: relative;
          height: 48px;
          background: var(--bg-secondary);
          border-top: 1px solid var(--border-secondary);
          font-family: var(--font-sans);
          user-select: none;
          flex-shrink: 0;
          z-index: var(--z-sticky);
        }

        .npb-slider {
          position: relative;
          display: flex;
          align-items: center;
        }
        .npb-slider-rail {
          position: absolute;
          left: 0;
          right: 0;
          height: 3px;
          background: var(--border-secondary);
          overflow: hidden;
          pointer-events: none;
          transition: transform var(--dur-fast) var(--ease-out);
        }
        .npb-slider:hover .npb-slider-rail { transform: scaleY(1.7); }
        .npb-slider-fill {
          position: absolute;
          inset: 0;
          background: var(--accent-primary);
          transform-origin: left center;
          transform: scaleX(var(--npb-fill, 0));
          transition: transform var(--dur-instant) linear;
        }
        .npb-slider-fill--quiet { background: var(--text-secondary); }
        .npb-slider-input {
          -webkit-appearance: none;
          appearance: none;
          position: relative;
          width: 100%;
          margin: 0;
          background: transparent;
          cursor: pointer;
        }
        .npb-slider-input::-webkit-slider-runnable-track { background: transparent; }
        .npb-slider-input::-moz-range-track { background: transparent; }

        .npb-seek-track {
          position: absolute;
          top: -2px;
          left: 0;
          right: 0;
          height: 4px;
          z-index: var(--z-raised);
        }
        .npb-seek {
          height: 10px;
          display: block;
        }
        .npb-seek::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 10px;
          height: 10px;
          border-radius: var(--radius-full);
          background: var(--accent-primary);
          box-shadow: var(--glow-accent);
          transform: scale(0);
          transition: transform var(--dur-fast) var(--ease-spring);
        }
        .npb-seek:hover::-webkit-slider-thumb,
        .npb-seek:active::-webkit-slider-thumb {
          transform: scale(1);
        }
        .npb-seek::-moz-range-thumb {
          width: 10px;
          height: 10px;
          border-radius: var(--radius-full);
          background: var(--accent-primary);
          border: none;
          transform: scale(0);
          transition: transform var(--dur-fast) var(--ease-spring);
        }
        .npb-seek:hover::-moz-range-thumb { transform: scale(1); }

        .npb-inner {
          display: flex;
          align-items: center;
          height: 100%;
          padding: 0 12px;
          gap: 12px;
        }

        .npb-info {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
          flex: 1;
        }
        .npb-icon {
          color: var(--text-tertiary);
          display: flex;
          align-items: center;
          flex-shrink: 0;
        }
        .npb-name {
          font-size: var(--text-sm);
          font-weight: var(--weight-medium);
          color: var(--text-primary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          min-width: 0;
        }

        .npb-transport {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-shrink: 0;
        }
        .npb-time {
          font-size: var(--text-xs);
          font-family: var(--font-mono);
          color: var(--text-tertiary);
          margin-left: 8px;
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }

        .npb-right {
          display: flex;
          align-items: center;
          gap: 2px;
          flex-shrink: 0;
        }

        .npb-btn {
          background: none;
          border: none;
          color: var(--text-secondary);
          padding: 5px;
          border-radius: var(--radius-sm);
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition:
            color var(--dur-fast) var(--ease-out),
            background-color var(--dur-fast) var(--ease-out),
            transform var(--dur-fast) var(--ease-out);
        }
        .npb-btn:hover {
          color: var(--text-primary);
          background: var(--bg-hover);
        }
        .npb-btn:active {
          transform: scale(0.93);
          transition-duration: var(--dur-instant);
        }
        .npb-btn-active {
          color: var(--text-accent);
        }
        .npb-btn-active:hover {
          color: var(--text-accent);
        }
        .npb-btn-play {
          width: 30px;
          height: 30px;
          border-radius: var(--radius-full);
          background: var(--btn-primary-bg);
          color: var(--btn-primary-text);
          padding: 0;
        }
        .npb-btn-play:hover {
          background: var(--btn-primary-hover);
          color: var(--btn-primary-text);
        }
        .npb-btn-play:active {
          transform: scale(0.96);
          transition-duration: var(--dur-instant);
        }
        .npb-btn-close {
          margin-left: 4px;
        }
        .npb-btn-close:hover {
          color: var(--danger);
          background: var(--danger-subtle);
        }

        .npb-volume {
          width: 70px;
          height: 10px;
          flex-shrink: 0;
        }
        .npb-volume-input {
          height: 10px;
        }
        .npb-volume-input::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 10px;
          height: 10px;
          border-radius: var(--radius-full);
          background: var(--text-primary);
          cursor: pointer;
          transition: transform var(--dur-fast) var(--ease-out);
        }
        .npb-volume-input:active::-webkit-slider-thumb { transform: scale(1.2); }
        .npb-volume-input::-moz-range-thumb {
          width: 10px;
          height: 10px;
          border-radius: var(--radius-full);
          background: var(--text-primary);
          cursor: pointer;
          border: none;
        }

        @media (max-width: 768px) {
          .npb-container { height: 56px; }
          .npb-inner { padding: 0 10px; gap: 8px; }
          .npb-volume { display: none; }
          .npb-right .npb-btn:not(.npb-btn-close) {
            display: none;
          }
          .npb-time { display: none; }
          .npb-btn {
            min-width: 38px;
            min-height: 38px;
            padding: 8px;
          }
          .npb-btn-play {
            width: 40px;
            height: 40px;
          }
          .npb-name { font-size: var(--text-base); }
        }
      `}</style>
    </div>
  );
};
