import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  Check, ChevronDown, ChevronRight, Download, ExternalLink, FileText, Plus,
  RefreshCw, Trash2, Wifi,
} from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import type { McpServerView, McpSource, McpTool } from '../../../shared/types';
import { registerMcpSourceEditor, MCP_CONFIGURATION_CHANGED, getMcpAutomationBusy, subscribeMcpAutomation } from '../../lib/automation-mcp';


const STYLE_ID = 'spale-mcp-styles';
const stylesheet = `
  .mcp-src { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-bottom: 1px solid var(--border-secondary); }
  .mcp-src > svg { color: var(--text-quaternary); flex-shrink: 0; }
  .mcp-path { flex: 1; min-width: 0; font-family: var(--font-mono); font-size: 12px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mcp-src-foot { display: flex; align-items: center; gap: 8px; padding: 8px 10px; }
  .mcp-src-foot .spacer { flex: 1; }

  .mcp-tools { display: grid; gap: 8px; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }
  .mcp-tool { border-radius: var(--radius-md); background: var(--bg-secondary); border: 1px solid var(--border-primary); padding: 11px 12px; cursor: pointer; transition: border-color var(--dur-fast) var(--ease-out); }
  .mcp-tool:hover { border-color: var(--border-strong, var(--accent)); }
  .mcp-tool.is-missing { opacity: 0.6; cursor: default; }
  .mcp-tool b { display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 600; color: var(--text-primary); }
  .mcp-tool .cnt { font-size: 12px; color: var(--text-secondary); margin: 5px 0 3px; font-variant-numeric: tabular-nums; }
  .mcp-tool .pth { font-family: var(--font-mono); font-size: 10.5px; color: var(--text-quaternary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .mcp-matrix { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .mcp-matrix th { font-size: 9.5px; font-weight: 600; letter-spacing: var(--tracking-caps, 0.07em); text-transform: uppercase; color: var(--text-quaternary); text-align: center; padding: 9px 8px; border-bottom: 1px solid var(--border-primary); }
  .mcp-matrix th:first-child { text-align: left; padding-left: 14px; }
  .mcp-matrix td { padding: 10px 8px; text-align: center; border-bottom: 1px solid var(--border-secondary); }
  .mcp-matrix td:first-child { text-align: left; padding-left: 14px; color: var(--text-primary); font-weight: 550; }
  .mcp-matrix tr:last-child td { border-bottom: 0; }
  .mcp-matrix tr.is-off td:first-child { color: var(--text-quaternary); text-decoration: line-through; }
  .mcp-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--bg-tertiary); border: 1px solid var(--border-primary); }
  .mcp-dot.on { background: var(--success); border-color: var(--success); box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 18%, transparent); }
  .mcp-dot.drift { background: var(--warning); border-color: var(--warning); }
  .mcp-row-tools { display: inline-flex; gap: 2px; opacity: 0; transition: opacity var(--dur-fast) var(--ease-out); }
  .mcp-matrix tr:hover .mcp-row-tools { opacity: 1; }

  .mcp-editor { width: 100%; min-height: 220px; resize: vertical; padding: 12px; border: 1px solid var(--border-primary); border-radius: var(--radius-md); background: var(--bg-primary); color: var(--text-primary); font-family: var(--font-mono); font-size: 12px; line-height: 1.6; outline: none; }
  .mcp-editor:focus { border-color: var(--accent); }
  .mcp-error { margin-top: 6px; font-size: 12px; color: var(--danger); font-family: var(--font-mono); }
  .mcp-results { display: grid; gap: 6px; }
  .mcp-result { display: flex; align-items: center; gap: 10px; font-size: 12.5px; padding: 7px 10px; border-radius: var(--radius-sm); background: var(--bg-secondary); }
  .mcp-result b { min-width: 90px; color: var(--text-primary); }
  .mcp-result span { color: var(--text-secondary); }
  .mcp-result.is-err span { color: var(--danger); }
`;

export function useAgentIntegrationStyles() {
  useEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID; el.textContent = stylesheet;
    document.head.appendChild(el);
  }, []);
}

const TOOL_ORDER = ['claude-code', 'cursor', 'codex', 'cline', 'opencode'];
const SHORT: Record<string, string> = { 'claude-code': 'Claude', cursor: 'Cursor', codex: 'Codex', cline: 'Cline', opencode: 'OpenCode' };

