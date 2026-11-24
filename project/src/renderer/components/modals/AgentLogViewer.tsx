import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { X, FolderOpen, Trash2, RefreshCw, Search, FileText, Clipboard, ChevronRight, Bot } from 'lucide-react';
import type { AgentLogSessionMeta, AgentLogEntry } from '../../../shared/types';
import './agent-log-viewer.css';

export const AgentLogViewer: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const [sessions, setSessions] = useState<AgentLogSessionMeta[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [entries, setEntries] = useState<AgentLogEntry[]>([]);
  const [query, setQuery] = useState('');
  const [dir, setDir] = useState('');
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [list, d] = await Promise.all([
        window.spalestudio.agentLogList(),
        window.spalestudio.agentLogGetDir(),
      ]);
      setSessions(list);
      setDir(d);
      setSelected((prev) => prev && list.some((s) => s.file === prev) ? prev : (list[0]?.file ?? null));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (open) void refresh(); }, [open, refresh]);

  useEffect(() => {
    if (!selected) { setEntries([]); return; }
    let cancelled = false;
    void window.spalestudio.agentLogRead(selected).then((res) => {
      if (!cancelled) setEntries(res?.entries ?? []);
    });
    return () => { cancelled = true; };
  }, [selected]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.text.toLowerCase().includes(q));
  }, [entries, query]);

  const fmtTime = (ts: number) => {
    try { return new Date(ts).toLocaleString(); } catch { return String(ts); }
  };
  const fmtSize = (n: number) => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

  const clearAll = useCallback(async () => {
    if (!window.confirm('Delete ALL saved agent logs? This cannot be undone.')) return;
    await window.spalestudio.agentLogClearAll();
    await refresh();
    setSelected(null);
    setEntries([]);
  }, [refresh]);

  const deleteOne = useCallback(async (file: string) => {
    await window.spalestudio.agentLogDelete(file);
    await refresh();
  }, [refresh]);

  useSuppressNativeOverlay(!!open);
  if (!open) return null;

  const selectedMeta = sessions.find((s) => s.file === selected) || null;

  return (
    <div className="alv-backdrop" onClick={onClose}>
      <div className="alv-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Agent input logs">
        <header className="alv-header">
          <div className="alv-title">
            <Bot size={18} />
            <div>
              <div className="alv-title-main">Agent Input Logs</div>
              <div className="alv-title-sub" title={dir}>{dir || 'Everything you send to your agents'}</div>
            </div>
          </div>
          <div className="alv-header-actions">
            <button className="alv-btn" onClick={() => void refresh()} title="Refresh"><RefreshCw size={15} /></button>
            <button className="alv-btn" onClick={() => void window.spalestudio.agentLogReveal()} title="Reveal folder"><FolderOpen size={15} /></button>
            <button className="alv-btn alv-btn-danger" onClick={() => void clearAll()} title="Clear all logs"><Trash2 size={15} /></button>
            <button className="alv-btn" onClick={onClose} title="Close"><X size={16} /></button>
          </div>
        </header>

        <div className="alv-body">
          <aside className="alv-sessions">
            {loading && sessions.length === 0 && <div className="alv-empty">Loading…</div>}
            {!loading && sessions.length === 0 && (
              <div className="alv-empty">
                <FileText size={26} opacity={0.4} />
                <p>No logs yet.</p>
                <span>Anything you type or paste into an agent will appear here.</span>
              </div>
            )}
            {sessions.map((s) => (
              <button
                key={s.file}
                className={`alv-session${s.file === selected ? ' active' : ''}`}
                onClick={() => setSelected(s.file)}
              >
                <div className="alv-session-top">
                  <span className="alv-session-name">{s.agentLabel}</span>
                  <span className="alv-session-count">{s.entryCount}</span>
                </div>
                <div className="alv-session-meta">{fmtTime(s.createdAt)}</div>
                <div className="alv-session-cwd" title={s.cwd}>{s.cwd || '—'}</div>
                <span
                  className="alv-session-del"
                  title="Delete this log"
                  onClick={(e) => { e.stopPropagation(); void deleteOne(s.file); }}
                >
                  <Trash2 size={13} />
                </span>
              </button>
            ))}
          </aside>

          <section className="alv-detail">
            <div className="alv-search">
              <Search size={14} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={selectedMeta ? `Search ${selectedMeta.entryCount} entries…` : 'Search…'}
                disabled={!selectedMeta}
              />
              {selectedMeta && <span className="alv-detail-size">{fmtSize(selectedMeta.sizeBytes)}</span>}
            </div>

            <div className="alv-entries">
              {!selectedMeta && <div className="alv-empty">Select a session to view what was sent.</div>}
              {selectedMeta && filtered.length === 0 && (
                <div className="alv-empty">{query ? 'No entries match your search.' : 'This session has no recorded input yet.'}</div>
              )}
              {filtered.map((e, i) => (
                <div key={i} className={`alv-entry alv-${e.kind}`}>
                  <div className="alv-entry-gutter">
                    {e.kind === 'paste' ? <Clipboard size={13} /> : <ChevronRight size={13} />}
                    <span className="alv-entry-time">{new Date(e.ts).toLocaleTimeString()}</span>
                  </div>
                  <pre className="alv-entry-text">{e.text}</pre>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
