import React, { useEffect, useMemo } from 'react';
import { Terminal } from 'lucide-react';


export interface TerminalGridProps {
  count: number;
  children: React.ReactNode;
}

export interface GridTemplate {
  cols: number;
  rows: number;
}

export function gridTemplateFor(count: number): GridTemplate {
  const n = Math.max(0, Math.floor(count));

  switch (n) {
    case 0:
      return { cols: 1, rows: 1 };
    case 1:
      return { cols: 1, rows: 1 };
    case 2:
      return { cols: 2, rows: 1 };
    case 4:
      return { cols: 2, rows: 2 };
    case 6:
      return { cols: 3, rows: 2 };
    case 8:
      return { cols: 4, rows: 2 };
    case 10:
      return { cols: 5, rows: 2 };
    case 12:
      return { cols: 4, rows: 3 };
    default: {
      const cols = Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      return { cols, rows };
    }
  }
}


const STYLE_ID = 'tgrid-styles';

const stylesheet = `
  .tgrid-root {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    background: var(--bg-primary);
    overflow: hidden;
  }

  .tgrid-grid {
    width: 100%;
    height: 100%;
    display: grid;
    gap: var(--space-2, 8px);
    padding: var(--space-2, 8px);
    box-sizing: border-box;
  }
  @media (min-width: 1280px) {
    .tgrid-grid { gap: var(--space-3, 12px); padding: var(--space-3, 12px); }
  }

  .tgrid-cell {
    min-width: 0;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  .tgrid-cell > * {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    width: 100%;
    height: 100%;
  }

  .tgrid-empty {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 24px;
    box-sizing: border-box;
    user-select: none;
    text-align: center;
  }
  .tgrid-empty-icon {
    width: 48px;
    height: 48px;
    border-radius: var(--radius-lg, 10px);
    background: var(--bg-tertiary);
    border: 1px solid var(--border-primary, var(--border));
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-tertiary);
  }
  .tgrid-empty-text {
    font-size: 13px;
    color: var(--text-tertiary);
    max-width: 320px;
    line-height: 1.5;
  }
`;


export const TerminalGrid: React.FC<TerminalGridProps> = ({ count, children }) => {
  useEffect(() => {
    if (!document.getElementById(STYLE_ID)) {
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = stylesheet;
      document.head.appendChild(el);
    }
  }, []);

  const { cols, rows } = useMemo(() => gridTemplateFor(count), [count]);

  if (count <= 0) {
    return (
      <div className="tgrid-root">
        <div className="tgrid-empty">
          <span className="tgrid-empty-icon">
            <Terminal size={22} strokeWidth={1.8} />
          </span>
          <span className="tgrid-empty-text">
            No terminals — launch one from the toolbar
          </span>
        </div>
      </div>
    );
  }

  const cells = React.Children.toArray(children).map((child, i) => (
    <div className="tgrid-cell" key={(child as React.ReactElement)?.key ?? i}>
      {child}
    </div>
  ));

  return (
    <div className="tgrid-root">
      <div
        className="tgrid-grid"
        style={{
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
        }}
      >
        {cells}
      </div>
    </div>
  );
};
