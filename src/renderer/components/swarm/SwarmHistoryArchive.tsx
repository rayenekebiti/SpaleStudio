import React, { useEffect, useRef, useState } from 'react';
import type { SwarmMessage, SwarmRecord } from '../../lib/swarm/types';
import { historyCall, historyProject, readHistory, type HistoryPage } from '../../lib/swarm/history';
import { foreignHistoryMessage } from '../../../shared/entity-names';

export function SwarmHistoryArchive({ swarm }: { swarm: SwarmRecord }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [detail, setDetail] = useState<SwarmMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const epoch = useRef(0);
  useEffect(() => () => { epoch.current++; }, [swarm.projectId, swarm.workspaceId]);
  const close = () => { epoch.current++; setOpen(false); setPage(null); setDetail(null); setBusy(false); };
  const load = async (before?: number) => {
    const mine = ++epoch.current;
    setOpen(true); setBusy(true); setError(null); setDetail(null);
    try {
      const next = await readHistory(swarm.projectId, swarm.workspaceId, before);
      if (mine === epoch.current) setPage(next);
    } catch (e) { if (mine === epoch.current) setError(String(e)); }
    finally { if (mine === epoch.current) setBusy(false); }
  };
  const full = async (message: SwarmMessage) => {
    const mine = ++epoch.current;
    setBusy(true); setError(null);
    try {
      const result = await historyCall('message', { projectId: historyProject(swarm.projectId), workspaceId: swarm.workspaceId, id: message.id });
      const full = result.message as SwarmMessage | null;
      if (full?.workspaceId && full.workspaceId !== swarm.workspaceId) throw new Error(foreignHistoryMessage('swarm'));
      if (mine === epoch.current) setDetail(full);
    } catch (e) { if (mine === epoch.current) setError(String(e)); }
    finally { if (mine === epoch.current) setBusy(false); }
  };
  return <div style={{ padding: '8px 12px' }}>
    {swarm.historyError && <p role="alert">{swarm.historyError}</p>}
    {!open ? <button type="button" className="ssv-link" onClick={() => void load()}>Browse saved message history</button> : <>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <strong>Saved history{page ? ' · ' + page.count + ' messages' : ''}</strong>
        <button type="button" disabled={busy} onClick={() => void load()}>Latest</button>
        <button type="button" disabled={busy || !page?.more} onClick={() => void load(page?.before)}>Earlier</button>
        <button type="button" onClick={close}>Close history</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {busy && <p>Loading saved history…</p>}
      <div style={{ maxHeight: '55vh', overflow: 'auto' }}>
        {detail ? <>
          <button type="button" onClick={() => setDetail(null)}>Back to page</button>
          <p><strong>{detail.fromAgentLabel}</strong> · {new Date(detail.timestamp).toLocaleString()}</p>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit' }}>{detail.content}</pre>
        </> : page?.messages.map(message => <article key={message.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
          <strong>{message.fromAgentLabel}</strong> → {message.toAgentLabel ?? 'swarm'} · {new Date(message.timestamp).toLocaleString()}
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: 'inherit' }}>{message.content}</pre>
          {message.historyLarge && <button type="button" disabled={busy} onClick={() => void full(message)}>Open full saved message</button>}
        </article>)}
      </div>
    </>}
  </div>;
}
