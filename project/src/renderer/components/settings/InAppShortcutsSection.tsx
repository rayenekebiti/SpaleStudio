import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useSettingsStore } from '../../stores/settings-store';
import { DEFAULT_SHORTCUTS } from '../../../shared/constants';
import type { ShortcutBinding } from '../../../shared/types';


const FIXED = new Set(['nextTerminal', 'prevTerminal']);

function chordFrom(e: React.KeyboardEvent): string | null {
  const key = e.key;
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key);
  return parts.join('+');
}

const Row: React.FC<{ binding: ShortcutBinding }> = ({ binding }) => {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(binding.keys);
  const [conflict, setConflict] = useState<string | null>(null);

  useEffect(() => { setDraft(binding.keys); }, [binding.keys]);

  const fixed = FIXED.has(binding.id);
  const fallback = DEFAULT_SHORTCUTS.find((d) => d.id === binding.id)?.keys;
  const changed = !!fallback && fallback !== binding.keys;

  const write = useCallback((keys: string) => {
    void updateSettings({
      shortcuts: settings.shortcuts.map((s) => (s.id === binding.id ? { ...s, keys } : s)),
    });
  }, [settings.shortcuts, binding.id, updateSettings]);

  const save = useCallback(() => {
    if (!draft || draft === binding.keys) { setEditing(false); return; }
    const taken = settings.shortcuts.find(
      (s) => s.id !== binding.id && s.keys.toLowerCase() === draft.toLowerCase(),
    );
    if (taken) { setConflict(taken.label); return; }
    write(draft);
    setEditing(false);
    setConflict(null);
  }, [draft, binding.keys, binding.id, settings.shortcuts, write]);

  return (
    <div className="settings-row">
      <div>
        <div className="settings-row-label">{binding.label}</div>
        {fixed && <div className="settings-row-desc">Fixed — cannot be rebound</div>}
        {conflict && (
          <div className="settings-row-warning">
            <AlertTriangle size={12} /> Already used by {conflict}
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
            placeholder="Press keys…"
            onKeyDown={(e) => {
              e.preventDefault();
              const chord = chordFrom(e);
              if (chord) { setDraft(chord); setConflict(null); }
            }}
          />
          <button className="btn btn-primary btn-sm" onClick={save}>Save</button>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => { setEditing(false); setDraft(binding.keys); setConflict(null); }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <div className="settings-row-control">
          {changed && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => fallback && write(fallback)}
              title={`Back to ${fallback}`}
            >
              <RotateCcw size={13} /> Reset
            </button>
          )}
          <button
            className={fixed ? 'shortcut-chip is-fixed' : 'shortcut-chip'}
            onClick={() => { if (!fixed) { setEditing(true); setConflict(null); } }}
            title={fixed ? 'Fixed — cannot be rebound' : 'Click to rebind'}
          >
            {binding.keys}
          </button>
        </div>
      )}
    </div>
  );
};

export const InAppShortcutsSection: React.FC = () => {
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts);

  const categories: string[] = [];
  for (const sc of shortcuts) if (!categories.includes(sc.category)) categories.push(sc.category);

  return (
    <>
      <div className="settings-group-label">In-app shortcuts</div>
      <p className="settings-page-note">
        Active while SpaleStudio has focus. Click a chord to change it.
      </p>

      {categories.map((category) => (
        <React.Fragment key={category}>
          <div className="settings-subgroup-label">{category}</div>
          {shortcuts
            .filter((sc) => sc.category === category)
            .map((sc) => <Row key={sc.id} binding={sc} />)}
        </React.Fragment>
      ))}
    </>
  );
};
