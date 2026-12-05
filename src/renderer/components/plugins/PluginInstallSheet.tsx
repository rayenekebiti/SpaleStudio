import React, { useEffect, useMemo, useRef, useState } from 'react';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import type { Plugin } from './catalogue';
import { configuredPlugin, initialInputs, validInput } from './plugin-configuration';
import { desiredEntry, argvOf } from './plugin-install';
import {
  ACTION_WORD, canInstall, connectLine, installedIn, removalChoices, toolChoices,
  type PluginDiff, type ToolChoice, type ToolView,
} from './plugin-install';


const TOOL_MARK: Record<string, string> = { 'claude-code': 'claude' };

export const PluginInstallSheet: React.FC<{
  plugin: Plugin;
  diff: PluginDiff;
  askForKey: boolean;
  tools: readonly ToolView[];
  canChoose: boolean;
  notice?: string | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onDocs: () => void;
  onConfirm: (key: string | null, tools: string[], values: Record<string, string>) => void;
}> = ({ plugin, diff: originalDiff, askForKey, tools, canChoose, notice, busy, error, onCancel, onDocs, onConfirm }) => {
  const [values, setValues] = useState(() => initialInputs(plugin));
  const effective = configuredPlugin(plugin, values);
  const diff = effective && originalDiff.kind !== 'remove' ? { ...originalDiff, after: JSON.stringify(desiredEntry(effective), null, 2), argv: argvOf(effective) } : originalDiff;
  const [key, setKey] = useState('');
  const [choices, setChoices] = useState<ToolChoice[]>(() => toolChoices(tools, diff.kind === 'install' ? plugin : undefined));
  const keyRef = useRef<HTMLInputElement>(null);
  const goRef = useRef<HTMLButtonElement>(null);

  const removing = diff.kind === 'remove';
  const existing = diff.kind === 'install' && installedIn(plugin, tools).length > 0;

  useEffect(() => {
    setChoices(removing ? removalChoices(plugin, tools) : toolChoices(tools, diff.kind === 'install' ? plugin : undefined));
  }, [tools, plugin, removing, diff.kind]);

  useEffect(() => {
    if (askForKey) keyRef.current?.focus();
    else goRef.current?.focus();
  }, [askForKey]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return;
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [busy, onCancel]);

  const title = existing ? `Manage ${plugin.name}` : diff.kind === 'remove'
    ? `Uninstall ${plugin.name}`
    : diff.kind === 'add-key'
      ? `Add the key for ${plugin.name}`
      : `${ACTION_WORD[diff.kind]} ${plugin.name}`;

  const chosen = useMemo(() => choices.filter((c) => c.chosen).map((c) => c.tool), [choices]);
  const ready = (removing || !!effective) && (!askForKey || key.trim().length > 0) && canInstall(choices, canChoose);

  useEffect(() => {
    let alive = true;
    if (plugin.inputs?.some(input => input.homePath)) {
      void window.spalestudio.getHomePath().then(home => {
        if (!alive) return;
        const platform = /Win/i.test(navigator.platform) ? 'windows' : /Mac/i.test(navigator.platform) ? 'mac' : 'linux';
        setValues(previous => { const next = { ...previous }; for (const input of plugin.inputs ?? []) {
          if (!next[input.id] && input.homePath) next[input.id] = home.replace(/[\\/]$/, '') + '/' + input.homePath[platform];
        } return next; });
      }).catch(() => {});
    }
    return () => { alive = false; };
  }, [plugin]);

  const toggle = (tool: string): void => {
    setChoices((prev) => prev.map((c) => (c.tool === tool && !c.disabled ? { ...c, chosen: !c.chosen } : c)));
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}
    >
      <div className="modal plg-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <div className="modal-title">{title}</div>
        </div>

        <div className="modal-body plg-sheet-body">
          <p className="plg-connect">{plugin.vendor} · {connectLine(plugin)}</p>

          {!removing && plugin.setup && <section className="plg-block">
            <p className="plg-block-head">Before the first connection</p>
            <ol className="plg-setup">{plugin.setup.map(step => <li key={step}>{step}</li>)}</ol>
          </section>}
          {!removing && plugin.inputs?.map(input => <section className="plg-block" key={input.id}>
            <label className="plg-field-label" htmlFor={'plg-' + input.id}>{input.label}</label>
            <div className="plg-path-field">
              <input id={'plg-' + input.id} className="plg-input" value={values[input.id] ?? ''} spellCheck={false}
                autoComplete="off" disabled={busy} aria-invalid={!!values[input.id] && !validInput(input, values[input.id])}
                onChange={event => setValues(previous => ({ ...previous, [input.id]: event.target.value }))} />
              {input.kind === 'file' && <button className="plg-text" type="button" disabled={busy} onClick={() => {
                void window.spalestudio.selectFile().then(file => { if (file) setValues(previous => ({ ...previous, [input.id]: file })); });
              }}>Browse</button>}
            </div>
            <p className="plg-block-note">{input.help}</p>
            {!!values[input.id] && !validInput(input, values[input.id]) && <p className="plg-error">{input.kind === 'file' ? 'Choose an absolute path to the expected file.' : 'Enter a valid project identifier.'}</p>}
          </section>)}
          {(removing || effective) && diff.argv && (
            <section className="plg-block">
              <p className="plg-block-head">The command your tools would run</p>
              <pre className="plg-code">{diff.argv.join(' ')}</pre>
              <p className="plg-block-note">
                SpaleStudio does not run it. It is written into each tool's config, and the tool
                starts it when it next needs the server.
              </p>
            </section>
          )}

          {diff.url && (
            <section className="plg-block">
              <p className="plg-block-head">The address your tools would call</p>
              <pre className="plg-code">{diff.url}</pre>
            </section>
          )}

          {plugin.note && <p className="plg-note">{plugin.note}</p>}

          <section className="plg-block">
            <p className="plg-block-head">What this does</p>
            <ul className="plg-writes">
              {diff.writes.map((line) => <li key={line}>{line}</li>)}
            </ul>
            {notice && <p className="plg-notice">{notice}</p>}
          </section>

          {askForKey && plugin.key && (
            <section className="plg-block">
              <label className="plg-field-label" htmlFor="plg-key">{plugin.key.label}</label>
              <input
                id="plg-key"
                ref={keyRef}
                className="plg-input"
                type="password"
                value={key}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && ready && !busy) onConfirm(key.trim(), chosen, values); }}
              />
              <p className="plg-block-note">{plugin.key.help}</p>
            </section>
          )}

          <section className="plg-block">
            <p className="plg-block-head">
              {removing
                ? (canChoose ? 'Remove it from' : 'The tools it will be removed from')
                : (canChoose ? 'Install it for' : 'The tools on this computer')}
            </p>
            {choices.length === 0 ? (
              <p className="plg-block-note">
                {removing
                  ? 'No tool on this computer holds it. Only SpaleStudio’s own entry is left to remove.'
                  : 'No MCP tool was found on this computer. The plugin is still added to SpaleStudio’s own file, and it reaches whatever you install later.'}
              </p>
            ) : (
              <div>
                {canChoose && choices.length > 1 && <label className="plg-tool plg-select-all">
                  <input className="plg-tick" type="checkbox" disabled={busy} checked={choices.filter(c => !c.disabled).length > 0 && choices.filter(c => !c.disabled).every(c => c.chosen)}
                    onChange={event => setChoices(previous => previous.map(c => c.disabled ? c : { ...c, chosen: event.target.checked }))} />
                  <span className="plg-tool-name">{removing ? 'Uninstall from all' : 'Select all available tools'}</span>
                </label>}
              <ul className="plg-tools">
                {choices.map((c) => (
                  <li key={c.tool}>
                    <label className="plg-tool">
                      <input
                        type="checkbox"
                        className="plg-tick"
                        checked={canChoose ? c.chosen : true}
                        disabled={!canChoose || busy || c.disabled}
                        onChange={() => toggle(c.tool)}
                      />
                      <span className="plg-tool-mark" aria-hidden="true">
                        <OpenMark kind={openMarkKind(TOOL_MARK[c.tool] ?? c.tool)} size={17} />
                      </span>
                      <span className="plg-tool-name">{c.displayName}{c.installed ? (c.turnedOff ? " - Installed, turned off" : " - Installed") : c.disabled ? " - Configuration unavailable" : ""}</span>
                    </label>
                  </li>
                ))}
              </ul>
              </div>
            )}
          </section>

          {(removing || effective) && <section className="plg-block">
            <p className="plg-block-head">
              {diff.before === null ? 'The entry it adds' : diff.after === null ? 'The entry it removes' : 'The entry it replaces'}
            </p>
            {diff.before !== null && (
              <>
                <p className="plg-block-sub">Now</p>
                <pre className="plg-code plg-code-was">{diff.before}</pre>
              </>
            )}
            {diff.after !== null && (
              <>
                {diff.before !== null && <p className="plg-block-sub">After</p>}
                <pre className="plg-code">{diff.after}</pre>
              </>
            )}
            {diff.secret && diff.after !== null && (
              <p className="plg-block-note">
                The key itself is not in there. That reference is swapped for the real value as each
                tool's own config is written, and never in SpaleStudio's file.
              </p>
            )}
          </section>}

          {error && <p className="plg-error">{error}</p>}
        </div>

        <div className="modal-footer plg-sheet-foot">
          <button type="button" className="plg-text plg-foot-start" onClick={onDocs} disabled={busy}>
            Documentation
          </button>
          <button type="button" className="plg-text" onClick={onCancel} disabled={busy}>Cancel</button>
          <button
            type="button"
            ref={goRef}
            className="plg-do plg-do--go"
            disabled={busy || !ready}
            onClick={() => onConfirm(askForKey ? key.trim() : null, chosen, values)}
          >
            {busy ? 'Working' : existing ? 'Add to selected tools' : ACTION_WORD[diff.kind]}
          </button>
        </div>
      </div>
    </div>
  );
};
