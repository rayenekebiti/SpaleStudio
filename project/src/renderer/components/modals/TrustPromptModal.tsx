import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTrustStore } from '../../stores/trust-store';
import { readFolder, readingSentence, markersIn, type FolderReading } from '../../lib/project-markers';


const FolderMark: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3.2 18.7V6a1 1 0 0 1 1-1h4.4l2 2.5h9.2a1 1 0 0 1 1 1v10.2a1 1 0 0 1-1 1H4.2a1 1 0 0 1-1-1Z" />
  </svg>
);

const ROWS_SHOWN = 6;

export const TrustPromptModal: React.FC = () => {
  const { pendingPrompt, trustFolder, setReadOnly, dismissPrompt } = useTrustStore();
  const path = pendingPrompt?.path ?? '';
  const seed = pendingPrompt?.indicators;

  const [reading, setReading] = useState<FolderReading | null>(null);
  const [alwaysTrust, setAlwaysTrust] = useState(false);
  const trustBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => { setAlwaysTrust(false); }, [path]);

  useEffect(() => {
    if (!path) { setReading(null); return; }
    let live = true;
    setReading(seed?.length ? { state: 'found', markers: markersIn(seed), entries: seed.length } : null);
    void readFolder(path).then((r) => { if (live) setReading(r); });
    return () => { live = false; };
  }, [path]);

  const markerNames = reading?.markers.map((m) => m.name) ?? [];
  const record = Array.from(new Set([...(seed ?? []), ...markerNames]));

  const accept = useCallback(() => {
    if (path) trustFolder(path, record, alwaysTrust);
  }, [path, record.join('|'), trustFolder, alwaysTrust]);

  const readOnly = useCallback(() => {
    if (path) setReadOnly(path, record);
  }, [path, record.join('|'), setReadOnly]);

  useEffect(() => {
    if (path) trustBtn.current?.focus();
  }, [path]);

  useEffect(() => {
    if (!path) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismissPrompt();
        return;
      }
      if (e.key === 'Enter') {
        const el = e.target as HTMLElement | null;
        if (el && typeof el.closest === 'function' && el.closest('button, input')) return;
        e.preventDefault();
        accept();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [path, dismissPrompt, accept]);

  useSuppressNativeOverlay(!!pendingPrompt);
  if (!pendingPrompt) return null;

  const folderName = path.replace(/\\/g, '/').split('/').filter(Boolean).pop() || path;
  const rows = reading?.markers.slice(0, ROWS_SHOWN) ?? [];
  const hidden = (reading?.markers.length ?? 0) - rows.length;

  return (
    <div
      className="trust-ask-scrim"
      onMouseDown={(e) => { if (e.target === e.currentTarget) dismissPrompt(); }}
    >
      <div
        className="trust-ask"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trust-ask-title"
      >
        <h2 className="trust-ask-title" id="trust-ask-title">Trust this folder?</h2>

        <div className="trust-ask-folder">
          <FolderMark />
          <span className="trust-ask-name">{folderName}</span>
        </div>
        <div className="trust-ask-path" title={path}>{path}</div>

        <p className="trust-ask-say">
          Trusted means what is in it may run on this computer as you: build
          scripts, tasks, the agents you start.
        </p>

        <div className="trust-ask-found">
          {reading && rows.length > 0 && (
            <ul className="trust-ask-rows">
              {rows.map((m) => (
                <li className="trust-ask-row" key={m.name}>
                  <span className="trust-ask-file">{m.name}</span>
                  <span className="trust-ask-means">{m.means}</span>
                </li>
              ))}
              {hidden > 0 && (
                <li className="trust-ask-row trust-ask-rest">and {hidden} more</li>
              )}
            </ul>
          )}
          {reading && rows.length === 0 && (
            <p className="trust-ask-nothing">{readingSentence(reading)}</p>
          )}
        </div>

        <label className="trust-ask-remember">
          <input
            type="checkbox"
            checked={alwaysTrust}
            onChange={(e) => setAlwaysTrust(e.target.checked)}
            aria-describedby="trust-ask-remember-detail"
          />
          <span>
            <span className="trust-ask-remember-label">Always trust future folders</span>
            <span className="trust-ask-remember-detail" id="trust-ask-remember-detail">
              Open new folders as trusted without asking. Change this in Settings.
            </span>
          </span>
        </label>

        <div className="trust-ask-actions">
          <button
            ref={trustBtn}
            className="trust-ask-do"
            onClick={accept}
            title="Remembered for this folder. Settings, under Trusted folders, changes it later."
          >
            Trust and open
          </button>
          <button
            className="trust-ask-alt"
            onClick={readOnly}
            title="Remembered for this folder. Settings, under Trusted folders, changes it later."
          >
            Open read-only
          </button>
          <button className="trust-ask-alt" onClick={dismissPrompt}>
            Not now
          </button>
        </div>

        <p className="trust-ask-note">Read-only opens the files and runs nothing.</p>
      </div>
    </div>
  );
};


