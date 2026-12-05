import React, { useCallback, useEffect, useState } from 'react';
import { Keyboard, AlertTriangle, Loader } from 'lucide-react';
import { useSpaleSettingsStore } from '../../stores/spale-settings-store';
import type { ShortcutMap } from '../../../shared/spale-settings-types';


const SHORTCUT_LABELS: Array<{ id: keyof ShortcutMap; label: string; desc: string }> = [
  { id: 'openClaudeTerminal', label: 'Open Claude Code terminal', desc: 'Launch the `claude` CLI in a terminal' },
];

const ShortcutRow: React.FC<{
  id: keyof ShortcutMap;
  label: string;
  desc: string;
}> = ({ id, label, desc }) => {
  const accelerator = useSpaleSettingsStore((s) => s.shortcutMap[id]);
  const setShortcut = useSpaleSettingsStore((s) => s.setShortcut);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(accelerator);
  const [conflict, setConflict] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    setDraft(accelerator);
  }, [accelerator]);

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const parts: string[] = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.metaKey) parts.push('Cmd');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    const key = e.key;
    if (!['Control', 'Meta', 'Alt', 'Shift'].includes(key)) {
      const named = key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key;
      parts.push(named);
      setDraft(parts.join('+'));
    }
  }, []);

  const handleSave = useCallback(async () => {
    if (!draft || draft === accelerator) {
      setEditing(false);
      return;
    }
    setChecking(true);
    setConflict(null);
    try {
      const result = await window.spalestudio.shortcutCheckConflict(draft);
      if (result.conflict) {
        setConflict(result.with || 'another shortcut');
        setChecking(false);
        return;
      }
    } catch {
    }
    await setShortcut(id, draft);
    setChecking(false);
    setEditing(false);
  }, [draft, accelerator, id, setShortcut]);

  return (
    <div className="settings-row">
      <div>
        <div className="settings-row-label">{label}</div>
        <div className="settings-row-desc">{desc}</div>
        {conflict && (
          <div className="settings-row-warning">
            <AlertTriangle size={12} /> Conflicts with {conflict}
          </div>
        )}
      </div>
      {editing ? (
        <div className="settings-row-control">
          <input
            className="input settings-input-chord"
            value={draft}
            readOnly
            autoFocus
            onKeyDown={onKeyDown}
            placeholder="Press keys…"
          />
          <button className="btn btn-primary btn-sm" onClick={handleSave} disabled={checking}>
            {checking ? <Loader size={13} className="spin" /> : 'Save'}
          </button>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => { setEditing(false); setDraft(accelerator); setConflict(null); }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          className="shortcut-chip"
          onClick={() => { setEditing(true); setConflict(null); }}
          title="Click to rebind"
        >
          <Keyboard size={12} /> {accelerator}
        </button>
      )}
    </div>
  );
};

export const GlobalShortcutsSection: React.FC = () => {
  const loaded = useSpaleSettingsStore((s) => s.loaded);
  const load = useSpaleSettingsStore((s) => s.load);
  const overlayOn = useSpaleSettingsStore((s) => s.overlay.enabled);
  const setOverlay = useSpaleSettingsStore((s) => s.setOverlay);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  return (
    <>
      <div className="settings-group-label">Global shortcuts</div>
      <p className="settings-page-note">
        Registered with the operating system, so they work even when SpaleStudio is not the
        focused window. Click a chord to rebind it.
      </p>
      {SHORTCUT_LABELS.map((s) => (
        <ShortcutRow key={s.id} id={s.id} label={s.label} desc={s.desc} />
      ))}

      <div className="settings-group-label">Overlay</div>
      <div className="settings-row">
        <div>
          <div className="settings-row-label">Overlay</div>
          <div className="settings-row-desc">
            A small panel with the clock and what your agents are doing, on top of whatever is
            on screen — including a game. Turn it off if you never want it, and the shortcut
            stops doing anything.
          </div>
        </div>
        <button
          className={`toggle ${overlayOn ? 'active' : ''}`}
          onClick={() => void setOverlay({ enabled: !overlayOn })}
          role="switch"
          aria-checked={overlayOn}
          aria-label="Overlay"
        />
      </div>
      {overlayOn && (
        <ShortcutRow
          id="toggleOverlay"
          label="Show the overlay"
          desc="Opens and closes it. Works from inside a game."
        />
      )}
    </>
  );
};