export const McpServersSection: React.FC = () => {
  useAgentIntegrationStyles();
  const automationBusy = useSyncExternalStore(subscribeMcpAutomation, getMcpAutomationBusy);
  const toast = useToastStore.getState;
  const [source, setSource] = useState<McpSource | null>(null);
  const [tools, setTools] = useState<McpTool[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [draftErr, setDraftErr] = useState<string | null>(null);
  const [results, setResults] = useState<Array<{ tool: string; ok: boolean; skipped: boolean; skippedReason: string | null; written: number; error: string | null }> | null>(null);
  const [showAll, setShowAll] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, all] = await Promise.all([window.spalestudio.mcpGetSource(), window.spalestudio.mcpReadAll()]);
      setSource(s); setTools(all.tools); setDraft(s.rawText);
    } catch (e) {
      toast().addToast('error', e instanceof Error ? e.message : String(e));
    } finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { void load(); }, [load]);
  useLayoutEffect(() => editing ? registerMcpSourceEditor() : undefined, [editing]);
  useEffect(() => {
    const refresh = () => { if (!editing) void load(); };
    window.addEventListener(MCP_CONFIGURATION_CHANGED, refresh);
    return () => window.removeEventListener(MCP_CONFIGURATION_CHANGED, refresh);
  }, [editing, load]);

  const detected = tools.filter((t) => t.present).length;
  const enabledCount = source?.servers.filter((s) => s.enabled).length ?? 0;

  const matrix = useMemo(() => {
    const rows = new Map<string, { source: McpServerView | null; byTool: Record<string, McpServerView> }>();
    for (const s of source?.servers ?? []) rows.set(s.name, { source: s, byTool: {} });
    for (const t of tools) for (const s of t.servers) {
      const r = rows.get(s.name) ?? { source: null, byTool: {} };
      r.byTool[t.tool] = s; rows.set(s.name, r);
    }
    return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [source, tools]);

  const ensure = useCallback(async () => {
    await window.spalestudio.mcpEnsureSource();
    await load();
  }, [load]);

  const saveDraft = useCallback(async () => {
    try { JSON.parse(draft); } catch (e) { setDraftErr(e instanceof Error ? e.message : 'Not valid JSON'); return; }
    const res = await window.spalestudio.mcpSaveSource(draft);
    if (!res.ok) { setDraftErr('Could not save.'); return; }
    setDraftErr(null); setEditing(false);
    await load();
  }, [draft, load]);

  const sync = useCallback(async () => {
    setSyncing(true); setResults(null);
    try {
      const r = await window.spalestudio.mcpSyncAll();
      setResults(r.results);
      const wrote = r.results.filter((x) => x.ok && !x.skipped).length;
      toast().addToast('info', wrote ? `Synced ${r.canonicalCount} server${r.canonicalCount === 1 ? '' : 's'} into ${wrote} tool${wrote === 1 ? '' : 's'}.` : 'Nothing to sync.');
      await load();
    } catch (e) {
      toast().addToast('error', e instanceof Error ? e.message : String(e));
    } finally { setSyncing(false); }
  }, [load, toast]);

  const importFrom = useCallback(async (tool: McpTool) => {
    if (!tool.present) return;
    const r = await window.spalestudio.mcpImportToSource(tool.tool);
    if (!r.ok) { toast().addToast('error', `Could not import from ${tool.displayName}.`); return; }
    toast().addToast('info', `Imported ${r.imported ?? 0} from ${tool.displayName}${r.skipped ? `, ${r.skipped} already there` : ''}.`);
    await load();
  }, [load, toast]);

  const toggle = useCallback(async (name: string, on: boolean) => {
    await window.spalestudio.mcpSetSourceServerEnabled(name, on);
    await load();
  }, [load]);

  const remove = useCallback(async (name: string) => {
    const ok = await window.spalestudio.showConfirmDialog('Remove server', `Remove "${name}" from the source file? Tools that already have it keep it — sync never deletes.`, 'Remove');
    if (!ok) return;
    await window.spalestudio.mcpDeleteSourceServer(name);
    await load();
  }, [load]);

  const addServer = useCallback(async () => {
    const name = await window.spalestudio.showInputDialog('New MCP server', 'Name (as the tools will see it)', '');
    if (!name) return;
    const url = await window.spalestudio.showInputDialog('Server address', 'HTTP URL, or leave empty for a command', '');
    let entry: Record<string, unknown>;
    if (url) {
      entry = { type: 'http', url };
    } else {
      const cmd = await window.spalestudio.showInputDialog('Command', 'e.g. npx -y @some/mcp-server', '');
      if (!cmd) return;
      const [command, ...args] = cmd.trim().split(/\s+/);
      entry = { command, args };
    }
    const r = await window.spalestudio.mcpUpsertSourceServer(name, entry);
    if (!r.ok) { toast().addToast('error', 'Could not add the server.'); return; }
    await load();
  }, [load, toast]);

  const verify = useCallback(async (s: McpServerView) => {
    if (!s.url) { toast().addToast('info', 'Only HTTP servers can be checked from here.'); return; }
    const r = await window.spalestudio.mcpVerifyConnection(s.url, s.headers?.Authorization?.replace(/^Bearer\s+/i, ''));
    toast().addToast(r.ok ? 'info' : 'error', r.ok ? `${s.name} answered.` : `${s.name}: ${r.reason ?? 'no answer'}`);
  }, [toast]);

  return (
    <>
      <div className="settings-group-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span>Source</span>
        <span style={{ flex: 1 }} />
        <button className="btn btn-secondary btn-sm" type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={13} /> Refresh</button>
        <button className="btn btn-primary btn-sm" type="button" onClick={() => void sync()} disabled={syncing || !source?.exists || enabledCount === 0 || detected === 0}>
          {syncing ? 'Syncing…' : 'Sync'} {enabledCount} → {detected} tool{detected === 1 ? '' : 's'}
        </button>
      </div>

      <div className="settings-card">
        <div className="mcp-src">
          <FileText size={14} />
          <span className="mcp-path">{source?.path ?? '…'}</span>
          <span className={`settings-pill ${source?.exists ? (source.parseError ? 'warn' : 'ok') : 'warn'}`}>
            {!source ? '…' : !source.exists ? 'Not created' : source.parseError ? 'Parse error' : `${source.servers.length} server${source.servers.length === 1 ? '' : 's'}`}
          </span>
        </div>
        <div className="mcp-src-foot">
          {source?.exists ? (
            <>
              <button className="btn btn-secondary btn-sm" type="button" disabled={automationBusy || loading} onClick={() => { if (getMcpAutomationBusy() || loading) return; setEditing((v) => !v); setDraft(source.rawText); setDraftErr(null); }}>
                {editing ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {editing ? 'Hide file' : 'Edit file'}
              </button>
              <button className="btn btn-secondary btn-sm" type="button" onClick={() => void window.spalestudio.mcpOpenSourceFile()}><ExternalLink size={13} /> Open</button>
              <button className="btn btn-secondary btn-sm" type="button" onClick={() => void addServer()}><Plus size={13} /> Add server</button>
            </>
          ) : (
            <button className="btn btn-primary btn-sm" type="button" onClick={() => void ensure()}>Create file</button>
          )}
          <span className="spacer" />
          <span style={{ fontSize: 11.5, color: 'var(--text-quaternary)' }}>Import from a tool card below</span>
        </div>
        {editing && (
          <div style={{ padding: '0 10px 10px' }}>
            <textarea className="mcp-editor" value={draft} onChange={(e) => { setDraft(e.target.value); setDraftErr(null); }} spellCheck={false} />
            {(draftErr ?? source?.parseError) && <div className="mcp-error">{draftErr ?? source?.parseError}</div>}
            <div style={{ display: 'flex', gap: 8, marginTop: 8, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary btn-sm" type="button" onClick={() => { setEditing(false); setDraft(source?.rawText ?? ''); setDraftErr(null); }}>Cancel</button>
              <button className="btn btn-primary btn-sm" type="button" onClick={() => void saveDraft()}>Save</button>
            </div>
          </div>
        )}
      </div>

      <div className="settings-group-label" style={{ display: 'flex', alignItems: 'center' }}>
        <span>Tools</span><span style={{ flex: 1 }} />
        <span style={{ textTransform: 'none', letterSpacing: 0, fontSize: 11 }}>{detected} / {tools.length} detected</span>
      </div>
      <div className="mcp-tools">
        {[...tools].sort((a, b) => TOOL_ORDER.indexOf(a.tool) - TOOL_ORDER.indexOf(b.tool)).map((t) => (
          <div
            key={t.tool}
            className={`mcp-tool${t.present ? '' : ' is-missing'}`}
            role={t.present ? 'button' : undefined}
            title={t.present ? `Import ${t.displayName}'s servers into the source file` : `${t.displayName} is not installed`}
            onClick={() => void importFrom(t)}
          >
            <b>{t.displayName} <span className={`settings-pill ${t.present ? 'ok' : 'warn'}`}>{t.present ? 'Found' : 'Missing'}</span></b>
            <div className="cnt">{t.present ? `${t.servers.length} server${t.servers.length === 1 ? '' : 's'}` : '—'}</div>
            <div className="pth" title={t.configPath}>{t.configPath.replace(/^C:\\Users\\[^\\]+/i, '~')}</div>
            {t.error && <div className="mcp-error">{t.error}</div>}
          </div>
        ))}
      </div>

      <div className="settings-group-label" style={{ display: 'flex', alignItems: 'center' }}>
        <span>Across tools</span><span style={{ flex: 1 }} />
        <span style={{ textTransform: 'none', letterSpacing: 0, fontSize: 11 }}>{matrix.length} unique</span>
      </div>
      <div className="settings-card" style={{ overflowX: 'auto' }}>
        {matrix.length === 0 ? (
          <div style={{ padding: 16, fontSize: 12.5, color: 'var(--text-quaternary)', textAlign: 'center' }}>No servers anywhere yet. Add one to the source, or import from a tool.</div>
        ) : (
          <table className="mcp-matrix">
            <thead><tr><th>Server</th><th>Source</th>{TOOL_ORDER.map((t) => <th key={t}>{SHORT[t]}</th>)}<th /></tr></thead>
            <tbody>
              {matrix.filter(([, r]) => showAll || r.source).map(([name, r]) => {
                const fp = r.source?.fingerprint;
                return (
                  <tr key={name} className={r.source && !r.source.enabled ? 'is-off' : ''}>
                    <td title={r.source ? `${r.source.transport} · ${r.source.command ?? r.source.url ?? ''}` : 'Only in tools — import to manage it'}>{name}</td>
                    <td>{r.source ? <span className={`mcp-dot ${r.source.enabled ? 'on' : ''}`} title={r.source.enabled ? 'In source, enabled' : 'In source, disabled'} /> : <span className="mcp-dot" />}</td>
                    {TOOL_ORDER.map((t) => {
                      const s = r.byTool[t];
                      const drift = s && fp && s.fingerprint !== fp;
                      return <td key={t}><span className={`mcp-dot ${s ? (drift ? 'drift' : 'on') : ''}`} title={s ? (drift ? 'Present, but differs from the source' : 'Present') : 'Not in this tool'} /></td>;
                    })}
                    <td>
                      <span className="mcp-row-tools">
                        {r.source?.url && <button className="btn-icon" type="button" title="Check it answers" onClick={() => void verify(r.source!)}><Wifi size={13} /></button>}
                        {r.source && <button className="btn-icon" type="button" title={r.source.enabled ? 'Disable (kept in file, not synced)' : 'Enable'} onClick={() => void toggle(name, !r.source!.enabled)}><Check size={13} /></button>}
                        {r.source && <button className="btn-icon" type="button" title="Remove from source" onClick={() => void remove(name)}><Trash2 size={13} /></button>}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12, color: 'var(--text-tertiary)' }}>
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show servers that are only in a tool
      </label>

      {results && (
        <>
          <div className="settings-group-label">Last sync</div>
          <div className="mcp-results">
            {results.map((r) => (
              <div key={r.tool} className={`mcp-result${r.ok ? '' : ' is-err'}`}>
                {r.ok ? <Check size={13} style={{ color: 'var(--success)' }} /> : <Download size={13} style={{ color: 'var(--danger)' }} />}
                <b>{SHORT[r.tool] ?? r.tool}</b>
                <span>{r.skipped ? r.skippedReason : r.ok ? `wrote ${r.written} server${r.written === 1 ? '' : 's'}` : r.error}</span>
              </div>
            ))}
          </div>
        </>
      )}

      <p className="settings-page-note" style={{ marginTop: 14 }}>
        Sync only ever adds. Each tool's config is copied to a <code>.spalestudio.bak</code> beside it before it is touched, and Codex keeps its comments.
      </p>
    </>
  );
};
