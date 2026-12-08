import { AgentSpeed } from '../chat/AgentSpeed';
import { HeldMessages } from '../chat/HeldMessages';
import { holdMessage, useHeldMessages } from '../../lib/held-messages';
import { subscribeTileConversations, tileConversation, tileTurnRunning } from '../../lib/tile-conversation';
import { useTranscriptScroll } from '../../hooks/useTranscriptScroll';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, History, Plus, Search, Terminal, X } from 'lucide-react';
import type { TerminalSession } from '../../../shared/types';
import type { AgentHistoryEntry } from '../../../shared/agent-history-types';
import { AGENT_CLI_BY_ID } from '../../../shared/agent-clis';
import { useTerminalStore } from '../../stores/terminal-store';
import { ContextMenu } from '../common/ContextMenu';
import { GUI_PAGE_BYTES, type GuiArchiveRecord } from './agent-session-gui-model';
import { ArchiveReplay, withoutRepeats, type ReplayedMessage } from './transcript-replay';
import { TranscriptMessage } from './TranscriptMessage';
import { useTerminalPalette } from './terminal-palette';
import { ChatComposer, ChipSelect } from './chat-composer';
import { slashCommandName } from '../../../shared/cli-slash-commands';
import { slashShowsTerminal, useSlashRows, type SlashAgent } from '../../lib/cli-slash-commands';
import { useSlashMenu } from '../chat/slash-menu';
import './agent-session-gui.css';
import { HistorySourcePicker, ProviderSessionHistory, type HistorySource } from './ProviderSessionHistory';
import { ResumeAgentHistoryButton } from './ResumeAgentHistoryButton';
import { pendingDrafts, saveDraft, MAX_AGENT_DRAFT_BYTES, draftByteLength, isAgentDraftCloseLocked, subscribeAgentDraftCloseLock, trackPendingAgentSend, observeAgentDraftRevision, replaceAgentDraftRevision, waitForAgentDraftSave } from './agent-session-gui-drafts';


