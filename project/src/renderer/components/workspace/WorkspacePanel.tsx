import React, { useCallback, useRef, useState } from 'react';
import {
  Terminal, ChevronUp, ChevronDown, ChevronLeft, ChevronRight,
  Maximize2, Minimize2, Rows, Columns,
} from 'lucide-react';
import { FileViewer } from '../files/FileViewer';
import { SplitLayout } from '../panels/SplitLayout';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useWorkspaceStore } from '../../stores/workspace-store';

interface WorkspacePanelProps {
  onRequestNewTerminal: () => void;
}

export const WorkspacePanel: React.FC<WorkspacePanelProps> = ({ onRequestNewTerminal }) => {
  const { openFiles, activeFilePath } = useFileExplorerStore();
  const { layout, sessions } = useTerminalStore();
  const {
    splitRatio, splitDirection,
    terminalCollapsed, editorCollapsed,
    setSplitRatio, setSplitDirection,
    toggleTerminal, toggleEditor,
    setFocusedPanel,
  } = useWorkspaceStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const hasFiles = openFiles.length > 0;
  const hasTerminals = sessions.length > 0 && layout !== null;

  const showEditorOnly = hasFiles && (!hasTerminals || terminalCollapsed);
  const showTerminalOnly = hasTerminals && (!hasFiles || editorCollapsed);
  const showBoth = hasFiles && hasTerminals && !terminalCollapsed && !editorCollapsed;

  if (!hasFiles && !hasTerminals) {
    return null;
  }

  if (showEditorOnly) {
    return (
      <div className="ws-panel ws-single" onClick={() => setFocusedPanel('editor')}>
        {hasTerminals && (
          <WorkspacePanelBar
            label="Terminal"
            icon={<Terminal size={12} />}
            collapsed={true}
            direction={splitDirection}
            onToggle={toggleTerminal}
            onDirectionChange={() => setSplitDirection(splitDirection === 'vertical' ? 'horizontal' : 'vertical')}
            position="bottom"
          />
        )}
        <div className="ws-pane-content">
          <FileViewer />
        </div>
      </div>
    );
  }

  if (showTerminalOnly) {
    return (
      <div className="ws-panel ws-single" onClick={() => setFocusedPanel('terminal')}>
        {hasFiles && (
          <WorkspacePanelBar
            label={`Editor (${openFiles.length})`}
            icon={null}
            collapsed={true}
            direction={splitDirection}
            onToggle={toggleEditor}
            onDirectionChange={() => setSplitDirection(splitDirection === 'vertical' ? 'horizontal' : 'vertical')}
            position="top"
          />
        )}
        <div className="ws-pane-content">
          <SplitLayout node={layout!} onRequestNewTerminal={onRequestNewTerminal} />
        </div>
      </div>
    );
  }


  const isVertical = splitDirection === 'vertical';

  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const containerSize = isVertical ? rect.height : rect.width;

    const handleMove = (ev: MouseEvent) => {
      const pos = isVertical ? ev.clientY - rect.top : ev.clientX - rect.left;
      const newRatio = Math.max(0.15, Math.min(0.85, pos / containerSize));
      setSplitRatio(newRatio);
    };

    const handleUp = () => {
      setIsDragging(false);
      document.removeEventListener('mousemove', handleMove);
      document.removeEventListener('mouseup', handleUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.addEventListener('mousemove', handleMove);
    document.addEventListener('mouseup', handleUp);
    document.body.style.cursor = isVertical ? 'row-resize' : 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const editorSize = `calc(${splitRatio * 100}% - 2px)`;
  const terminalSize = `calc(${(1 - splitRatio) * 100}% - 2px)`;

  return (
    <div
      ref={containerRef}
      className={`ws-panel ws-split ws-${isVertical ? 'vertical' : 'horizontal'}`}
    >
      <div
        className="ws-pane ws-pane-editor"
        style={{ [isVertical ? 'height' : 'width']: editorSize }}
        onClick={() => setFocusedPanel('editor')}
      >
        <div className="ws-pane-content">
          <FileViewer />
        </div>
        <WorkspacePanelBar
          label="Editor"
          collapsed={false}
          direction={splitDirection}
          onToggle={toggleEditor}
          onDirectionChange={() => setSplitDirection(isVertical ? 'horizontal' : 'vertical')}
          position="bottom"
          icon={null}
        />
      </div>

      <div
        className={`ws-resizer ws-resizer-${isVertical ? 'h' : 'v'} ${isDragging ? 'dragging' : ''}`}
        onMouseDown={handleResizeStart}
      />

      <div
        className="ws-pane ws-pane-terminal"
        style={{ [isVertical ? 'height' : 'width']: terminalSize }}
        onClick={() => setFocusedPanel('terminal')}
      >
        <WorkspacePanelBar
          label="Terminal"
          icon={<Terminal size={12} />}
          collapsed={false}
          direction={splitDirection}
          onToggle={toggleTerminal}
          onDirectionChange={() => setSplitDirection(isVertical ? 'horizontal' : 'vertical')}
          position="top"
        />
        <div className="ws-pane-content">
          <SplitLayout node={layout!} onRequestNewTerminal={onRequestNewTerminal} />
        </div>
      </div>
    </div>
  );
};


const WorkspacePanelBar: React.FC<{
  label: string;
  icon: React.ReactNode;
  collapsed: boolean;
  direction: 'vertical' | 'horizontal';
  onToggle: () => void;
  onDirectionChange: () => void;
  position: 'top' | 'bottom';
}> = ({ label, icon, collapsed, direction, onToggle, onDirectionChange, position }) => {
  return (
    <div className={`ws-panel-bar ws-panel-bar-${position}`}>
      <button className="ws-panel-bar-btn" onClick={onToggle} title={collapsed ? `Show ${label}` : `Hide ${label}`}>
        {icon}
        <span className="ws-panel-bar-label">{label}</span>
        {collapsed ? (
          direction === 'vertical' ? <ChevronDown size={12} /> : <ChevronRight size={12} />
        ) : (
          direction === 'vertical' ? <ChevronUp size={12} /> : <ChevronLeft size={12} />
        )}
      </button>
      <button
        className="ws-panel-bar-btn ws-panel-bar-dir"
        onClick={onDirectionChange}
        title={direction === 'vertical' ? 'Split horizontally' : 'Split vertically'}
      >
        {direction === 'vertical' ? <Columns size={12} /> : <Rows size={12} />}
      </button>
    </div>
  );
};