const trustStyles = document.createElement('style');
trustStyles.textContent = `
.trust-ask-scrim {
  position: fixed;
  inset: 0;
  background: var(--bg-overlay);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
  z-index: var(--z-modal);
  animation: spv-fade-in var(--dur-quick) var(--ease-out) both;
  -webkit-app-region: no-drag;
}

.trust-ask {
  width: max-content;
  max-width: min(410px, 100%);
  padding: var(--space-5);
  background: var(--glass-bg);
  backdrop-filter: var(--glass-blur);
  -webkit-backdrop-filter: var(--glass-blur);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  animation: spv-modal-in var(--dur-normal) var(--ease-out) both;
}

.trust-ask-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-snug);
  line-height: var(--leading-snug);
  color: var(--text-primary);
}

.trust-ask-folder {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-4);
  color: var(--text-tertiary);
}

.trust-ask-name {
  font-family: var(--font-mono);
  font-size: var(--text-base);
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.trust-ask-path {
  margin-top: var(--space-1);
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--text-quaternary);
  overflow-wrap: anywhere;
}

.trust-ask-say {
  margin: var(--space-4) 0 0;
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  color: var(--text-secondary);
}

.trust-ask-found {
  margin-top: var(--space-4);
  padding: var(--space-3);
  min-height: 38px;
  background: var(--bg-hover);
  border: 1px solid var(--border-secondary);
  border-radius: var(--radius-md);
}

.trust-ask-rows {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.trust-ask-row {
  display: flex;
  align-items: baseline;
  gap: var(--space-4);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}

.trust-ask-file {
  font-family: var(--font-mono);
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.trust-ask-means {
  margin-left: auto;
  color: var(--text-tertiary);
  white-space: nowrap;
}

.trust-ask-rest,
.trust-ask-nothing {
  margin: 0;
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--text-tertiary);
}

.trust-ask-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-top: var(--space-4);
  flex-wrap: wrap;
}

.trust-ask-remember {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  margin-top: var(--space-4);
  cursor: pointer;
}

.trust-ask-remember input {
  flex-shrink: 0;
  margin: var(--space-1) 0 0;
  accent-color: var(--accent-primary);
  cursor: pointer;
}

.trust-ask-remember input:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

.trust-ask-remember-label,
.trust-ask-remember-detail {
  display: block;
  line-height: var(--leading-normal);
}

.trust-ask-remember-label {
  color: var(--text-primary);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
}

.trust-ask-remember-detail {
  margin-top: var(--space-1);
  color: var(--text-tertiary);
  font-size: var(--text-sm);
}

.trust-ask-do,
.trust-ask-alt {
  padding: 7px 12px;
  border: none;
  border-radius: var(--radius-sm);
  font-family: var(--font-sans);
  font-size: var(--text-base);
  line-height: var(--leading-snug);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.trust-ask-do {
  margin-right: var(--space-2);
  background: var(--accent-muted);
  color: var(--text-accent);
  font-weight: var(--weight-semibold);
}

.trust-ask-do:hover {
  background: rgba(var(--accent-rgb), 0.26);
  color: var(--text-accent);
}

.trust-ask-alt {
  background: none;
  color: var(--text-secondary);
  font-weight: var(--weight-medium);
}

.trust-ask-alt:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.trust-ask-do:active,
.trust-ask-alt:active {
  background: var(--bg-press);
  transition-duration: var(--dur-instant);
}

.trust-ask button:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}

.trust-ask-note {
  margin: var(--space-3) 0 0;
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--text-quaternary);
}
`;
document.head.appendChild(trustStyles);
