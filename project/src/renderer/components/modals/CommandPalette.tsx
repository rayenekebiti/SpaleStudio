import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useEffect, useRef } from 'react';
import {
  Terminal,
  Settings,
  Sun,
  Moon,
  Mic,
  Columns,
  Rows,
  Clock,
  Code2,
  Search,
  X,
} from 'lucide-react';
import { useCommandPaletteStore } from '../../stores/command-palette-store';
import type { PaletteItem } from '../../stores/command-palette-store';

const ICON_MAP: Record<string, React.ComponentType<any>> = {
  terminal: Terminal,
  settings: Settings,
  sun: Sun,
  moon: Moon,
  mic: Mic,
  columns: Columns,
  rows: Rows,
  clock: Clock,
  code: Code2,
  search: Search,
};

export const CommandPalette: React.FC = () => {
  const { isOpen, query, selectedIndex, close, setQuery, setSelectedIndex, getFilteredItems } =
    useCommandPaletteStore();
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = getFilteredItems();

  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus();
    }
  }, [isOpen]);


  useSuppressNativeOverlay(isOpen);
  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setSelectedIndex(Math.min(selectedIndex + 1, filtered.length - 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setSelectedIndex(Math.max(selectedIndex - 1, 0));
        break;
      case 'Enter':
        e.preventDefault();
        if (filtered[selectedIndex]) {
          filtered[selectedIndex].action();
          close();
        }
        break;
      case 'Escape':
        e.preventDefault();
        close();
        break;
    }
  };

  const groups = new Map<string, PaletteItem[]>();
  for (const item of filtered) {
    const list = groups.get(item.category) || [];
    list.push(item);
    groups.set(item.category, list);
  }

  return (
    <div className="command-palette-overlay" onClick={close}>
      <div className="command-palette animate-slide-down" onClick={(e) => e.stopPropagation()}>
        <div className="command-palette-input-row">
          <input
            ref={inputRef}
            className="command-palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type a command..."
            aria-label="Command palette search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <button
            type="button"
            className="command-palette-close"
            onClick={close}
            aria-label="Close command palette"
            title="Close"
          >
            <X size={18} />
          </button>
        </div>
        <div className="command-palette-results">
          {filtered.length === 0 ? (
            <div className="command-palette-empty">No results found</div>
          ) : (
            Array.from(groups.entries()).map(([category, items]) => (
              <div key={category}>
                <div className="command-palette-section">{category}</div>
                {items.map((item) => {
                  const globalIdx = filtered.indexOf(item);
                  const IconComponent = item.icon ? ICON_MAP[item.icon] : null;
                  return (
                    <div
                      key={item.id}
                      className={`command-palette-item ${globalIdx === selectedIndex ? 'selected' : ''}`}
                      onClick={() => {
                        item.action();
                        close();
                      }}
                      onMouseEnter={() => setSelectedIndex(globalIdx)}
                    >
                      {IconComponent && (
                        <IconComponent size={16} />
                      )}
                      <span>{item.label}</span>
                      {item.shortcut && (
                        <span className="command-palette-item-shortcut">{item.shortcut}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