type HistoryEntry = AgentHistoryEntry;
interface HistoryList { entries: HistoryEntry[]; more: boolean; nextBefore?: number | string | null; }
interface HistoryPage { records: GuiArchiveRecord[]; cursor: number; nextCursor: number; fileBytes: number; eof: boolean; requiredBytes?: number | null; }
type HistoryApi = (op: string, input: Record<string, unknown>) => Promise<unknown>;
async function historyApi<T>(op: string, input: Record<string, unknown>): Promise<T> {
  const api = (window.spalestudio as unknown as { agentSessionHistory?: HistoryApi }).agentSessionHistory;
  if (!api) throw new Error('Session storage is unavailable. Your draft stays here.');
  const result = await api(op, input);
  if (result && typeof result === 'object' && 'ok' in result && (result as { ok: boolean }).ok === false) throw new Error(String((result as { error?: string }).error || 'Session storage operation failed.'));
  if (result && typeof result === 'object' && 'error' in result && (result as { error?: unknown }).error) throw new Error(String((result as { error: unknown }).error));
  return result as T;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
export const providerLabel = (id: string | undefined | null): string => (id && AGENT_CLI_BY_ID[id]?.name) || (id ? id.charAt(0).toUpperCase() + id.slice(1) : 'Terminal');
const noSessions: TerminalSession[] = [];
const subscribeSessions = (notify: () => void) => (typeof useTerminalStore.subscribe === 'function' ? useTerminalStore.subscribe(notify) : () => {});
const readSessions = () => useTerminalStore.getState().sessions ?? noSessions;
const RETRY_SEND = /not ready|not been confirmed|is changing|could not be confirmed|still awaiting confirmation|Terminal is not ready/i;
const AUTO_SEND_ATTEMPTS = 40;
const AUTO_SEND_INTERVAL_MS = 1500;

export interface AgentSessionGuiProps {
  session: TerminalSession;
  archiveId?: string;
  visible?: boolean;
  historyOnly?: boolean;
  landing?: React.ReactNode;
  heading?: string;
  initialHistoryId?: string;
  rail?: 'always' | 'toggle' | 'none';
  showHeader?: boolean;
  notice?: React.ReactNode;
  composerControls?: React.ReactNode;
  queuedInput?: string;
  onQueuedInputSettled?: (outcome: 'sent' | 'kept') => void;
  onNewConversation?: () => void;
  onHistorySelect?: (archiveId: string) => void;
  onShowTerminal: () => void;
  onSend: (text: string) => Promise<void>;
  onInterrupt: () => void;
}

export const AgentSessionGui: React.FC<AgentSessionGuiProps> = ({ session, archiveId, visible = true, historyOnly = false, landing, heading, initialHistoryId, rail, showHeader = true, notice, composerControls, queuedInput, onQueuedInputSettled, onNewConversation, onHistorySelect, onShowTerminal, onSend, onInterrupt }) => {
  const closeLocked = useSyncExternalStore(subscribeAgentDraftCloseLock, isAgentDraftCloseLocked, isAgentDraftCloseLocked);
  const liveSessions = useSyncExternalStore(subscribeSessions, readSessions, readSessions);
  const railMode = rail ?? (historyOnly ? 'always' : 'toggle');
  const [historySource, setHistorySource] = useState<HistorySource>('studio');
  const currentId = historyOnly ? undefined : archiveId ?? session.archiveId;
  const [selected, setSelected] = useState<HistoryEntry | null>(null);
  const generationRequest = useRef(0);
  const generations = useMemo(() => [...new Set([...(session.historyArchiveIds ?? []), ...(archiveId || session.archiveId ? [archiveId || session.archiveId!] : [])])], [session.historyArchiveIds, archiveId, session.archiveId]);
  const [currentTitle, setCurrentTitle] = useState(session.name);
  const selectedId = historySource === 'studio' ? selected?.id ?? currentId : undefined;
  const isCurrent = historySource === 'studio' && !historyOnly && (!selected || selected.id === currentId);
  const [historyOpen, setHistoryOpen] = useState(railMode === 'always');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [before, setBefore] = useState<number | string | undefined>();
  const [previousPages, setPreviousPages] = useState<Array<number | string | undefined>>([]);
  const [listing, setListing] = useState<HistoryList>({ entries: [], more: false });
  const [listSerial, setListSerial] = useState(0);
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState('');
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [request, setRequest] = useState<{ tail?: boolean; cursor?: number; before?: number; serial: number }>({ tail: true, serial: 0 });
  const [following, setFollowing] = useState(true);
  const [readBusy, setReadBusy] = useState(false);
  const [readError, setReadError] = useState('');
  const [draft, setDraft] = useState('');
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [draftReload, setDraftReload] = useState(0);
  const [reloadingDraft, setReloadingDraft] = useState(false);
  const reloadInProgress = useRef(false);
  const [draftError, setDraftError] = useState('');
  const [saved, setSaved] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [autoSending, setAutoSending] = useState(false);
  const [documentVisible, setDocumentVisible] = useState(() => document.visibilityState !== 'hidden');
  const [intersecting, setIntersecting] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: HistoryEntry } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [renameError, setRenameError] = useState('');
  const surface = useRef<HTMLElement>(null);
  const active = visible && documentVisible && intersecting;
  const mounted = useRef(true);
  const liveId = useRef(currentId); liveId.current = currentId;
  const scroll = useRef<HTMLDivElement>(null);
  const stickToEnd = useRef(true);
  const draftValue = useRef(draft); draftValue.current = draft;
  const inputRevision = useRef(0);
  const queued = useRef<{ text: string; consumed: boolean; settled: boolean } | null>(null);
  const palette = useTerminalPalette();
  const [messages, setMessages] = useState<ReplayedMessage[]>([]);
  const newestScreen = useMemo(() => messages.filter(message => message.screen).at(-1)?.key, [messages]);
  const displayTitle = selected?.title || (historyOnly ? heading || 'Session history' : currentTitle || session.name) || 'Agent session';
  const provider = selected?.provider || session.cliId || 'Terminal';
  const agentBusy = useSyncExternalStore(subscribeTileConversations, () => tileTurnRunning(session.id, archiveId, provider), () => false);
  const agentNativeId = useSyncExternalStore(subscribeTileConversations, () => tileConversation(session.id, archiveId, provider), () => null);
  const providerName = providerLabel(selected?.provider || session.cliId);
  const liveByArchive = useMemo(() => {
    const map = new Map<string, TerminalSession>();
    for (const item of liveSessions) if (item.isActive && item.archiveId) map.set(item.archiveId, item);
    return map;
  }, [liveSessions]);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const node = surface.current;
    if (!node) return;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      setIntersecting(!!entry?.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const update = () => setDocumentVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  useEffect(() => { const timer = window.setTimeout(() => { setSearch(query.trim()); setBefore(undefined); setPreviousPages([]); }, 250); return () => window.clearTimeout(timer); }, [query]);

  useEffect(() => {
    setSelected(null); setCurrentTitle(session.name); setMessages([]); setPage(null); setFollowing(true);
    setRequest({ tail: true, serial: 0 }); setDraftLoaded(false); setSendError(''); setSending(false);
    setDraft(pendingDrafts.get(currentId ?? '')?.value ?? '');
    setDraftError(pendingDrafts.get(currentId ?? '')?.error ?? '');
    inputRevision.current = 0;
  }, [currentId]);

  useEffect(() => {
    if (!historyOnly || !initialHistoryId || !active || selected?.id === initialHistoryId) return;
    let cancelled = false;
    void historyApi<{ entry: HistoryEntry }>('get', { id: initialHistoryId }).then(result => {
      if (!cancelled && result.entry?.id === initialHistoryId) setSelected(result.entry);
    }).catch(error => { if (!cancelled) setReadError(errorText(error)); });
    return () => { cancelled = true; };
  }, [historyOnly, initialHistoryId, active]);

  useEffect(() => {
    if (!currentId || !active || draftLoaded) return;
    let cancelled = false;
    void historyApi<{ entry: HistoryEntry; draft?: string; draftRevision: number }>('get', { id: currentId }).then(result => {
      if (cancelled) return;
      observeAgentDraftRevision(currentId, result.draftRevision);
      const pending = pendingDrafts.get(currentId);
      setCurrentTitle(result.entry?.title || session.name);
      setDraft(pending?.value ?? result.draft ?? ''); setDraftLoaded(true); setDraftError(pending?.error ?? '');
    }).catch(error => { if (!cancelled) setDraftError(errorText(error)); });
    return () => { cancelled = true; };
  }, [currentId, active, draftLoaded, draftReload]);
  useEffect(() => () => { if (currentId && pendingDrafts.has(currentId)) void saveDraft(currentId).catch(() => {}); }, [currentId]);

  const persist = useCallback(async () => {
    if (!currentId || !pendingDrafts.has(currentId)) return;
    try {
      await saveDraft(currentId);
      if (mounted.current && liveId.current === currentId) { setDraftError(''); setSaved(!pendingDrafts.has(currentId)); }
    } catch (error) { if (mounted.current && liveId.current === currentId) { setDraftError(errorText(error)); setSaved(false); } }
  }, [currentId]);
  useEffect(() => {
    if (!draftLoaded || reloadingDraft || !currentId || !pendingDrafts.has(currentId)) return;
    const timer = window.setTimeout(() => { void persist(); }, 600);
    return () => window.clearTimeout(timer);
  }, [draft, draftLoaded, currentId, persist, reloadingDraft]);

  useEffect(() => {
    if (!active || !historyOpen || historySource !== 'studio') return;
    let cancelled = false;
    setListBusy(true); setListError('');
    void historyApi<HistoryList>('list', { limit: 30, before, search: search || undefined }).then(result => {
      if (!cancelled) setListing(result);
    }).catch(error => { if (!cancelled) setListError(errorText(error)); }).finally(() => { if (!cancelled) setListBusy(false); });
    return () => { cancelled = true; };
  }, [active, historyOpen, before, search, historySource, listSerial]);

  useEffect(() => {
    if (!active || !selectedId) return;
    let cancelled = false;
    let timer: number | undefined;
    let cursor: number | undefined;
    let engine = new ArchiveReplay();
    const stopped = () => cancelled || !mounted.current;
    const readPage = async (input: Record<string, unknown>, maxBytes = GUI_PAGE_BYTES): Promise<HistoryPage> => {
      let result = await historyApi<HistoryPage>('read', { id: selectedId, ...input, maxBytes });
      if (!stopped() && result.requiredBytes && result.requiredBytes > maxBytes && result.requiredBytes <= 128 * 1024) {
        result = await historyApi<HistoryPage>('read', { id: selectedId, ...input, maxBytes: 128 * 1024 });
      }
      if (result.requiredBytes && result.nextCursor === result.cursor) {
        throw new Error('This history record is too large to display. The saved archive is unchanged.');
      }
      return result;
    };
    const read = async (initial: boolean) => {
      if (stopped()) return;
      if (initial) setReadBusy(true);
      try {
        const result = await readPage(initial
          ? { tail: request.tail, cursor: request.cursor, before: request.before }
          : { cursor });
        if (stopped()) return;
        if (initial) {
          engine.dispose(); engine = new ArchiveReplay();
          let prefixCursor = 0;
          while (prefixCursor < result.cursor) {
            const prefix = await readPage({ cursor: prefixCursor }, Math.min(GUI_PAGE_BYTES, result.cursor - prefixCursor));
            if (stopped()) return;
            if (prefix.cursor !== prefixCursor) throw new Error('Saved history context has a gap.');
            const records = prefix.records.filter(record => record.endCursor !== undefined && record.endCursor <= result.cursor);
            const next = records.at(-1)?.endCursor;
            if (next === undefined || next <= prefixCursor) throw new Error('Saved history context could not be reconstructed.');
            await engine.append(records, stopped);
            if (stopped()) return;
            prefixCursor = next;
            await new Promise<void>(resolve => window.setTimeout(resolve, 0));
          }
        }
        if (stopped()) return;
        const messages = await engine.append(result.records, stopped);
        if (stopped()) return;
        cursor = result.nextCursor;
        setPage(result); setReadError(''); setMessages(withoutRepeats(messages));
      } catch (error) { if (!stopped()) { cursor = undefined; setReadError(errorText(error)); } }
      finally { if (!stopped()) { setReadBusy(false); if (following && isCurrent) timer = window.setTimeout(() => { void read(cursor === undefined); }, 1200); } }
    };
    void read(true);
    return () => { cancelled = true; engine.dispose(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [active, selectedId, request, following, isCurrent]);

  useEffect(() => { if (historySource !== 'studio') { setMessages([]); setPage(null); setListing({ entries: [], more: false }); } }, [historySource]);

  useTranscriptScroll(scroll, stickToEnd, active, 80);
  const showLatest = () => { stickToEnd.current = true; setFollowing(true); setRequest(old => ({ tail: true, serial: old.serial + 1 })); };
  const choose = (entry: HistoryEntry) => { onHistorySelect?.(entry.id); if (railMode === 'toggle' && (scroll.current?.closest('.asg')?.clientWidth ?? 1000) <= 450) setHistoryOpen(false); setSelected(entry.id === currentId ? null : entry); setMessages([]); setPage(null); setFollowing(true); setRequest(old => ({ tail: true, serial: old.serial + 1 })); };
  const chooseGeneration = async (id: string) => {
    const requestId = ++generationRequest.current;
    if (id === currentId) { setSelected(null); setMessages([]); setPage(null); showLatest(); return; }
    if (!generations.includes(id)) return;
    setReadBusy(true); setReadError('');
    try {
      const result = await historyApi<{ entry: HistoryEntry }>('get', { id });
      if (!mounted.current || generationRequest.current !== requestId) return;
      if (result.entry?.id !== id) throw new Error('This saved run is unavailable.');
      choose(result.entry);
    } catch (error) { if (mounted.current && generationRequest.current === requestId) setReadError(errorText(error)); }
    finally { if (mounted.current && generationRequest.current === requestId) setReadBusy(false); }
  };
  const changeDraft = (value: string) => {
    if (!currentId) return;
    inputRevision.current += 1; draftValue.current = value; setDraft(value); setSaved(false);
    pendingDrafts.set(currentId, { value });
    if (draftByteLength(value) > MAX_AGENT_DRAFT_BYTES) setDraftError('Draft exceeds 16 KiB. Shorten it before saving or sending.');
  };
  const reloadSavedDraft = async () => {
    if (!currentId || sending || reloadInProgress.current || isAgentDraftCloseLocked()) return;
    reloadInProgress.current = true; setReloadingDraft(true);
    try {
      const confirmed = await window.spalestudio.showConfirmDialog('Reload saved draft?', 'This replaces the text in this window with the saved draft. Local edits in this window will be discarded.', 'Reload saved draft');
      if (!confirmed || !mounted.current || liveId.current !== currentId || isAgentDraftCloseLocked()) return;
      await waitForAgentDraftSave(currentId);
      const result = await historyApi<{ entry: HistoryEntry; draft?: string; draftRevision: number }>('get', { id: currentId });
      if (!mounted.current || liveId.current !== currentId || isAgentDraftCloseLocked()) return;
      replaceAgentDraftRevision(currentId, result.draftRevision);
      inputRevision.current += 1; draftValue.current = result.draft ?? '';
      setDraft(result.draft ?? ''); setDraftLoaded(true); setSaved(true); setDraftError(''); setSendError('');
      setCurrentTitle(result.entry?.title || session.name);
    } catch (error) { if (mounted.current && liveId.current === currentId) setDraftError(errorText(error)); }
    finally { reloadInProgress.current = false; if (mounted.current) setReloadingDraft(false); }
  };
  const heldKey = `tile:${session.id}`;
  const held = useHeldMessages(heldKey, {
    ready: !agentBusy && !sending,
    deliver: onSend,
    onRestore: value => { changeDraft(draftValue.current ? `${value}\n${draftValue.current}` : value); void persist(); },
    onError: error => { if (mounted.current) setSendError(errorText(error)); },
  });
  const slashAgent = useMemo<SlashAgent>(() => ({ cli: session.cliId ?? '', cwd: session.cwd ?? '', local: !session.ssh }), [session.cliId, session.cwd, session.ssh]);
  const slashAgents = useMemo(() => (isCurrent && slashAgent.cli ? [slashAgent] : []), [isCurrent, slashAgent]);
  const slashRows = useSlashRows(slashAgents, draft.startsWith('/'));
  const slash = useSlashMenu({ text: draft, onText: value => { if (!reloadInProgress.current && !isAgentDraftCloseLocked()) changeDraft(value); }, rows: slashRows, disabled: !currentId || !draftLoaded || closeLocked || reloadingDraft });
  const send = async (auto = false): Promise<'sent' | 'retry' | 'blocked' | 'skipped'> => {
    const text = draftValue.current;
    if (!auto && agentBusy && text.trim() && isCurrent && !sending) {
      holdMessage(heldKey, text);
      changeDraft('');
      void persist();
      return 'sent';
    }
    if (reloadInProgress.current || isAgentDraftCloseLocked() || !text.trim() || sending || !isCurrent || !currentId || !draftLoaded || draftByteLength(text) > MAX_AGENT_DRAFT_BYTES) return 'skipped';
    const revision = inputRevision.current;
    setSending(true); setSendError('');
    return trackPendingAgentSend((async (): Promise<'sent' | 'retry' | 'blocked' | 'skipped'> => {
    try {
      try { await saveDraft(currentId); } catch (error) { if (mounted.current && liveId.current === currentId) setDraftError(errorText(error)); throw error; }
      await onSend(text);
      if (slashCommandName(text) && slashShowsTerminal(slashAgent, text)) onShowTerminal();
      if (!mounted.current || liveId.current !== currentId) return 'sent';
      if (inputRevision.current === revision) { changeDraft(''); void persist(); }
      showLatest();
      void historyApi<{ entry: HistoryEntry }>('get', { id: currentId }).then(result => { if (mounted.current && liveId.current === currentId) setCurrentTitle(result.entry?.title || session.name); }).catch(() => {});
      return 'sent';
    } catch (error) {
      const message = errorText(error);
      const retry = auto && RETRY_SEND.test(message);
      if (mounted.current && liveId.current === currentId && !retry) setSendError(message);
      return retry ? 'retry' : 'blocked';
    }
    finally { if (mounted.current && liveId.current === currentId) setSending(false); }
    })());
  };
  useEffect(() => {
    if (queuedInput && queued.current?.text !== queuedInput) queued.current = { text: queuedInput, consumed: false, settled: false };
    if (!queuedInput) queued.current = null;
  }, [queuedInput]);
  useEffect(() => {
    const pending = queued.current;
    if (!pending || pending.consumed || !currentId || !draftLoaded || !isCurrent) return;
    pending.consumed = true;
    if (!draftValue.current.trim()) changeDraft(pending.text);
    let cancelled = false;
    let attempts = 0;
    let timer: number | undefined;
    const settle = (outcome: 'sent' | 'kept') => { if (!pending.settled) { pending.settled = true; setAutoSending(false); onQueuedInputSettled?.(outcome); } };
    setAutoSending(true);
    const tick = async () => {
      if (cancelled || !mounted.current) return;
      attempts += 1;
      const outcome = await send(true);
      if (cancelled || !mounted.current) return;
      if (outcome === 'sent') { settle('sent'); return; }
      if (outcome === 'blocked' || outcome === 'skipped' || attempts >= AUTO_SEND_ATTEMPTS) {
        if (outcome === 'retry') setSendError('The agent did not become ready in time. Your message is kept as a draft; open Terminal to see what it is waiting for.');
        settle('kept'); return;
      }
      timer = window.setTimeout(() => { void tick(); }, AUTO_SEND_INTERVAL_MS);
    };
    timer = window.setTimeout(() => { void tick(); }, 800);
    return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer); };
  }, [currentId, draftLoaded, isCurrent]);

  const showExistingSession = () => {
    if (!selected) return;
    const state = useTerminalStore.getState();
    const existing = state.sessions.find(item => item.archiveId === selected.id);
    if (existing) { state.restoreSession(existing.id); state.setActive(existing.id); }
  };
  const hasExistingSession = selected && useTerminalStore.getState().sessions.some(item => item.archiveId === selected.id);
  const refreshList = () => setListSerial(value => value + 1);
  const startRename = (entry: HistoryEntry) => { setRenameError(''); setRenaming({ id: entry.id, value: entry.title || '' }); };
  const commitRename = async () => {
    if (!renaming) return;
    const name = renaming.value.trim();
    if (!name) { setRenameError('A chat needs a name.'); return; }
    try {
      await historyApi('update', { id: renaming.id, title: name });
      if (!mounted.current) return;
      if (renaming.id === currentId) setCurrentTitle(name);
      if (selected?.id === renaming.id) setSelected({ ...selected, title: name });
      setRenaming(null); refreshList();
    } catch (error) { if (mounted.current) setRenameError(errorText(error)); }
  };
  const forget = async (entry: HistoryEntry) => {
    const ok = await window.spalestudio.showConfirmDialog('Delete this chat from the list?', `"${entry.title || 'Untitled session'}" leaves the list. The terminal history file stays on this computer.`, 'Delete');
    if (!ok || !mounted.current) return;
    try {
      await historyApi('forget', { id: entry.id });
      if (!mounted.current) return;
      if (selected?.id === entry.id) { setSelected(null); setMessages([]); setPage(null); }
      refreshList();
    } catch (error) { if (mounted.current) setListError(errorText(error)); }
  };
  const newConversation = () => { onNewConversation?.(); setSelected(null); setHistorySource('studio'); setMessages([]); setPage(null); };
  const showLanding = !!landing && historyOnly && !selected;

  const railRow = (entry: HistoryEntry) => {
    const live = liveByArchive.get(entry.id);
    const isCurrentEntry = entry.id === currentId;
    const state = isCurrentEntry ? 'Current' : live ? 'Running' : new Date(entry.updatedAt).toLocaleDateString();
    if (renaming?.id === entry.id) {
      return <form key={entry.id} className="asg-session-rename" aria-label={`Rename ${entry.title || 'session'}`} onSubmit={event => { event.preventDefault(); void commitRename(); }}>
        <input aria-label="Chat title" maxLength={160} autoFocus value={renaming.value} onChange={event => setRenaming({ id: entry.id, value: event.target.value })} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setRenaming(null); } }} />
        <button type="submit" aria-label="Save chat title" disabled={!renaming.value.trim()}><Check size={12} /></button>
        <button type="button" aria-label="Cancel rename" onClick={() => setRenaming(null)}><X size={12} /></button>
        {renameError && <span className="asg-session-rename-error" role="alert">{renameError}</span>}
      </form>;
    }
    return <button type="button" key={entry.id} className={`asg-session${entry.id === selectedId ? ' asg-session--selected' : ''}`} aria-pressed={entry.id === selectedId} aria-haspopup="menu" title={`${entry.cwd || ''}${entry.cwd ? ' — ' : ''}right-click for actions`}
      onClick={() => choose(entry)} onContextMenu={event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, entry }); }}>
      <span className="asg-session-meta"><span>{providerLabel(entry.provider)}</span><span className={`asg-session-state${live || isCurrentEntry ? ' asg-session-state--active' : ''}`}>{(live || isCurrentEntry) && <i aria-hidden="true" />}{state}</span></span>
      <strong>{entry.title || 'Untitled session'}</strong>
    </button>;
  };

  return <section ref={surface} className={`asg asg--rail-${railMode}`} hidden={!visible} aria-label={heading || 'Agent session conversation'}>
    {historySource !== 'studio' ? <ProviderSessionHistory source={historySource} visible={active} onSourceChange={setHistorySource} /> : <>
    {historyOpen && <aside className="asg-rail" aria-label="Chats">
      <div className="asg-rail-head">
        <h2>Chats</h2>
        {railMode === 'toggle' && <button type="button" className="asg-rail-hide" aria-label="Hide chats" onClick={() => setHistoryOpen(false)}><ChevronLeft size={15} /></button>}
      </div>
      {(landing || onNewConversation) && <button type="button" className="asg-new-conversation" onClick={newConversation}><Plus size={13} /> New chat</button>}
      <HistorySourcePicker source={historySource} onChange={setHistorySource} />
      <label className="asg-search"><Search size={13} /><input aria-label="Search saved sessions" placeholder="Search chats…" maxLength={256} value={query} onChange={event => setQuery(event.target.value)} /></label>
      {!historyOnly && <button type="button" className="asg-current" onClick={() => { setSelected(null); showLatest(); }}><ChevronLeft size={12} /> Current session</button>}
      <nav className="asg-session-list" aria-label="Session history">
        {listing.entries.map(railRow)}
        {!listBusy && !listing.entries.length && <div className="asg-rail-empty"><p>{search ? 'No matching chats.' : 'No chats yet. Start one and it lands here.'}</p></div>}
        {listBusy && <p className="asg-muted" role="status">Loading chats…</p>}
      </nav>
      {listError && <p className="asg-error" role="alert">Storage error: {listError}</p>}
      <div className="asg-list-pages"><button type="button" disabled={!previousPages.length || listBusy} aria-label="Previous sessions page" onClick={() => { setBefore(previousPages[previousPages.length - 1]); setPreviousPages(value => value.slice(0, -1)); }}><ChevronLeft size={14} /></button><span>Saved on this computer</span><button type="button" disabled={!listing.more || listing.nextBefore == null || listBusy} aria-label="Next sessions page" onClick={() => { setPreviousPages(value => [...value, before].slice(-64)); setBefore(listing.nextBefore ?? undefined); }}><ChevronRight size={14} /></button></div>
    </aside>}
    <div className="asg-main">
      {showHeader && <header className="asg-header">
        {railMode === 'toggle' && <button type="button" className={historyOpen ? 'is-selected' : ''} title="Chats" aria-label="Chats" aria-expanded={historyOpen} onClick={() => setHistoryOpen(value => !value)}><History size={16} /></button>}
        <div className="asg-heading"><strong>{showLanding ? heading || 'New chat' : displayTitle}</strong><span>{showLanding ? 'Pick an agent. Then ask.' : `${providerName} · ${isCurrent ? 'Current session' : 'Saved session / Read only'}`}</span></div>
        {!historyOnly && <button type="button" className="asg-terminal-button" onClick={onShowTerminal}><Terminal size={14} /> Terminal</button>}
      </header>}
      {railMode !== 'none' && generations.length > 1 && <div className="asg-page-controls">
        <label>Session history <select aria-label="Saved terminal run" value={selectedId && generations.includes(selectedId) ? selectedId : ''}
          onChange={event => { void chooseGeneration(event.target.value); }}>
          <option value="" disabled>Choose a run</option>
          {generations.map((id, index) => <option key={id} value={id}>Run {index + 1}{id === currentId ? ' - Current' : index === generations.length - 1 ? ' - Latest saved' : ''}</option>)}
        </select></label>
      </div>}
      {!isCurrent && selected && <div className="asg-archive-notice"><span>Viewing a saved session</span>{hasExistingSession && <button type="button" onClick={showExistingSession}>Go to open session</button>}{!hasExistingSession && selected.nativeSessionId && <ResumeAgentHistoryButton key={selected.id} history={{ provider: selected.provider, nativeSessionId: selected.nativeSessionId, archiveId: selected.id, cwd: selected.cwd, title: selected.title }} />}{!historyOnly && <button type="button" onClick={() => { setSelected(null); showLatest(); }}>Return to current</button>}</div>}
      {readError && <div className="asg-error" role="alert">Storage error: {readError} <button type="button" onClick={() => setRequest(value => ({ ...value, serial: value.serial + 1 }))}>Retry</button></div>}
      {showLanding ? <div className="asg-draft-layout">
        <div className="asg-hero"><h1>What's on your mind?</h1><p>Pick an agent. Then ask.</p></div>
        {landing}
      </div> : <>
      <div className="asg-transcript" ref={scroll}>
        <div className="asg-column">
          {page && <div className="asg-page-controls"><button type="button" disabled={readBusy || page.cursor <= 0} onClick={() => { stickToEnd.current = false; setFollowing(false); setRequest(value => ({ before: page.cursor, tail: true, serial: value.serial + 1 })); }}><ArrowUp size={12} /> Earlier output</button>{!following && <button type="button" disabled={readBusy || page.eof} onClick={() => setRequest(value => ({ cursor: page.nextCursor, serial: value.serial + 1 }))}>Next page <ChevronRight size={12} /></button>}<button type="button" onClick={showLatest}><ArrowDown size={12} /> Latest</button></div>}
          {readBusy && !messages.length ? <p className="asg-empty" role="status">Loading saved output…</p>
            : messages.length ? messages.map(message => <TranscriptMessage key={`${message.kind}-${message.key}`} message={message} palette={palette} current={message.key === newestScreen} />)
            : queued.current && isCurrent ? null
            : <div className="asg-empty"><Terminal size={25} /><h2>{isCurrent ? 'Continue your session' : historyOnly && !selected ? 'Choose a saved session' : 'No saved output yet'}</h2><p>{isCurrent ? 'Messages go to the agent already running in this terminal.' : historyOnly && !selected ? 'Your chats stay on this computer after their terminals close.' : 'Output will appear here when it has been saved.'}</p></div>}
          {isCurrent && queued.current && !queued.current.settled && <article className="asg-user-message asg-user-message--pending"><pre>{queued.current.text}</pre><span className="asg-pending-note"><span aria-hidden="true"><i /><i /><i /></span>{autoSending ? 'Sending when the agent is ready…' : 'Waiting for the agent…'}</span></article>}
        </div>
      </div>
      {isCurrent && <div className="asg-composer-area">
        {notice}
        {(draftError || sendError) && <div className="asg-error" role="alert">{draftError ? `Storage error: ${draftError}` : sendError}{draftError && <button type="button" onClick={() => { if (draftLoaded) void persist(); else setDraftReload(value => value + 1); }}>{draftLoaded ? 'Retry save' : 'Retry load'}</button>}{draftError && <button type="button" disabled={sending || reloadingDraft || closeLocked} onClick={() => { void reloadSavedDraft(); }}>Reload saved draft</button>}</div>}
        <HeldMessages queue={held} canSendNow />
        {slash.menu}
        <ChatComposer value={draft} onChange={value => { if (!reloadInProgress.current && !isAgentDraftCloseLocked()) changeDraft(value); }} onSend={() => { void send(); }} onStop={() => { if (!isAgentDraftCloseLocked()) onInterrupt(); }}
          inputRef={slash.inputRef} onInputKeyDown={slash.onKey} onCaret={slash.onCaret}
          placeholder={currentId ? 'Ask anything…' : 'Preparing session history…'} disabled={!currentId || !draftLoaded} readOnly={closeLocked || reloadingDraft} sending={sending}
          sendDisabled={closeLocked || reloadingDraft || !draft.trim() || sending || !draftLoaded || draftByteLength(draft) > MAX_AGENT_DRAFT_BYTES} stopDisabled={closeLocked}
          ariaLabel="Message the current agent"
          controls={composerControls ?? <ChipSelect label="Agent" value={provider} rows={[{ id: provider, title: providerName }]} onSelect={() => {}} locked icon={<Terminal size={12} />} help="The agent running in this terminal" />}
          status={closeLocked ? 'Saving before close…' : saved ? <><Check size={11} /> Draft saved</> : draft ? 'Draft' : <AgentSpeed cli={provider} nativeId={agentNativeId} rootPath={session.cwd ?? ''} busy={agentBusy} />} />
      </div>}
      </>}
    </div>
    </>}
    {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
      { label: 'Rename…', onClick: () => startRename(menu.entry) },
      { label: 'Delete', disabled: menu.entry.id === currentId || liveByArchive.has(menu.entry.id), onClick: () => { void forget(menu.entry); } },
    ]} />}
  </section>;
};
