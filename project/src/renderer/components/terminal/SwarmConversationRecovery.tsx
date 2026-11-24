import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ProviderHistoryEntry, ProviderHistoryResult } from '../../../shared/agent-history-types';
import { useSwarmStore } from '../../stores/swarm-store';
import { swarmController } from '../../lib/swarm/controller';
import { supportsNativeHistoryVerification } from '../../lib/native-history-capabilities';
import { clearSwarmTerminalReconnect, swarmTerminalOperatorOwner, type SwarmTerminalOperatorContext } from '../../lib/swarm/terminal-operator';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import './swarm-conversation-recovery.css';

type Provider = 'claude' | 'codex' | 'opencode';
const supported = (provider: string): provider is Provider => supportsNativeHistoryVerification(provider);
const providerName = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
const message = (error: unknown) => error instanceof Error ? error.message : 'The saved conversation could not be read.';
const ownerKey = (c: SwarmTerminalOperatorContext, archive: string) => JSON.stringify([c.projectId ?? null, c.workspaceId, c.swarmCreatedAt, c.agentId, archive]);

export function SwarmConversationRecovery({ context, expectedArchiveId, archiveCwd, onConnected }: {
  context: SwarmTerminalOperatorContext; expectedArchiveId: string; archiveCwd?: string; onConnected: () => void;
}) {
  const record = useSwarmStore(s => s.swarms[context.workspaceId]);
  const project = useSwarmStore(s => s.hydratedFor);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const owner = swarmTerminalOperatorOwner(context);
  const provider = owner?.agent.agentType;
  const cwd = archiveCwd || owner?.agent.cwd || owner?.swarm.rootPath || '';
  const key = ownerKey(context, expectedArchiveId) + JSON.stringify([provider, cwd, owner?.swarm.rootPath]);
  const open = openKey === key && !!owner && !!record && (project ?? null) === (context.projectId ?? null);
  useSuppressNativeOverlay(open);
  useEffect(() => { if (!open) setOpenKey(null); }, [key, open]);
  if (!owner || !provider || !supported(provider) || !expectedArchiveId) return null;
  return <>
    <button type="button" className="swarm-history-reconnect-link" onClick={event => { event.stopPropagation(); setOpenKey(key); }}>
      Choose saved conversation
    </button>
    {open && createPortal(<ConversationDialog key={key} context={context} expectedArchiveId={expectedArchiveId}
      provider={provider} cwd={cwd} nativeHint={owner.agent.nativeSessionId} onClose={() => setOpenKey(null)} onConnected={onConnected} />, document.body)}
  </>;
}

