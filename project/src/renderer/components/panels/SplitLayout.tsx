import React, { useCallback, useRef, useState } from 'react';
import { TerminalPanel } from '../terminal/TerminalPanel';
import { useTerminalStore } from '../../stores/terminal-store';
import type { PanelNode } from '../../../shared/types';

interface SplitLayoutProps {
  node: PanelNode;
  onRequestNewTerminal: () => void;
}

export const SplitLayout: React.FC<SplitLayoutProps> = ({ node, onRequestNewTerminal }) => {
  const { sessions } = useTerminalStore();
  const [ratio, setRatio] = useState(node.ratio || 0.5);
  const containerRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      isDragging.current = true;
      const startPos = node.direction === 'horizontal' ? e.clientX : e.clientY;
      const container = containerRef.current;
      if (!container) return;

      const containerRect = container.getBoundingClientRect();
      const containerSize =
        node.direction === 'horizontal' ? containerRect.width : containerRect.height;

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!isDragging.current) return;
        const currentPos =
          node.direction === 'horizontal' ? moveEvent.clientX : moveEvent.clientY;
        const containerStart =
          node.direction === 'horizontal' ? containerRect.left : containerRect.top;
        const newRatio = Math.max(0.15, Math.min(0.85, (currentPos - containerStart) / containerSize));
        setRatio(newRatio);
      };

      const handleMouseUp = () => {
        isDragging.current = false;
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.body.style.cursor =
        node.direction === 'horizontal' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';
    },
    [node.direction]
  );

  if (node.type === 'terminal' && node.terminalId) {
    const session = sessions.find((s) => s.id === node.terminalId);
    if (!session) return null;
    return <TerminalPanel session={session} onRequestNewTerminal={onRequestNewTerminal} />;
  }

  if (node.type === 'split' && node.children && node.children.length >= 2) {
    const isHorizontal = node.direction === 'horizontal';

    return (
      <div
        ref={containerRef}
        className={`split-layout ${isHorizontal ? 'horizontal' : 'vertical'}`}
      >
        <div
          className="split-pane"
          style={{
            [isHorizontal ? 'width' : 'height']: `calc(${ratio * 100}% - 2px)`,
          }}
        >
          <SplitLayout node={node.children[0]} onRequestNewTerminal={onRequestNewTerminal} />
        </div>

        <div
          className={`split-resizer ${isHorizontal ? 'horizontal' : 'vertical'} ${isDragging.current ? 'dragging' : ''}`}
          onMouseDown={handleMouseDown}
        />

        <div
          className="split-pane"
          style={{
            [isHorizontal ? 'width' : 'height']: `calc(${(1 - ratio) * 100}% - 2px)`,
          }}
        >
          <SplitLayout node={node.children[1]} onRequestNewTerminal={onRequestNewTerminal} />
        </div>
      </div>
    );
  }

  return null;
};
