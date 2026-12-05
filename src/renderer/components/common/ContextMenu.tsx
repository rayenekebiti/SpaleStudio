import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useOwnerDocument } from '../../lib/owner-document';

export interface ContextMenuItem {
  label?: string;
  icon?: React.ReactNode;
  shortcut?: string;
  onClick?: () => void;
  divider?: boolean;
  disabled?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

const STYLE_ID = 'zenith-context-menu-styles';

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .zenith-ctx-overlay {
      position: fixed;
      inset: 0;
      z-index: 99999;
    }

    .zenith-ctx-menu {
      position: fixed;
      z-index: 100000;
      min-width: 170px;
      background: var(--bg-secondary);
      border: 1px solid var(--border-primary);
      border-radius: 6px;
      padding: 3px 0;
      box-shadow: 0 6px 16px rgba(0, 0, 0, 0.3), 0 1px 4px rgba(0, 0, 0, 0.15);
      opacity: 0;
      transform: scale(0.97) translateY(-2px);
      transition: opacity 0.12s ease, transform 0.12s ease;
      pointer-events: none;
    }

    .zenith-ctx-menu.visible {
      opacity: 1;
      transform: scale(1) translateY(0);
      pointer-events: auto;
    }

    .zenith-ctx-item {
      display: flex;
      align-items: center;
      height: 24px;
      padding: 0 10px;
      font-size: 12px;
      color: var(--text-primary);
      cursor: pointer;
      gap: 6px;
      user-select: none;
      border: none;
      background: none;
      width: 100%;
      text-align: left;
      font-family: inherit;
      outline: none;
    }

    .zenith-ctx-item:hover:not(.disabled) {
      background: var(--bg-hover);
    }

    .zenith-ctx-item.disabled {
      opacity: 0.35;
      cursor: default;
    }

    .zenith-ctx-item-icon {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      flex-shrink: 0;
      opacity: 0.7;
    }

    .zenith-ctx-item-label {
      flex: 1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .zenith-ctx-item-shortcut {
      font-size: 11px;
      opacity: 0.4;
      margin-left: 20px;
      flex-shrink: 0;
    }

    .zenith-ctx-divider {
      height: 1px;
      background: var(--border-primary);
      margin: 3px 0;
    }
  `;
  document.head.appendChild(style);
}

export const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, items, onClose }) => {
  useSuppressNativeOverlay(true);
  const menuRef = useRef<HTMLDivElement>(null);
  const ownerDocument = useOwnerDocument();
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState({ x, y });

  useEffect(() => {
    injectStyles();
  }, []);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;

    const rect = menu.getBoundingClientRect();
    const vw = (ownerDocument.defaultView ?? window).innerWidth;
    const vh = (ownerDocument.defaultView ?? window).innerHeight;

    let adjustedX = x;
    let adjustedY = y;

    if (x + rect.width > vw) adjustedX = vw - rect.width - 8;
    if (y + rect.height > vh) adjustedY = vh - rect.height - 8;
    if (adjustedX < 8) adjustedX = 8;
    if (adjustedY < 8) adjustedY = 8;

    setPosition({ x: adjustedX, y: adjustedY });
    requestAnimationFrame(() => setVisible(true));
  }, [x, y]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    ownerDocument.addEventListener('keydown', onKey);
    return () => ownerDocument.removeEventListener('keydown', onKey);
  }, [onClose, ownerDocument]);

  const handleItemClick = (item: ContextMenuItem) => {
    if (item.disabled || !item.onClick) return;
    item.onClick();
    onClose();
  };

  return createPortal(
    <>
      <div className="zenith-ctx-overlay" onMouseDown={onClose} />
      <div
        ref={menuRef}
        className={`zenith-ctx-menu${visible ? ' visible' : ''}`}
        style={{ left: position.x, top: position.y }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {items.map((item, index) => (
          <React.Fragment key={index}>
            {item.divider ? (
              <div className="zenith-ctx-divider" />
            ) : (
              <button
                className={`zenith-ctx-item${item.disabled ? ' disabled' : ''}`}
                onClick={() => handleItemClick(item)}
                tabIndex={item.disabled ? -1 : 0}
              >
                {item.icon && <span className="zenith-ctx-item-icon">{item.icon}</span>}
                <span className="zenith-ctx-item-label">{item.label}</span>
                {item.shortcut && (
                  <span className="zenith-ctx-item-shortcut">{item.shortcut}</span>
                )}
              </button>
            )}
          </React.Fragment>
        ))}
      </div>
    </>,
    ownerDocument.body
  );
};
