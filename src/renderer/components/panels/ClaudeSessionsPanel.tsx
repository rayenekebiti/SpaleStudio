import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { MessageSquare, Loader, RefreshCw, Search, FolderOpen, Cloud, Info } from 'lucide-react';
import type { ClaudeSessionSummary } from '../../../shared/types';
import { createCommandSession } from '../../lib/create-terminal-session';
import { useToastStore } from '../../stores/toast-store';
import './claude-sessions.css';


function relativeTime(ms: number): string {
  const diff = Date.now() - ms;
  const min = Math.round(diff / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString();
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const ClaudeSessionsPanel: React.FC = () => {
  const [sessions, setSessions] = useState<ClaudeSessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const addToast = useToastStore((s) => s.addToast);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSessions(await window.spalestudio.claudeSessionsList());
    } catch (err) {
      console.error('[SpaleStudio] Failed to list Claude sessions:', err);
      addToast('error', 'Could not read local Claude sessions');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) =>
      s.title.toLowerCase().includes(q) || s.projectPath.toLowerCase().includes(q));
  }, [sessions, query]);

  const resume = useCallback(async (s: ClaudeSessionSummary) => {
    try {
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(s.id)) throw new Error('Invalid session identifier');
      await createCommandSession({
        cli: 'claude', cliArgs: ['--resume', s.id],
        cwd: s.projectPath,
        name: s.title ? s.title.slice(0, 24) : 'Claude session',
      });
    } catch (err) {
      console.error('[SpaleStudio] Failed to resume session:', err);
      addToast('error', 'Could not open a terminal for that session');
    }
  }, [addToast]);

  const teleport = useCallback(async () => {
    try {
      await createCommandSession({ name: 'Teleport', cli: 'claude', cliArgs: ['--teleport'] });
    } catch (err) {
      console.error('[SpaleStudio] Failed to start teleport:', err);
      addToast('error', 'Could not open a terminal');
    }
  }, [addToast]);

  return (
    <div className="cls-panel">
      <div className="cls-toolbar">
        <div className="cls-search">
          <Search size={14} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sessions and folders"
            aria-label="Search Claude sessions"
            spellCheck={false}
          />
        </div>
        <button className="btn btn-secondary btn-sm" onClick={teleport} title="Pull a cloud session into a terminal">
          <Cloud size={14} /> Teleport
        </button>
        <button className="btn btn-secondary btn-sm" onClick={load} disabled={loading} title="Rescan">
          {loading ? <Loader size={14} className="spin" /> : <RefreshCw size={14} />}
        </button>
      </div>

      {loading && sessions.length === 0 ? (
        <div className="cls-empty"><Loader size={20} className="spin" /><span>Reading transcripts…</span></div>
      ) : filtered.length === 0 ? (
        <div className="cls-empty">
          <MessageSquare size={22} />
          <span>{query ? `Nothing matching “${query}”` : 'No Claude sessions on this machine yet'}</span>
        </div>
      ) : (
        <ul className="cls-list">
          {filtered.map((s) => (
            <li key={s.id} className="cls-item">
              <button className="cls-open" onClick={() => resume(s)} title={`Resume in a terminal — ${s.id}`}>
                <span className="cls-title">{s.title || <em>untitled session</em>}</span>
                <span className="cls-meta">
                  <FolderOpen size={12} />
                  <span className="cls-path" title={s.projectPath}>{s.projectPath}</span>
                  <span className="cls-dot">·</span>
                  <span>{relativeTime(s.modifiedMs)}</span>
                  <span className="cls-dot">·</span>
                  <span>{formatSize(s.sizeBytes)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="cls-note">
        <Info size={13} />
        <span>
          These are the sessions on this machine. claude.ai keeps its own history and does not
          sync with them — cloud work comes across one way, with Teleport.
        </span>
      </div>
    </div>
  );
};
