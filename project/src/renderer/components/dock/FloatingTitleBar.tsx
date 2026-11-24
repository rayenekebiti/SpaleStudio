import React from 'react';
import { Pin, PinOff, ArrowLeftToLine, Minus, Square, X } from 'lucide-react';

interface FloatingTitleBarProps {
  panelId: string;
  title: string;
  alwaysOnTop: boolean;
  onTogglePin: () => void;
  onDockBack: () => void;
  onMinimize: () => void;
  onMaximize: () => void;
  onClose: () => void;
}

export const FloatingTitleBar: React.FC<FloatingTitleBarProps> = ({
  title, alwaysOnTop, onTogglePin, onDockBack, onMinimize, onMaximize, onClose,
}) => {
  return (
    <div className="float-titlebar">
      <div className="float-titlebar-drag">
        <span className="float-titlebar-title">{title}</span>
      </div>
      <div className="float-titlebar-actions">
        <button
          className={`float-titlebar-btn ${alwaysOnTop ? 'active' : ''}`}
          onClick={onTogglePin}
          title={alwaysOnTop ? 'Unpin from top' : 'Pin on top'}
          aria-label={alwaysOnTop ? 'Unpin window' : 'Pin window'}
          aria-pressed={alwaysOnTop}
        >
          {alwaysOnTop ? <PinOff size={13} /> : <Pin size={13} />}
        </button>
        <button className="float-titlebar-btn" onClick={onDockBack} title="Dock back to main window">
          <ArrowLeftToLine size={13} />
        </button>
        <div className="float-titlebar-sep" />
        <button className="float-titlebar-btn" onClick={onMinimize} title="Minimize">
          <Minus size={13} />
        </button>
        <button className="float-titlebar-btn" onClick={onMaximize} title="Maximize">
          <Square size={11} />
        </button>
        <button className="float-titlebar-btn close" onClick={onClose} title="Close">
          <X size={14} />
        </button>
      </div>
    </div>
  );
};
