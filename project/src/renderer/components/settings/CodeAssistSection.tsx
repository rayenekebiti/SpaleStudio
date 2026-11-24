import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useSettingsStore } from '../../stores/settings-store';
import { useSpaleSettingsStore } from '../../stores/spale-settings-store';
import { DEFAULT_SETTINGS } from '../../../shared/constants';
import type { CodeAssistSettings } from '../../../shared/types';

const MODES: Array<{ value: CodeAssistSettings['mode']; label: string; desc: string }> = [
  { value: 'conservative', label: 'Short', desc: 'Finishes the word or the line, never more.' },
  { value: 'balanced', label: 'A line at a time', desc: 'Finishes the line, and the next when it is obvious.' },
  { value: 'aggressive', label: 'Whole statements', desc: 'Finishes the statement or a small block.' },
];

export const CodeAssistSection: React.FC = () => {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const provider = useSpaleSettingsStore((s) => s.providers.ai);

  const assist: CodeAssistSettings = settings.codeAssist ?? DEFAULT_SETTINGS.codeAssist!;
  const set = useCallback(
    (patch: Partial<CodeAssistSettings>) => void updateSettings({ codeAssist: { ...assist, ...patch } }),
    [assist, updateSettings],
  );

  const [models, setModels] = useState<string[]>([]);
  const [current, setCurrent] = useState('');
  const [why, setWhy] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  const loadModels = useCallback(async () => {
    setLoading(true);
    try {
      const res = await window.spalestudio.aiListModels?.();
      if (res) {
        setModels(res.models);
        setCurrent(res.current);
        setWhy(res.reason);
      }
    } catch {
      setWhy('The list could not be fetched.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadModels(); }, [loadModels, provider]);

  const pickModel = useCallback(async (model: string) => {
    setCurrent(model);
    try { await window.spalestudio.aiSetModel?.(model); } catch { }
  }, []);

  const aiOff = !assist.aiSuggestions;

  return (
    <>
      <div className="settings-group-label">Suggestions while you type</div>
      <p className="settings-page-note">
        Two separate things. The dropdown is built from the file you are in and the language
        you are writing — it is instant, it costs nothing and it works with no model at all.
        The grey text is the AI finishing your line; press Tab to take it, Esc to send it away.
      </p>

      <div className="settings-row">
        <div>
          <div className="settings-row-label">Autocomplete dropdown</div>
          <div className="settings-row-desc">
            Names from this file, plus the language&apos;s own keywords. Ctrl+Space opens it by hand.
          </div>
        </div>
        <button
          className={`toggle ${assist.autocomplete ? 'active' : ''}`}
          onClick={() => set({ autocomplete: !assist.autocomplete })}
          role="switch"
          aria-checked={assist.autocomplete}
          aria-label="Toggle the autocomplete dropdown"
        />
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-label">Offer without being asked</div>
          <div className="settings-row-desc">
            Off, nothing appears until you press Ctrl+Space.
          </div>
        </div>
        <button
          className={`toggle ${assist.automatic ? 'active' : ''}`}
          onClick={() => set({ automatic: !assist.automatic })}
          role="switch"
          aria-checked={assist.automatic}
          aria-label="Toggle suggesting without being asked"
        />
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-label">Let the AI finish lines</div>
          <div className="settings-row-desc">
            Sends the code around your cursor to the provider above, on a pause in typing.
            Off, nothing is sent and no request is made.
          </div>
        </div>
        <button
          className={`toggle ${assist.aiSuggestions ? 'active' : ''}`}
          onClick={() => set({ aiSuggestions: !assist.aiSuggestions })}
          role="switch"
          aria-checked={assist.aiSuggestions}
          aria-label="Toggle AI suggestions"
        />
      </div>

      <div className={`settings-row${aiOff ? ' settings-row--muted' : ''}`}>
        <div>
          <div className="settings-row-label">Show it as grey text</div>
          <div className="settings-row-desc">
            In the editor, ahead of the cursor. Off, the AI still answers in the panel but never
            writes ahead of you.
          </div>
        </div>
        <button
          className={`toggle ${assist.inlineSuggestions && !aiOff ? 'active' : ''}`}
          onClick={() => set({ inlineSuggestions: !assist.inlineSuggestions })}
          disabled={aiOff}
          role="switch"
          aria-checked={assist.inlineSuggestions}
          aria-label="Toggle inline grey suggestions"
        />
      </div>

      <div className={`settings-row${aiOff ? ' settings-row--muted' : ''}`}>
        <div>
          <div className="settings-row-label">How much it writes</div>
          <div className="settings-row-desc">
            {MODES.find((m) => m.value === assist.mode)?.desc}
          </div>
        </div>
        <div className="settings-row-control">
          <select
            className="select"
            value={assist.mode}
            disabled={aiOff}
            onChange={(e) => set({ mode: e.target.value as CodeAssistSettings['mode'] })}
            aria-label="How much the AI writes"
          >
            {MODES.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-label">SpaleAssist text size</div>
          <div className="settings-row-desc">
            {assist.assistFontSize ?? 13}px. The mark beside each reply follows it, so the
            panel keeps its proportions.
          </div>
        </div>
        <div className="settings-row-control">
          <input
            type="range"
            className="settings-range"
            aria-label="SpaleAssist text size"
            min={11}
            max={22}
            step={1}
            value={assist.assistFontSize ?? 13}
            onChange={(e) => set({ assistFontSize: parseInt(e.target.value) })}
          />
        </div>
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-row-label">Model</div>
          <div className="settings-row-desc">
            {models.length > 0
              ? 'What your provider currently offers, newest first.'
              : why || 'Pick a provider above and its models will be listed here.'}
          </div>
        </div>
        <div className="settings-row-control">
          <select
            className="select"
            value={current}
            disabled={models.length === 0}
            onChange={(e) => void pickModel(e.target.value)}
            aria-label="Model"
          >
            {models.length === 0 && <option value="">Nothing to choose</option>}
            {models.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <button
            className="btn btn-secondary"
            onClick={() => void loadModels()}
            disabled={loading}
            title="Ask the provider again"
            aria-label="Refresh the model list"
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} />
          </button>
        </div>
      </div>
    </>
  );
};
