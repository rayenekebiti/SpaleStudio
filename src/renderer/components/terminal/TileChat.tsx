import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CircleAlert, MessageSquareText, SquareTerminal, X } from 'lucide-react';
import type { TerminalSession } from '../../../shared/types';
import type { ChatPendingSend } from '../../stores/chat-store';
import { AGENT_CLIS, AGENT_CLI_BY_ID } from '../../../shared/agent-clis';
import { useInstalledClis } from '../../lib/installed-clis';
import { sshComputer } from '../../stores/ssh-computers-store';
import { terminalArchiveId } from '../../lib/terminal-io';
import { seedTileConversation, settingPrompt, subscribeTileConversations, tileConversation, tileTurnRunning, watchTileConversations } from '../../lib/tile-conversation';
import { modelInUse, tileChatItems, type HistoryMessage } from './tile-chat-items';
import { TileModelChips, useTileModel } from './tile-model';
import { ChatTranscript } from '../chat/ChatTranscript';
import { ChatComposer, ChipSelect } from './chat-composer';
import { AgentSpeed } from '../chat/AgentSpeed';
import { AccountChip } from '../chat/AccountChip';
import { UsageLimitsChip } from '../chat/UsageLimits';
import { HeldMessages } from '../chat/HeldMessages';
import { TileAsk } from './TileAsk';
import { holdMessage, useHeldMessages } from '../../lib/held-messages';
import { ThreadsPanel, ThreadsShell } from '../chat/ChatThreads';
import { folderName, type ThreadPillKind } from '../chat/chat-threads-model';
import { useThreadMarks } from '../../lib/chat-thread-marks';
import { tileThreadKey, useTileThreads } from './tile-threads';
import { noteSaid, reportedMessages, subscribeTileReports } from '../../lib/tile-reports';
import { useSshLaunchStore } from '../../lib/ssh-launch';
import { useTerminalRemoteStore } from '../../stores/terminal-remote-store';
import './agent-session-gui.css';
import '../chat/chat-pane.css';


const READS_HISTORY = new Set(['claude', 'codex', 'opencode']);
const UNREADABLE = /not supported|unsupported|unknown provider|no reader/i;
const turnedDown = new Set<string>();
const KEEP_MESSAGES = 600;
const FIRST_LOAD_PAGES = 80;
const RUNNING_POLL_MS = 2_000;
const FIRST_SYNC_MS = [0, 250, 500, 750, 1000, 1500, 2000, 3000, 4000, 5000, 6000];

const TileThreadView = React.lazy(() => import('./TileThreadView').then(module => ({ default: module.TileThreadView })));
const providerNameOf = (id: string): string => AGENT_CLI_BY_ID[id]?.name ?? id;
const NOTHING_FOLDED: Record<string, true> = {};

export interface TileChatProps {
  session: TerminalSession;
  visible: boolean;
  asking: boolean;
  onSend: (text: string) => Promise<void>;
  onInterrupt: () => void;
  onShowTerminal: () => void;
  onSwitchCli?: (cli: string) => void;
}

function useRemoteClis(computerId: string | undefined, wanted: boolean): Record<string, boolean> | null {
  const [found, setFound] = useState<Record<string, boolean> | null>(null);
  useEffect(() => { setFound(null); }, [computerId]);
  useEffect(() => {
    const computer = sshComputer(computerId);
    if (!computer || !wanted) return undefined;
    let stop = false;
    void import('../../lib/ssh-remote').then(({ agentClisOn }) => agentClisOn(computer))
      .then(ids => { if (!stop) setFound(Object.fromEntries(ids.map(id => [id, true]))); }, () => { if (!stop) setFound({}); });
    return () => { stop = true; };
  }, [computerId, wanted]);
  return found;
}