function ConversationDialog({ context, expectedArchiveId, provider, cwd, nativeHint, onClose, onConnected }: {
  context: SwarmTerminalOperatorContext; expectedArchiveId: string; provider: Provider; cwd: string; nativeHint?: string;
  onClose: () => void; onConnected: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const abort = useRef(new AbortController());
  const [offset, setOffset] = useState(0);
  const [previousOffsets, setPreviousOffsets] = useState<number[]>([]);
  const [list, setList] = useState<ProviderHistoryResult>({});
  const [listBusy, setListBusy] = useState(true);
  const [listError, setListError] = useState('');
  const [listRevision, setListRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ProviderHistoryEntry | null>(null);
  const [read, setRead] = useState<{ cursor?: string; revision: number }>({ revision: 0 });
  const [previous, setPrevious] = useState<Array<string | undefined>>([]);
  const [preview, setPreview] = useState<ProviderHistoryResult>({});
  const [readBusy, setReadBusy] = useState(false);
  const [readError, setReadError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');
  const [connected, setConnected] = useState(false);
  useLayoutEffect(() => {
    const scope = new AbortController(); abort.current = scope;
    const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal(); filter.current?.focus();
    return () => { scope.abort(); element?.close(); if (prior?.isConnected) prior.focus(); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setListBusy(true); setListError(''); setSelected(null); setPreview({});
    void window.spalestudio.providerHistoryList({ provider, cwd, offset, limit: 30 }).then(value => {
      if (!cancelled && !abort.current.signal.aborted) setList({ ...value, entries: (value.entries ?? []).filter(entry => entry.provider === provider && !!entry.id).slice(0, 30) });
    }).catch(error => { if (!cancelled) setListError(message(error)); }).finally(() => { if (!cancelled) setListBusy(false); });
    return () => { cancelled = true; };
  }, [provider, cwd, offset, listRevision]);
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setReadBusy(true); setReadError(''); setPreview({});
    void window.spalestudio.providerHistoryRead({ provider, id: selected.id, cursor: read.cursor }).then(value => {
      if (!cancelled && !abort.current.signal.aborted) setPreview({ ...value, messages: (value.messages ?? []).slice(0, 32).map(item => ({ ...item, text: item.text.slice(0, 4000) })) });
    }).catch(error => { if (!cancelled) setReadError(message(error)); }).finally(() => { if (!cancelled) setReadBusy(false); });
    return () => { cancelled = true; };
  }, [provider, selected, read]);
  const entries = [...(list.entries ?? [])].sort((a, b) => Number(b.id === nativeHint) - Number(a.id === nativeHint))
    .filter(entry => [entry.title, entry.cwd, entry.id].join(' ').toLowerCase().includes(query.toLowerCase()));
  const nextOffset = Number.isSafeInteger(list.nextOffset) && (list.nextOffset ?? 0) > offset ? list.nextOffset : undefined;
  const choose = (entry: ProviderHistoryEntry) => {
    setSelected(entry); setPrevious([]); setRead({ revision: read.revision + 1 }); setPreview({}); setConnectError('');
  };
  const changeListPage = (next: number) => { setSelected(null); setPreview({}); setListBusy(true); setOffset(next); };
  const connect = async () => {
    if (!selected || connecting || connected || abort.current.signal.aborted) return;
    setConnecting(true); setConnectError('');
    try {
      await swarmController.reconnectTerminalHistory(context, { nativeSessionId: selected.id, expectedArchiveId }, abort.current.signal);
      if (abort.current.signal.aborted) return;
      setConnected(true);
    } catch (error) { if (!abort.current.signal.aborted) setConnectError(message(error)); }
    finally { if (!abort.current.signal.aborted) setConnecting(false); }
  };
  const finish = () => {
    clearSwarmTerminalReconnect(context); onConnected(); onClose();
  };
  return <dialog ref={dialog} className={`swarm-history-reconnect${connected ? ' is-connected' : ''}`} aria-labelledby="swarm-history-reconnect-title"
    onCancel={event => { event.preventDefault(); connected ? finish() : onClose(); }}
    onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <header><div><h2 id="swarm-history-reconnect-title">Choose saved conversation</h2><p>{providerName[provider]} history on this computer</p></div>
      <button type="button" onClick={connected ? finish : onClose}>Close</button></header>
    {connected ? <div className="swarm-history-reconnect-success" role="status"><strong>Conversation connected</strong>
      <p>Your draft is kept. Press Enter in the terminal when you are ready to send it.</p>
      <button type="button" onClick={finish}>Back to terminal</button></div> : <>
      <p className="swarm-history-reconnect-notice">Choose the conversation that belongs to this agent. Connecting keeps your draft and does not start or send anything.</p>
      <div className="swarm-history-reconnect-grid">
        <section className="swarm-history-reconnect-list" aria-label="Saved conversations">
          <label>Filter this page<input ref={filter} value={query} maxLength={256} onChange={event => setQuery(event.target.value)} placeholder="Title, folder or session ID" /></label>
          <div className="swarm-history-reconnect-entries">
            {listBusy ? <p role="status">Loading saved conversations...</p> : listError ? <div role="alert"><p>{listError}</p><button type="button" onClick={() => setListRevision(value => value + 1)}>Retry list</button></div>
              : entries.length ? entries.map(entry => <button key={entry.id} type="button" aria-pressed={selected?.id === entry.id} disabled={connecting} onClick={() => choose(entry)}>
                <strong>{entry.title || 'Untitled conversation'}</strong><span>{entry.cwd || 'Folder not recorded'}</span><code>{entry.id}</code>
                <small>{entry.id === nativeHint ? 'Previously linked - confirm before connecting' : new Date(entry.updatedAt).toLocaleString()}</small>
              </button>) : <p>{query ? 'No matching conversations on this page.' : 'No saved conversations found.'}</p>}
          </div>
          <nav aria-label="Saved conversation pages"><button type="button" disabled={!previousOffsets.length || listBusy || connecting} onClick={() => { changeListPage(previousOffsets.at(-1)!); setPreviousOffsets(value => value.slice(0, -1)); }}>Previous</button>
            <span>Page {previousOffsets.length + 1}</span><button type="button" disabled={!list.more || nextOffset === undefined || listBusy || connecting} onClick={() => { setPreviousOffsets(value => [...value, offset].slice(-64)); changeListPage(nextOffset!); }}>Next</button></nav>
        </section>
        <section className="swarm-history-reconnect-preview" aria-label="Conversation preview">
          {!selected ? <p>Select a conversation to preview its messages.</p> : <>
            <h3>{selected.title || 'Untitled conversation'}</h3>
            <nav aria-label="Preview pages"><button type="button" disabled={!previous.length || readBusy} onClick={() => { setRead({ cursor: previous.at(-1), revision: read.revision + 1 }); setPrevious(value => value.slice(0, -1)); }}>Previous page</button>
              <button type="button" disabled={!preview.more || !preview.nextCursor || preview.nextCursor === read.cursor || readBusy} onClick={() => { setPrevious(value => [...value, read.cursor].slice(-64)); setRead({ cursor: preview.nextCursor, revision: read.revision + 1 }); }}>Next page</button></nav>
            {readBusy ? <p role="status">Loading preview...</p> : readError ? <div role="alert"><p>{readError}</p><button type="button" onClick={() => setRead(value => ({ ...value, revision: value.revision + 1 }))}>Retry preview</button></div>
              : preview.messages?.length ? preview.messages.map((item, index) => <article key={`${item.id}-${index}`}><small>{item.role === 'user' ? 'You' : item.role === 'assistant' ? 'Assistant' : item.role === 'tool' ? 'Tool' : 'System'}</small><pre>{item.text}</pre></article>) : <p>No messages on this page.</p>}
          </>}
        </section>
      </div>
      <footer>{connectError && <p role="alert">{connectError}</p>}<span>{selected ? `Selected: ${selected.title || selected.id}` : 'No conversation selected'}</span>
        <button type="button" onClick={onClose}>Cancel</button><button type="button" className="is-primary" disabled={!selected || connecting} onClick={() => void connect()}>{connecting ? 'Connecting...' : 'Connect conversation'}</button></footer>
    </>}
  </dialog>;
}
