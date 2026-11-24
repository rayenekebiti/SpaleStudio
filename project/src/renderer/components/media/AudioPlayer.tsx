import React, { useRef, useState, useEffect, useCallback } from 'react';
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
} from 'lucide-react';
import { useMediaStore } from '../../stores/media-store';
import type { RepeatMode } from '../../../shared/types';

interface AudioPlayerProps {
  filePath: string;
  fileName: string;
}

function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '00:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

export const AudioPlayer: React.FC<AudioPlayerProps> = ({ filePath, fileName }) => {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [fileUrl, setFileUrl] = useState<string>('');

  const {
    isPlaying,
    position,
    duration,
    volume,
    muted,
    repeat,
    shuffle,
    togglePlay,
    seek,
    setDuration,
    setPosition,
    setVolume,
    toggleMute,
    setRepeat,
    toggleShuffle,
    playNext,
    playPrevious,
  } = useMediaStore();

  useEffect(() => {
    let cancelled = false;
    window.spalestudio.getFileUrl(filePath).then((url) => {
      if (!cancelled) setFileUrl(url);
    });
    return () => { cancelled = true; };
  }, [filePath]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = muted;
  }, [volume, muted]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !fileUrl) return;
    if (isPlaying) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [isPlaying, fileUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !fileUrl) return;
    if (Math.abs(audio.currentTime - position) > 0.5) {
      audio.currentTime = position;
    }
  }, [position, fileUrl]);

  const handleTimeUpdate = useCallback(() => {
    const audio = audioRef.current;
    if (audio) setPosition(audio.currentTime);
  }, [setPosition]);

  const handleLoadedMetadata = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      setDuration(audio.duration);
      audio.volume = volume;
      audio.muted = muted;
    }
  }, [setDuration, volume, muted]);

  const handleEnded = useCallback(() => {
    playNext();
  }, [playNext]);

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseFloat(e.target.value);
    seek(value);
    const audio = audioRef.current;
    if (audio) audio.currentTime = value;
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setVolume(parseFloat(e.target.value));
  };

  const cycleRepeat = () => {
    const modes: RepeatMode[] = ['off', 'all', 'one'];
    const idx = modes.indexOf(repeat);
    setRepeat(modes[(idx + 1) % modes.length]);
  };

  const seekRatio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const volumeRatio = muted ? 0 : volume;

  return (
    <div className="ap-container">
      <audio
        ref={audioRef}
        src={fileUrl || undefined}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
        onEnded={handleEnded}
      />

      <div className="ap-art">
        <div className={`ap-art-icon ${isPlaying ? 'ap-art-spin' : ''}`}>
          <Music size={56} strokeWidth={1.5} />
        </div>
      </div>

      <div className="ap-title" title={fileName}>{fileName}</div>

      <div className="ap-progress-section">
        <span className="ap-time">{formatTime(position)}</span>
        <div
          className="ap-progress-bar ap-slider"
          style={{ '--ap-fill': seekRatio } as React.CSSProperties}
        >
          <div className="ap-slider-track"><div className="ap-slider-fill" /></div>
          <input
            type="range"
            className="ap-seek ap-slider-input"
            min={0}
            max={duration || 0}
            step={0.1}
            value={position}
            onChange={handleSeekChange}
            aria-label="Seek"
          />
        </div>
        <span className="ap-time">{formatTime(duration)}</span>
      </div>

      <div className="ap-controls">
        <button
          className={`ap-btn ap-btn-sm ${shuffle ? 'ap-btn-active' : ''}`}
          onClick={toggleShuffle}
          title="Shuffle"
        >
          <Shuffle size={16} />
        </button>
        <button className="ap-btn" onClick={playPrevious} title="Previous">
          <SkipBack size={20} />
        </button>
        <button className="ap-btn ap-btn-play" onClick={togglePlay} title={isPlaying ? 'Pause' : 'Play'}>
          {isPlaying ? <Pause size={28} /> : <Play size={28} />}
        </button>
        <button className="ap-btn" onClick={playNext} title="Next">
          <SkipForward size={20} />
        </button>
        <button
          className={`ap-btn ap-btn-sm ${repeat !== 'off' ? 'ap-btn-active' : ''}`}
          onClick={cycleRepeat}
          title={`Repeat: ${repeat}`}
        >
          {repeat === 'one' ? <Repeat1 size={16} /> : <Repeat size={16} />}
        </button>
      </div>

      <div className="ap-volume-section">
        <button className="ap-btn ap-btn-sm" onClick={toggleMute} title={muted ? 'Unmute' : 'Mute'}>
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
        <div
          className="ap-volume ap-slider"
          style={{ '--ap-fill': volumeRatio } as React.CSSProperties}
        >
          <div className="ap-slider-track"><div className="ap-slider-fill ap-slider-fill--quiet" /></div>
          <input
            type="range"
            className="ap-volume-input ap-slider-input"
            min={0}
            max={1}
            step={0.01}
            value={volumeRatio}
            onChange={handleVolumeChange}
            aria-label="Volume"
          />
        </div>
      </div>

      <style>{`
        .ap-container {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          height: 100%;
          padding: 32px 24px;
          background: var(--bg-primary);
          font-family: var(--font-sans);
          user-select: none;
          gap: 16px;
          overflow: hidden;
        }

        .ap-art {
          width: 160px;
          height: 160px;
          border-radius: var(--radius-xl);
          background: linear-gradient(135deg, var(--bg-tertiary), var(--bg-secondary));
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: var(--shadow-lg);
          flex-shrink: 0;
        }
        .ap-art-icon {
          color: var(--text-tertiary);
          transition: color var(--dur-fast) var(--ease-out);
        }
        .ap-art-spin {
          color: var(--text-accent);
          animation: spv-breathe 2s var(--ease-io) infinite;
        }

        .ap-title {
          font-family: var(--font-display);
          font-size: var(--text-lg);
          font-weight: var(--weight-semibold);
          letter-spacing: var(--track-snug);
          color: var(--text-primary);
          text-align: center;
          max-width: 320px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .ap-progress-section {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 100%;
          max-width: 380px;
        }
        .ap-progress-bar {
          flex: 1;
          min-width: 0;
        }
        .ap-time {
          font-size: var(--text-xs);
          font-family: var(--font-mono);
          color: var(--text-tertiary);
          min-width: 38px;
          text-align: center;
          font-variant-numeric: tabular-nums;
        }

        .ap-slider {
          position: relative;
          display: flex;
          align-items: center;
          height: 14px;
        }
        .ap-slider-track {
          position: absolute;
          left: 0;
          right: 0;
          height: 4px;
          border-radius: 2px;
          background: var(--bg-tertiary);
          overflow: hidden;
          pointer-events: none;
          transition: transform var(--dur-fast) var(--ease-out);
        }
        .ap-slider:hover .ap-slider-track { transform: scaleY(1.5); }
        .ap-slider-fill {
          position: absolute;
          inset: 0;
          background: var(--accent-primary);
          transform-origin: left center;
          transform: scaleX(var(--ap-fill, 0));
          transition: transform var(--dur-instant) linear;
        }
        .ap-slider-fill--quiet { background: var(--text-secondary); }

        .ap-slider-input {
          -webkit-appearance: none;
          appearance: none;
          position: relative;
          width: 100%;
          height: 14px;
          margin: 0;
          background: transparent;
          cursor: pointer;
        }
        .ap-slider-input::-webkit-slider-runnable-track {
          height: 14px;
          background: transparent;
        }
        .ap-slider-input::-moz-range-track {
          height: 14px;
          background: transparent;
        }

        .ap-seek::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 14px;
          height: 14px;
          border-radius: var(--radius-full);
          background: var(--accent-primary);
          border: 2px solid var(--bg-primary);
          cursor: pointer;
          box-shadow: var(--glow-accent);
          transition: transform var(--dur-fast) var(--ease-out);
        }
        .ap-seek:active::-webkit-slider-thumb { transform: scale(1.2); }
        .ap-seek::-moz-range-thumb {
          width: 14px;
          height: 14px;
          border-radius: var(--radius-full);
          background: var(--accent-primary);
          border: 2px solid var(--bg-primary);
          cursor: pointer;
        }

        .ap-volume-input::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 12px;
          height: 12px;
          border-radius: var(--radius-full);
          background: var(--text-primary);
          cursor: pointer;
          transition: transform var(--dur-fast) var(--ease-out);
        }
        .ap-volume-input:active::-webkit-slider-thumb { transform: scale(1.2); }
        .ap-volume-input::-moz-range-thumb {
          width: 12px;
          height: 12px;
          border-radius: var(--radius-full);
          background: var(--text-primary);
          border: none;
          cursor: pointer;
        }

        .ap-controls {
          display: flex;
          align-items: center;
          gap: 12px;
        }

        .ap-btn {
          background: none;
          border: none;
          color: var(--text-secondary);
          padding: 8px;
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
        .ap-btn:hover {
          color: var(--text-primary);
          background: var(--bg-hover);
        }
        .ap-btn:active {
          transform: scale(0.93);
          transition-duration: var(--dur-instant);
        }
        .ap-btn-sm {
          padding: 6px;
        }
        .ap-btn-active {
          color: var(--text-accent);
        }
        .ap-btn-active:hover {
          color: var(--text-accent);
        }

        .ap-btn-play {
          width: 52px;
          height: 52px;
          border-radius: var(--radius-full);
          background: var(--btn-primary-bg);
          color: var(--btn-primary-text);
          padding: 0;
          box-shadow: var(--shadow-md);
        }
        .ap-btn-play:hover {
          background: var(--btn-primary-hover);
          color: var(--btn-primary-text);
          transform: scale(1.06);
        }
        .ap-btn-play:active {
          transform: scale(0.96);
          transition-duration: var(--dur-instant);
        }

        .ap-volume-section {
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .ap-volume {
          width: 100px;
          flex-shrink: 0;
        }
      `}</style>
    </div>
  );
};