const AgentChip: React.FC<{ provider: string; providerName: string; computerId?: string; onSwitch?: (cli: string) => void }> = ({ provider, providerName, computerId, onSwitch }) => {
  const [asked, setAsked] = useState(false);
  const local = useInstalledClis(asked && !computerId);
  const remote = useRemoteClis(computerId, asked);
  const installed = computerId ? remote : local;
  const where = computerId ? sshComputer(computerId)?.name : undefined;
  const rows = useMemo(() => {
    const listed = AGENT_CLIS.filter(cli => cli.id === provider || installed?.[cli.id])
      .map(cli => ({ id: cli.id, title: cli.name, detail: cli.id === provider ? 'Running in this tile' : undefined }));
    const base = listed.length ? listed : [{ id: provider, title: providerName }];
    return onSwitch && !installed ? [...base, { id: 'looking:other-clis', title: where ? `Looking on ${where}…` : 'Looking for other agent CLIs…', disabled: true }] : base;
  }, [installed, provider, providerName, onSwitch, where]);
  const locked = !onSwitch || (!!installed && rows.length < 2);
  const help = !onSwitch ? 'The agent running in this tile'
    : installed && rows.length < 2 ? (where ? `${where} has no other agent CLI` : 'No other agent CLI is installed') : 'Switch the agent CLI in this tile';
  return <span style={{ display: 'contents' }} onPointerDownCapture={() => setAsked(true)} onFocusCapture={() => setAsked(true)}>
    <ChipSelect label="Agent" value={provider} rows={rows} onSelect={id => { if (id !== provider && !id.startsWith('looking:')) onSwitch?.(id); }} locked={locked}
      icon={<SquareTerminal size={12} />} panelTitle={where ? `Agents on ${where}` : 'Agent in this tile'}
      panelDetail={where ? `Starts the chosen CLI on ${where}, in the same tile.` : 'Starts the chosen CLI here, in the same folder.'} help={help} />
  </span>;
};

