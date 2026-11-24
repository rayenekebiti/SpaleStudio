import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, History, Search, Terminal } from 'lucide-react';
import type { ProviderHistoryEntry, ProviderHistoryResult } from '../../../shared/agent-history-types';
import { plainTerminalText } from './agent-session-gui-model';
import { TranscriptMessage } from './TranscriptMessage';
import { useTerminalPalette } from './terminal-palette';
import { ResumeAgentHistoryButton } from './ResumeAgentHistoryButton';

export type HistorySource = 'studio' | 'claude' | 'codex' | 'opencode';
export function HistorySourcePicker({ source, onChange }: { source: HistorySource; onChange: (source: HistorySource) => void }) {
  return <label className="asg-source"><span>History source</span><select aria-label="History source" value={source} onChange={event => onChange(event.target.value as HistorySource)}><option value="studio">Studio sessions</option><option value="claude">Claude Code history</option><option value="codex">Codex history</option><option value="opencode">OpenCode history</option></select></label>;
}
interface PreviewPage extends ProviderHistoryResult { truncated?: boolean; pending?: boolean; }
const messageError = (error: unknown) => error instanceof Error ? error.message : String(error);

export function ProviderSessionHistory({ source, visible, onSourceChange }: { source: Exclude<HistorySource, 'studio'>; visible: boolean; onSourceChange: (source: HistorySource) => void }) {
  const [railOpen, setRailOpen] = useState(true);
  const [entries, setEntries] = useState<ProviderHistoryEntry[]>([]);
  const [offset, setOffset] = useState(0);
  const [listPage, setListPage] = useState<ProviderHistoryResult>({});
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ProviderHistoryEntry | null>(null);
  const [request, setRequest] = useState<{ cursor?: string; serial: number }>({ serial: 0 });
  const [previousCursors, setPreviousCursors] = useState<Array<string | undefined>>([]);
  const [page, setPage] = useState<PreviewPage | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const [readBusy, setReadBusy] = useState(false);
  const [listError, setListError] = useState('');
  const [readError, setReadError] = useState('');
  const [retryList, setRetryList] = useState(0);
  const listed = useMemo(() => entries.filter(entry => [entry.title, entry.cwd].join(' ').toLowerCase().includes(query.toLowerCase())), [entries, query]);
  const palette = useTerminalPalette();
  const messages = useMemo(() => (page?.messages ?? []).slice(0, 128).map(message => ({
    id: message.id, user: message.role === 'user',
    model: { key: message.id, kind: (message.role === 'user' ? 'input' : 'output') as 'input' | 'output', text: plainTerminalText(message.text.slice(0, 8192)),
      label: { user: 'You', assistant: 'Assistant', tool: 'Tool', system: 'System' }[message.role] },
  })), [page]);

  useEffect(() => { setSelected(null); setEntries([]); setPage(null); setOffset(0); setQuery(''); setRequest({ serial: 0 }); setPreviousCursors([]); setReadError(''); }, [source]);
  useEffect(() => { if (!visible) { setEntries([]); setPage(null); setListPage({}); } }, [visible]);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setListBusy(true); setListError('');
    void window.spalestudio.providerHistoryList({ provider: source, offset, limit: 30 }).then(result => {
      if (!cancelled) { setEntries((result.entries ?? []).slice(0, 30)); setListPage(result); }
    }).catch(error => { if (!cancelled) setListError(messageError(error)); }).finally(() => { if (!cancelled) setListBusy(false); });
    return () => { cancelled = true; };
  }, [visible, source, offset, retryList]);
  useEffect(() => {
    if (!visible || !selected || selected.provider !== source) return;
    let cancelled = false;
    setReadBusy(true); setReadError('');
    void window.spalestudio.providerHistoryRead({ provider: source, id: selected.id, cursor: request.cursor }).then(result => {
      if (!cancelled) setPage(result);
    }).catch(error => { if (!cancelled) setReadError(messageError(error)); }).finally(() => { if (!cancelled) setReadBusy(false); });
    return () => { cancelled = true; };
  }, [visible, source, selected, request]);
  const choose = (entry: ProviderHistoryEntry, button: HTMLButtonElement) => {
    setSelected(entry); setPage(null); setPreviousCursors([]); setRequest(value => ({ serial: value.serial + 1 }));
    if ((button.closest('.asg')?.clientWidth ?? 1000) <= 450) setRailOpen(false);
  };
  return <>
    {railOpen && <aside className="asg-rail" aria-label="Provider sessions"><div className="asg-rail-head"><strong>Sessions</strong><button type="button" aria-label="Hide provider sessions" onClick={() => setRailOpen(false)}><ChevronLeft size={15} /></button></div>
      <HistorySourcePicker source={source} onChange={onSourceChange} />
      <label className="asg-search"><Search size={13} /><input aria-label="Filter listed provider sessions" placeholder="Filter this page..." value={query} maxLength={256} onChange={event => setQuery(event.target.value)} /></label>
      <nav className="asg-session-list" aria-label="Provider session history">{listed.map(entry => <button key={entry.id} type="button" className={`asg-session${selected?.id === entry.id ? ' asg-session--selected' : ''}`} aria-pressed={selected?.id === entry.id} title={entry.cwd} onClick={event => choose(entry, event.currentTarget)}><span className="asg-session-meta"><span>{entry.provider}</span><span>{new Date(entry.updatedAt).toLocaleDateString()}</span></span><strong>{entry.title || 'Untitled session'}</strong></button>)}
        {listBusy && <p className="asg-muted" role="status">Loading provider sessions...</p>}{!listBusy && !listed.length && <p className="asg-muted">{query ? 'No matching sessions on this page.' : 'No saved sessions found for this provider.'}</p>}
      </nav>{listError && <div className="asg-error" role="alert">{listError}<button type="button" onClick={() => setRetryList(value => value + 1)}>Retry</button></div>}
      <div className="asg-list-pages"><button type="button" disabled={!offset || listBusy} aria-label="Previous provider sessions page" onClick={() => setOffset(value => Math.max(0, value - 30))}><ChevronLeft size={14} /></button><span>Provider-owned history</span><button type="button" disabled={!listPage.more || listPage.nextOffset == null || listBusy} aria-label="Next provider sessions page" onClick={() => setOffset(listPage.nextOffset ?? 0)}><ChevronRight size={14} /></button></div>
    </aside>}
    <div className="asg-main"><header className="asg-header"><button type="button" aria-label="Provider session history" aria-expanded={railOpen} onClick={() => setRailOpen(value => !value)}><History size={16} /></button><div className="asg-heading"><strong>{page?.title || selected?.title || `${source} history`}</strong><span>{source} / Read-only preview</span></div></header>
      <div className="asg-archive-notice"><span>Read-only provider history. Long messages are shown as previews.</span>{selected && <ResumeAgentHistoryButton key={`${selected.provider}:${selected.id}`} history={{ provider: selected.provider, nativeSessionId: selected.id, cwd: page?.cwd || selected.cwd, title: page?.title || selected.title }} />}<button type="button" onClick={() => onSourceChange('studio')}>Studio sessions</button></div>
      {readError && <div className="asg-error" role="alert">{readError}<button type="button" onClick={() => setRequest(value => ({ ...value, serial: value.serial + 1 }))}>Retry</button></div>}
      <div className="asg-transcript"><div className="asg-column">
        {selected && <div className="asg-page-controls"><button type="button" disabled={!previousCursors.length || readBusy} onClick={() => { setRequest(value => ({ cursor: previousCursors[previousCursors.length - 1], serial: value.serial + 1 })); setPreviousCursors(value => value.slice(0, -1)); }}><ChevronLeft size={12} /> Previous page</button><button type="button" disabled={readBusy} onClick={() => setRequest(value => ({ ...value, serial: value.serial + 1 }))}>Refresh</button><button type="button" disabled={!page?.more || !page.nextCursor || readBusy} onClick={() => { setPreviousCursors(value => [...value, request.cursor].slice(-64)); setRequest(value => ({ cursor: page?.nextCursor, serial: value.serial + 1 })); }}>Next page <ChevronRight size={12} /></button></div>}
        {page?.truncated && <p className="asg-muted">Some messages are shortened in this preview. The provider keeps the original history.</p>}
        {page?.pending && <p className="asg-muted" role="status">The provider is still writing this session. Refresh to check for more.</p>}
        {readBusy && !messages.length ? <p className="asg-empty" role="status">Loading history preview...</p> : messages.length ? messages.map(message => <TranscriptMessage key={message.id} className={message.user ? undefined : 'asg-provider-message'} message={message.model} palette={palette} />) : <div className="asg-empty"><Terminal size={25} /><h2>{selected ? 'No messages on this page' : 'Choose a saved session'}</h2><p>Browse conversations saved by {source} on this computer.</p></div>}
      </div></div>
    </div>
  </>;
}
