import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Maximize,
  Repeat,
  Repeat1,
} from 'lucide-react';
import { useMediaStore } from '../../stores/media-store';
import type { RepeatMode } from '../../../shared/types';
import { useAutomationView, viewerBoolean, viewerChoice, viewerNumber } from '../../lib/automation-view';
import { pathKey } from '../../lib/automation-contract';

interface VideoPlayerProps {
  filePath: string;
  fileName: string;
}

function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '00:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({ filePath, fileName }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [fileUrl, setFileUrl] = useState<string>('');
  const [loadedPath, setLoadedPath] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    isPlaying,
    position,
    duration,
    volume,
    muted,
    repeat,
    togglePlay,
    seek,
    setDuration,
    setPosition,
    setVolume,
    toggleMute,
    setRepeat,
    playNext,
    playPrevious,
  } = useMediaStore();

  useEffect(() => {
    let cancelled = false;
    setFileUrl('');
    setLoadedPath('');
    window.spalestudio.getFileUrl(filePath).then((url) => {
      if (!cancelled) { setFileUrl(url); setLoadedPath(filePath); }
    });
    return () => { cancelled = true; };
  }, [filePath]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !fileUrl) return;
    if (isPlaying) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [isPlaying, fileUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !fileUrl) return;
    if (Math.abs(video.currentTime - position) > 0.5) {
      video.currentTime = position;
    }
  }, [position, fileUrl]);

  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (video) setPosition(video.currentTime);
  }, [setPosition]);

  const handleLoadedMetadata = useCallback(() => {
    const video = videoRef.current;
    if (video) {
      setDuration(video.duration);
      video.volume = volume;
      video.muted = muted;
    }
  }, [setDuration, volume, muted]);

  const handleEnded = useCallback(() => {
    playNext();
  }, [playNext]);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (isPlaying) setControlsVisible(false);
    }, 3000);
  }, [isPlaying]);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, []);

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = parseFloat(e.target.value);
    seek(value);
    const video = videoRef.current;
    if (video) video.currentTime = value;
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setVolume(parseFloat(e.target.value));
  };

  const cycleRepeat = () => {
    const modes: RepeatMode[] = ['off', 'all', 'one'];
    const idx = modes.indexOf(repeat);
    setRepeat(modes[(idx + 1) % modes.length]);
  };

  const changeFullscreen = async (enabled: boolean) => {
    const el = containerRef.current;
    if (!el) throw new Error('This video viewer is no longer mounted.');
    if (document.fullscreenElement && document.fullscreenElement !== el) {
      throw new Error('Another surface is fullscreen. Exit it explicitly first.');
    }
    if (enabled && document.fullscreenElement !== el) await el.requestFullscreen();
    else if (!enabled && document.fullscreenElement === el) await document.exitFullscreen();
  };
  const toggleFullscreen = () => { void changeFullscreen(document.fullscreenElement !== containerRef.current).catch(() => {}); };

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  const selectedVideo = () => {
    const video = videoRef.current, item = useMediaStore.getState().currentItem;
    if (!video || !fileUrl || loadedPath !== filePath) throw new Error('This video is still loading.');
    if (!item || pathKey(item.path) !== pathKey(filePath)) {
      throw new Error('Select this video in the media queue before controlling its playback.');
    }
    return video;
  };
  useAutomationView(filePath, 'video', {
    loaded: loadedPath === filePath && !!fileUrl,
    selected: !!useMediaStore.getState().currentItem && pathKey(useMediaStore.getState().currentItem!.path) === pathKey(filePath),
    playing: isPlaying, durationMs: Number.isFinite(duration) ? Math.floor(duration * 1000) : null,
    volumePercent: Math.round(volume * 100), muted, repeat, fullscreen,
  }, {
    play: async () => {
      const video = selectedVideo();
      await video.play();
      if (videoRef.current !== video || pathKey(useMediaStore.getState().currentItem?.path ?? '') !== pathKey(filePath)) {
        video.pause();
        throw new Error('The selected video changed while playback was starting.');
      }
      useMediaStore.getState().play();
    },
    pause: () => { selectedVideo().pause(); useMediaStore.getState().pause(); },
    seek_ms: value => {
      const video = selectedVideo();
      if (!Number.isFinite(video.duration) || video.duration < 0) throw new Error('Video duration is not available yet.');
      const seconds = viewerNumber(value, 0, Math.floor(video.duration * 1000)) / 1000;
      video.currentTime = seconds;
      seek(seconds);
    },
    volume_percent: value => setVolume(viewerNumber(value, 0, 100) / 100),
    mute: value => { if (useMediaStore.getState().muted !== viewerBoolean(value)) toggleMute(); },
    repeat: value => setRepeat(viewerChoice(value, ['off', 'all', 'one'])),
    fullscreen: value => changeFullscreen(viewerBoolean(value)),
  }, fileUrl);

  const seekRatio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const volumeRatio = muted ? 0 : volume;

  return (
    <div
      ref={containerRef}
      className={`vp-container ${controlsVisible ? 'vp-controls-visible' : ''}`}
      onMouseMove={showControls}
      onMouseEnter={showControls}
      onMouseLeave={() => { if (isPlaying) setControlsVisible(false); }}
    >
      {fileUrl ? (
        <video
          ref={videoRef}
          className="vp-video"
          src={fileUrl}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
          onEnded={handleEnded}
          onClick={togglePlay}
        />
      ) : (
        <div className="vp-loading">Loading video...</div>
      )}

      {controlsVisible && (
        <button className="vp-center-btn" onClick={togglePlay}>
          {isPlaying ? <Pause size={48} /> : <Play size={48} />}
        </button>
      )}

      <div className={`vp-bar ${controlsVisible ? 'vp-bar-visible' : ''}`}>
        <div className="vp-seek-row">
          <div
            className="vp-slider vp-seek-slider"
            style={{ '--vp-fill': seekRatio } as React.CSSProperties}
          >
            <div className="vp-slider-track"><div className="vp-slider-fill" /></div>
            <input
              type="range"
              className="vp-seek vp-slider-input"
              min={0}
              max={duration || 0}
              step={0.1}
              value={position}
              onChange={handleSeekChange}
              aria-label="Seek"
            />
          </div>
        </div>

        <div className="vp-controls-row">
          <div className="vp-controls-left">
            <button className="vp-btn" onClick={togglePlay} title={isPlaying ? 'Pause' : 'Play'}>
              {isPlaying ? <Pause size={18} /> : <Play size={18} />}
            </button>
            <button className="vp-btn" onClick={playPrevious} title="Previous">
              <SkipBack size={16} />
            </button>
            <button className="vp-btn" onClick={playNext} title="Next">
              <SkipForward size={16} />
            </button>
            <span className="vp-time">
              {formatTime(position)} / {formatTime(duration)}
            </span>
          </div>

          <div className="vp-controls-right">
            <button className="vp-btn" onClick={toggleMute} title={muted ? 'Unmute' : 'Mute'}>
              {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <div
              className="vp-slider vp-volume"
              style={{ '--vp-fill': volumeRatio } as React.CSSProperties}
            >
              <div className="vp-slider-track"><div className="vp-slider-fill vp-slider-fill--quiet" /></div>
              <input
                type="range"
                className="vp-volume-input vp-slider-input"
                min={0}
                max={1}
                step={0.01}
                value={volumeRatio}
                onChange={handleVolumeChange}
                aria-label="Volume"
              />
            </div>
            <button
              className={`vp-btn ${repeat !== 'off' ? 'vp-btn-active' : ''}`}
              onClick={cycleRepeat}
              title={`Repeat: ${repeat}`}
            >
              {repeat === 'one' ? <Repeat1 size={16} /> : <Repeat size={16} />}
            </button>
            <button className="vp-btn" onClick={toggleFullscreen} title="Fullscreen">
              <Maximize size={16} />
            </button>
          </div>
        </div>
      </div>

      {controlsVisible && (
        <div className="vp-title">{fileName}</div>
      )}

      <style>{`
        .vp-container {
          position: relative;
          width: 100%;
          height: 100%;
          background: var(--bg-void);
          display: flex;
          align-items: center;
          justify-content: center;
          overflow: hidden;
          cursor: none;
          user-select: none;
        }
        .vp-controls-visible {
          cursor: default;
        }
        .vp-video {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }
        .vp-loading {
          color: var(--text-secondary);
          font-size: var(--text-md);
          font-family: var(--font-sans);
        }

        .vp-title {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          padding: 12px 16px;
          background: var(--glass-bg);
          backdrop-filter: var(--glass-blur);
          -webkit-backdrop-filter: var(--glass-blur);
          border-bottom: 1px solid var(--border-secondary);
          color: var(--text-primary);
          font-size: var(--text-base);
          font-family: var(--font-sans);
          font-weight: var(--weight-medium);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          pointer-events: none;
          animation: spv-drop var(--dur-quick) var(--ease-out) both;
        }

        .vp-center-btn {
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          width: 72px;
          height: 72px;
          border-radius: var(--radius-full);
          border: 1px solid var(--border-primary);
          background: var(--glass-bg);
          backdrop-filter: var(--glass-blur);
          -webkit-backdrop-filter: var(--glass-blur);
          color: var(--text-primary);
          box-shadow: var(--shadow-lg);
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition:
            background-color var(--dur-fast) var(--ease-out),
            color var(--dur-fast) var(--ease-out),
            transform var(--dur-fast) var(--ease-out);
          animation: spv-pop var(--dur-quick) var(--ease-out) both;
        }
        .vp-center-btn:hover {
          color: var(--text-accent);
          transform: translate(-50%, -50%) scale(1.08);
        }
        .vp-center-btn:active {
          transform: translate(-50%, -50%) scale(0.97);
          transition-duration: var(--dur-instant);
        }

        .vp-bar {
          position: absolute;
          bottom: 0;
          left: 0;
          right: 0;
          background: var(--glass-bg);
          backdrop-filter: var(--glass-blur);
          -webkit-backdrop-filter: var(--glass-blur);
          border-top: 1px solid var(--border-secondary);
          padding: 20px 12px 10px;
          opacity: 0;
          transform: translate3d(0, 4px, 0);
          transition:
            opacity var(--dur-quick) var(--ease-out),
            transform var(--dur-quick) var(--ease-out);
          pointer-events: none;
        }
        .vp-bar-visible {
          opacity: 1;
          transform: translate3d(0, 0, 0);
          pointer-events: auto;
        }

        .vp-slider {
          position: relative;
          display: flex;
          align-items: center;
          height: 14px;
        }
        .vp-slider-track {
          position: absolute;
          left: 0;
          right: 0;
          height: 4px;
          border-radius: 2px;
          background: var(--bg-press);
          overflow: hidden;
          pointer-events: none;
          transition: transform var(--dur-fast) var(--ease-out);
        }
        .vp-slider:hover .vp-slider-track { transform: scaleY(1.5); }
        .vp-slider-fill {
          position: absolute;
          inset: 0;
          background: var(--accent-primary);
          transform-origin: left center;
          transform: scaleX(var(--vp-fill, 0));
          transition: transform var(--dur-instant) linear;
        }
        .vp-slider-fill--quiet { background: var(--text-secondary); }
        .vp-slider-input {
          -webkit-appearance: none;
          appearance: none;
          position: relative;
          width: 100%;
          height: 14px;
          margin: 0;
          background: transparent;
          cursor: pointer;
        }
        .vp-slider-input::-webkit-slider-runnable-track { height: 14px; background: transparent; }
        .vp-slider-input::-moz-range-track { height: 14px; background: transparent; }

        .vp-seek-row {
          padding: 0 4px 6px;
        }
        .vp-seek::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 14px;
          height: 14px;
          border-radius: var(--radius-full);
          background: var(--accent-primary);
          border: 2px solid var(--bg-surface);
          cursor: pointer;
          box-shadow: var(--shadow-sm);
          transition: transform var(--dur-fast) var(--ease-out);
        }
        .vp-seek:active::-webkit-slider-thumb { transform: scale(1.2); }
        .vp-seek::-moz-range-thumb {
          width: 14px;
          height: 14px;
          border-radius: var(--radius-full);
          background: var(--accent-primary);
          border: 2px solid var(--bg-surface);
          cursor: pointer;
        }

        .vp-controls-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
        .vp-controls-left,
        .vp-controls-right {
          display: flex;
          align-items: center;
          gap: 4px;
        }

        .vp-btn {
          background: none;
          border: none;
          color: var(--text-secondary);
          padding: 6px;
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
        .vp-btn:hover {
          color: var(--text-primary);
          background: var(--bg-hover);
        }
        .vp-btn:active {
          transform: scale(0.93);
          transition-duration: var(--dur-instant);
        }
        .vp-btn-active {
          color: var(--text-accent);
        }
        .vp-btn-active:hover {
          color: var(--text-accent);
        }

        .vp-time {
          color: var(--text-tertiary);
          font-size: var(--text-sm);
          font-family: var(--font-mono);
          margin-left: 8px;
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }

        .vp-volume {
          width: 80px;
          flex-shrink: 0;
        }
        .vp-volume-input::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 12px;
          height: 12px;
          border-radius: var(--radius-full);
          background: var(--text-primary);
          cursor: pointer;
          box-shadow: var(--shadow-sm);
          transition: transform var(--dur-fast) var(--ease-out);
        }
        .vp-volume-input:active::-webkit-slider-thumb { transform: scale(1.2); }
        .vp-volume-input::-moz-range-thumb {
          width: 12px;
          height: 12px;
          border-radius: var(--radius-full);
          background: var(--text-primary);
          border: none;
          cursor: pointer;
        }
      `}</style>
    </div>
  );
};