export const TileChat: React.FC<TileChatProps> = ({ session, visible, asking, onSend, onInterrupt, onShowTerminal, onSwitchCli }) => {
  const remoteCli = useSshLaunchStore((state) => state.cliBySession[session.id]);
  const remoteEntry = useTerminalRemoteStore((state) => state.byId[session.id]);
  const provider = remoteCli ?? (session.cliId && session.cliId !== 'unknown' ? session.cliId : 'claude');
  const providerName = AGENT_CLI_BY_ID[provider]?.name ?? provider;
  const remoteName = remoteEntry ? (remoteEntry.seen.host || remoteEntry.remote.host || 'the other computer') : '';
  const archive = terminalArchiveId(session.id) ?? session.archiveId;
  useEffect(() => { watchTileConversations(); }, []);
  const nativeId = useSyncExternalStore(subscribeTileConversations,
    () => tileConversation(session.id, archive, provider), () => tileConversation(session.id, archive, provider));
  const turnRunning = useSyncExternalStore(subscribeTileConversations,
    () => tileTurnRunning(session.id, archive, provider), () => tileTurnRunning(session.id, archive, provider));
  const [messages, setMessages] = useState<HistoryMessage[]>([]);
  const [refused, setRefused] = useState(() => turnedDown.has(provider));
  const reported = !!remoteEntry || !READS_HISTORY.has(provider) || refused;
  const reports = useSyncExternalStore(subscribeTileReports, () => reportedMessages(session.id, archive), () => reportedMessages(session.id, archive));
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState('');
  const [running, setRunning] = useState(false);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<{ text: string; at: number } | null>(null);
  const [sendError, setSendError] = useState('');
  const cursor = useRef<string | undefined>(undefined);
  const reading = useRef(false);
  const again = useRef<'start' | 'more' | null>(null);
  const alive = useRef(true);
  const shown = useRef(visible);
  shown.current = visible;
  const synced = useRef(false);
  const firstSync = useRef<{ timer?: ReturnType<typeof setTimeout> } | null>(null);
  const showing = useRef<string | null>(null);
  showing.current = nativeId ? `${provider}\u0000${nativeId}` : null;
  const stopFirstSync = useCallback(() => {
    if (firstSync.current?.timer) clearTimeout(firstSync.current.timer);
    firstSync.current = null;
  }, []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; stopFirstSync(); }; }, [stopFirstSync]);

  useEffect(() => {
    if (!archive || nativeId) return undefined;
    let stop = false;
    void window.spalestudio.agentSessionHistory?.('get', { id: archive }).then(result => {
      const entry = result?.entry;
      if (!stop && entry?.id === archive && entry.provider === provider) seedTileConversation(session.id, archive, provider, entry.nativeSessionId);
    }).catch(() => { });
    return () => { stop = true; };
  }, [session.id, archive, provider, nativeId]);

  const refresh = useCallback(async (fromStart = false) => {
    if (!nativeId || reported) return;
    const conversation = `${provider}\u0000${nativeId}`;
    if (reading.current) { again.current = fromStart || again.current === 'start' ? 'start' : 'more'; return; }
    reading.current = true;
    try {
      let next = fromStart ? undefined : cursor.current;
      const fresh: HistoryMessage[] = [];
      for (let page = 0; page < (fromStart ? FIRST_LOAD_PAGES : 8); page++) {
        const result = await window.spalestudio.providerHistoryRead({ provider, id: nativeId, ...(next ? { cursor: next } : {}) });
        fresh.push(...(result.messages ?? []));
        if (result.nextCursor) next = result.nextCursor;
        if (!result.more) break;
      }
      if (!alive.current || showing.current !== conversation) return;
      cursor.current = next;
      if (fresh.length) synced.current = true;
      setReadError('');
      setMessages(previous => {
        const base = fromStart ? [] : previous;
        const seen = new Set(base.map(message => message.id));
        const merged = [...base, ...fresh.filter(message => !seen.has(message.id))];
        return merged.length > KEEP_MESSAGES ? merged.slice(-KEEP_MESSAGES) : merged;
      });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (UNREADABLE.test(why)) turnedDown.add(provider);
      if (alive.current && showing.current === conversation) { if (UNREADABLE.test(why)) setRefused(true); else setReadError(why); }
    } finally {
      reading.current = false;
      if (alive.current && showing.current === conversation) setLoaded(true);
      const queued = again.current;
      again.current = null;
      if (queued && alive.current) void latest.current(queued === 'start');
    }
  }, [nativeId, provider, reported]);
  const latest = useRef(refresh);
  latest.current = refresh;

  const startFirstSync = useCallback((after = false) => {
    if (!nativeId || reported || synced.current || !shown.current || !alive.current) return;
    stopFirstSync();
    const run: { timer?: ReturnType<typeof setTimeout> } = {};
    firstSync.current = run;
    let step = after ? 1 : 0;
    const tick = () => {
      if (firstSync.current !== run) return;
      if (synced.current || !shown.current || !alive.current) { stopFirstSync(); return; }
      void latest.current(cursor.current === undefined).finally(() => {
        if (firstSync.current !== run) return;
        step += 1;
        if (synced.current || step >= FIRST_SYNC_MS.length) { firstSync.current = null; return; }
        run.timer = setTimeout(tick, FIRST_SYNC_MS[step]);
      });
    };
    run.timer = setTimeout(tick, FIRST_SYNC_MS[step]);
  }, [nativeId, reported, stopFirstSync]);
  const latestStart = useRef(startFirstSync);
  latestStart.current = startFirstSync;

  useEffect(() => {
    cursor.current = undefined; synced.current = false; stopFirstSync();
    setMessages([]); setReadError(''); setLoaded(false);
    void refresh(true).finally(() => { latestStart.current(true); });
  }, [refresh, stopFirstSync]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = window.spalestudio.onClaudeHookEvent?.(({ agentId, event }) => {
      if (String(agentId ?? '').split('.')[0] !== session.id || event.parent_session_id) return;
      if (!archive || event.spale_archive_id !== archive) return;
      if ((typeof event.cli === 'string' ? event.cli : event.agent) !== provider) return;
      const name = String(event.hook_event_name ?? '');
      if (name === 'UserPromptSubmit' && !settingPrompt(event)) setRunning(true);
      if (name === 'Stop' || name === 'StopFailure' || name === 'SessionEnd' || name === 'Interrupt') setRunning(false);
      if (timer) clearTimeout(timer);
      timer = synced.current ? setTimeout(() => { void latest.current(); }, 250)
        : setTimeout(() => { latestStart.current(); }, 0);
    });
    return () => { off?.(); if (timer) clearTimeout(timer); };
  }, [session.id, archive, provider]);

  const busy = session.isActive !== false && (running || turnRunning);
  useEffect(() => {
    if (!visible || !(busy || pending)) return undefined;
    const timer = setInterval(() => { void latest.current(); }, RUNNING_POLL_MS);
    return () => clearInterval(timer);
  }, [visible, busy, pending]);
  useEffect(() => {
    if (!visible) { stopFirstSync(); return; }
    if (reading.current) return;
    if (synced.current) void refresh(); else startFirstSync();
  }, [visible, refresh, startFirstSync, stopFirstSync]);

  const said = useMemo<HistoryMessage[]>(() => (reported ? reports.map((message) => ({ id: message.id, role: message.role, text: message.text })) : messages), [reported, reports, messages]);
  const items = useMemo(() => tileChatItems(said, session.cwd), [said, session.cwd]);
  useEffect(() => {
    if (!pending) return;
    const arrived = items.some(item => item.kind === 'user' && item.text === pending.text.trim());
    if (arrived || Date.now() - pending.at > 60_000) setPending(null);
  }, [items, pending]);
  const pendingRow = useMemo<ChatPendingSend | undefined>(() => pending ? {
    item: { id: 'tile-pending', kind: 'user', text: pending.text, createdAt: pending.at, seq: Number.MAX_SAFE_INTEGER, streaming: false, attachments: [] },
    phase: 'sending',
  } : undefined, [pending]);

  const [sending, setSending] = useState(false);
  const inUse = useMemo(() => (reported ? null : modelInUse(messages)), [reported, messages]);
  const tileModel = useTileModel({ cli: provider, archive, inUse, idle: !busy && !asking && !sending && session.isActive !== false, send: onSend, onError: setSendError });
  const deliver = async (text: string) => {
    await onSend(text);
    if (reported) { noteSaid(session.id, archive, text); return; }
    if (!alive.current) return;
    setPending({ text, at: Date.now() });
    setRunning(true);
    if (!synced.current) latestStart.current();
  };
  const heldKey = `tile:${session.id}`;
  const held = useHeldMessages(heldKey, {
    ready: !busy && !asking && !sending && session.isActive !== false && !tileModel.queued,
    deliver,
    onRestore: value => setDraft(current => current ? `${value}\n${current}` : value),
    onError: error => { if (alive.current) setSendError(error instanceof Error ? error.message : String(error)); },
  });
  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    if (busy || asking) { holdMessage(heldKey, text); setDraft(''); return; }
    setSending(true); setSendError('');
    try {
      await deliver(text);
      if (!alive.current) return;
      setDraft('');
    } catch (error) {
      if (alive.current) setSendError(error instanceof Error ? error.message : String(error));
    } finally {
      if (alive.current) setSending(false);
    }
  };

  const status = asking ? 'waiting' : busy ? 'running' : 'idle';
  const empty = !items.length && !pendingRow;

  const [threadsOpen, setThreadsOpen] = useState(false);
  const [folded, setFolded] = useState(NOTHING_FOLDED);
  const [viewing, setViewing] = useState<{ id: string; title: string; cwd: string } | null>(null);
  const livePill: ThreadPillKind | null = session.isActive === false ? null : asking ? 'approval' : busy ? 'working' : 'live';
  const threads = useTileThreads({ provider, cwd: session.cwd ?? '', liveId: nativeId, live: livePill, open: threadsOpen && visible });
  const surface = useRef<HTMLElement>(null);
  const openThread = (id: string) => {
    setThreadsOpen(false);
    if (id === nativeId) {
      setViewing(null);
      window.requestAnimationFrame(() => surface.current?.querySelector<HTMLTextAreaElement>('textarea:not(:disabled)')?.focus({ preventScroll: true }));
      return;
    }
    const row = threads.rows.find(candidate => candidate.id === id);
    setViewing({ id, title: row?.title || 'Conversation', cwd: row?.cwd || session.cwd || '' });
  };
  const where = session.cwd ? folderName(session.cwd) : '';
  const who = session.name || providerName;
  if (reported) {
    return (
      <section ref={surface} className="chat-surface asg tile-chat" hidden={!visible} aria-label={`${who} as a chat`} data-tile-chat="reports">
        <div className="chat-thread-layout">
          {empty
            ? <div className="tile-chat-empty">
              <MessageSquareText size={22} aria-hidden="true" />
              <h2>Talk to {who}</h2>
              <p>{remoteName
                ? `${providerName} runs on ${remoteName}, so its conversation stays on that computer. This shows what you send here and its final answers; everything else is in its terminal.`
                : `${providerName} does not share its conversation with SpaleStudio, so this shows what you send here and its final answers. Everything else is in its terminal.`}</p>
              <button type="button" className="tile-chat-terminal" onClick={onShowTerminal}><SquareTerminal size={13} aria-hidden="true" /> Show terminal</button>
            </div>
            : <ChatTranscript items={items} status={status} onApprove={() => {}} bottomInset={12} />}
          <div className="chat-thread-layout__composer">
            {asking && <TileAsk sessionId={session.id} who={who} onShowTerminal={onShowTerminal} />}
            {sendError && <div className="chat-inline-error" role="alert">
              <CircleAlert size={13} aria-hidden="true" /><span>{sendError}</span>
              <button type="button" aria-label="Dismiss" onClick={() => setSendError('')}><X size={12} aria-hidden="true" /></button>
            </div>}
            <HeldMessages queue={held} canSendNow />
            <ChatComposer value={draft} onChange={setDraft} onSend={() => { void send(); }}
              status={<><UsageLimitsChip cli={provider} scope={archive ?? undefined} busy={busy} compact /><AgentSpeed cli={provider} nativeId={nativeId} rootPath={session.cwd ?? ''} busy={busy} /></>}
              onStop={busy ? onInterrupt : undefined} sending={sending}
              sendDisabled={!draft.trim() || sending || !session.isActive}
              disabled={!session.isActive}
              placeholder={session.isActive ? `Message ${who}…` : 'This agent has stopped. Open the terminal to start it again.'}
              ariaLabel={`Message ${who}`}
              controls={<><AgentChip provider={provider} providerName={providerName} computerId={remoteEntry || remoteCli ? session.ssh?.computer : undefined}
                onSwitch={(remoteEntry || remoteCli) && !session.ssh?.computer ? undefined : onSwitchCli} /><TileModelChips tile={tileModel} providerName={providerName} disabled={!session.isActive} /><AccountChip cli={provider} scope={archive ?? undefined} where="tile" /></>} />
          </div>
        </div>
      </section>
    );
  }
  return (
    <ThreadsShell layout="drawer" open={threadsOpen} onOpenChange={setThreadsOpen} label="Threads" rows={NO_ROWS} hidden={!visible}
      panel={<ThreadsPanel label="Threads" rows={threads.rows} selectedId={viewing?.id ?? nativeId} grouping="recent" collapsed={folded} providerLabel={providerNameOf}
        loading={threads.loading} error={threads.error} onRetry={threads.retry} more={threads.more} onMore={threads.loadMore}
        emptyText={`${providerName} has no saved conversations${where ? ` in ${where}` : ''} yet.`}
        note={`${providerName} conversations${where ? ` in ${where}` : ''}`} showFolder={!where}
        onOpen={openThread} onClose={() => setThreadsOpen(false)}
        onToggleGroup={key => setFolded(current => { const next = { ...current }; if (next[key]) delete next[key]; else next[key] = true; return next; })}
        onPin={id => useThreadMarks.getState().togglePin(tileThreadKey(provider, id))} />}>
    <section ref={surface} className="chat-surface asg tile-chat" hidden={!visible} aria-label={`${session.name || providerName} as a chat`}>
      {viewing
        ? <React.Suspense fallback={null}>
          <TileThreadView key={viewing.id} provider={provider} providerName={providerName} id={viewing.id} title={viewing.title} cwd={viewing.cwd} onBack={() => setViewing(null)} />
        </React.Suspense>
        : <div className="chat-thread-layout">
        {empty
          ? <div className="tile-chat-empty">
            <MessageSquareText size={22} aria-hidden="true" />
            <h2>{!loaded && nativeId ? 'Loading the conversation…' : `Talk to ${session.name || providerName}`}</h2>
            <p>{readError && !/not found/i.test(readError) ? `The conversation could not be read: ${readError}` : 'The same agent as in the terminal. Nothing here is saved as a chat.'}</p>
            <button type="button" className="tile-chat-terminal" onClick={onShowTerminal}><SquareTerminal size={13} aria-hidden="true" /> Show terminal</button>
          </div>
          : <ChatTranscript items={items} pending={pendingRow} status={status} onApprove={() => {}} bottomInset={12} />}
        <div className="chat-thread-layout__composer">
          {asking && <TileAsk sessionId={session.id} who={session.name || providerName} onShowTerminal={onShowTerminal} />}
          {sendError && <div className="chat-inline-error" role="alert">
            <CircleAlert size={13} aria-hidden="true" /><span>{sendError}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setSendError('')}><X size={12} aria-hidden="true" /></button>
          </div>}
          <HeldMessages queue={held} canSendNow />
          <ChatComposer value={draft} onChange={setDraft} onSend={() => { void send(); }}
            status={<><UsageLimitsChip cli={provider} scope={archive ?? undefined} busy={busy} compact /><AgentSpeed cli={provider} nativeId={nativeId} rootPath={session.cwd ?? ''} busy={busy} /></>}
            onStop={busy ? onInterrupt : undefined} sending={sending}
            sendDisabled={!draft.trim() || sending || !session.isActive}
            disabled={!session.isActive}
            placeholder={session.isActive ? `Message ${session.name || providerName}…` : 'This agent has stopped. Open the terminal to start it again.'}
            ariaLabel={`Message ${session.name || providerName}`}
            controls={<><AgentChip provider={provider} providerName={providerName} computerId={remoteEntry || remoteCli ? session.ssh?.computer : undefined}
                onSwitch={(remoteEntry || remoteCli) && !session.ssh?.computer ? undefined : onSwitchCli} /><TileModelChips tile={tileModel} providerName={providerName} disabled={!session.isActive} /><AccountChip cli={provider} scope={archive ?? undefined} where="tile" /></>} />
        </div>
      </div>}
    </section>
    </ThreadsShell>
  );
};

const NO_ROWS: never[] = [];
