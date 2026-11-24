import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, GripVertical, Maximize2, X } from 'lucide-react';
import { beginConversationDrag, endConversationDrag, buildConversationSummarySource } from '../../lib/swarm-chat-summary';
import type { SwarmAgent, SwarmMessage, SwarmMessageType, SwarmRecord } from '../../lib/swarm/types';
import { OPERATOR_LABEL } from '../../lib/swarm/types';
import { SwarmHistoryArchive } from './SwarmHistoryArchive';
import { SwarmMessageCopy } from './SwarmMessageCopy';
import { parseMessage } from '../../lib/swarm/message-markup';
import { chatImageMessageText, chatImageMime, chatImagePaths, copyChatImage, copyChatImagePath, MAX_CHAT_THUMBNAIL_BYTES } from '../../lib/swarm/chat-images';
import { basename } from '../../lib/swarm/scope';
import { openFileInRightPanel } from '../right-panel/right-panel-store';
import { showClipboardCopied } from '../common/Toast';
import { useSubagentStore, type SubAgent } from '../../stores/subagent-store';
import { Blocks, MarkupContext, pathParts, type MarkupCtx } from '../common/Markup';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import { ArrowMark, BranchMark, CheckMark, PersonMark, RoleMark, SwarmMark, roleColor } from './SwarmMarks';
import { agentWorkLine, ago, clock, dayOf } from './swarm-ui';
import { activityTextForDisplay } from '../../lib/swarm/activity-text';
import type { ChatAddress, ChatAgent, ChatBlock } from './chat-model';
import { addressOf, buildChatBlocks, canRetract, dayLabel, deliveryLine, foldBody, isChatMessage, shortDuration, subEventsFrom } from './chat-model';
import { useOwnerDocument } from '../../lib/owner-document';

import { swarmController } from '../../lib/swarm/controller';
import { useToastStore } from '../../stores/toast-store';

async function undoSwarmMessage(workspaceId: string, id: string): Promise<void> {
  const text = await swarmController.retractOperatorMessage(workspaceId, id);
  if (text === null) { useToastStore.getState().addToast('info', 'Too late: the agent already has it.'); return; }
  window.dispatchEvent(new CustomEvent('spalestudio:swarm-restore-draft', { detail: { workspaceId, text } }));
}


const TYPE_WORD: Partial<Record<SwarmMessageType, string>> = {
  escalation: 'Escalation',
  worker_done: 'Task done',
  swarm_complete: 'Swarm done',
};


const PAGE = 100;

const ChatImage: React.FC<{ path: string }> = ({ path }) => {
  const { rootPath } = useContext(MarkupContext);
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [src, setSrc] = useState<string>();
  const [note, setNote] = useState('Image');
  const [available, setAvailable] = useState(false);
  const [copying, setCopying] = useState<'image' | 'path' | null>(null);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(e => e.isIntersecting)), { rootMargin: '150px' });
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let alive = true;
    setSrc(undefined); setAvailable(false); setNote('Image');
    if (!visible) return;
    void (async () => {
      const stat = await window.spalestudio.fsStat(path);
      if (!stat.exists || !stat.isFile) throw new Error('Image is no longer available');
      if (alive) setAvailable(true);
      if (stat.size > MAX_CHAT_THUMBNAIL_BYTES) { if (alive) setNote('Open image (preview limit: 5 MiB)'); return; }
      const file = await window.spalestudio.fsReadFile(path);
      if (file.encoding !== 'base64' || file.size > MAX_CHAT_THUMBNAIL_BYTES || file.content.length > Math.ceil(MAX_CHAT_THUMBNAIL_BYTES / 3) * 4) throw new Error('Preview unavailable; open the image');
      if (alive) { setSrc(`data:${chatImageMime(path)};base64,${file.content}`); setNote('Open image'); }
    })().catch((err: unknown) => { if (alive) setNote(err instanceof Error ? err.message : String(err)); });
    return () => { alive = false; };
  }, [path, visible]);
  const copy = async (kind: 'image' | 'path') => {
    if (copying) return;
    setCopying(kind);
    try {
      if (kind === 'image') await copyChatImage(path);
      else await copyChatImagePath(path);
      showClipboardCopied();
    } catch (error) {
      useToastStore.getState().addToast('error', `Could not copy the ${kind}: ${error instanceof Error ? error.message : String(error)}`);
    } finally { setCopying(null); }
  };
  return <div ref={ref} className="ssc-image-card">
    <button type="button" className="ssc-link ssc-image-copy" title={`Copy image: ${basename(path)}`} aria-label={`Copy image: ${basename(path)}`}
      disabled={!available || !!copying} onClick={() => void copy('image')}>
      {src ? <img src={src} alt={basename(path)} loading="lazy" onError={() => { setSrc(undefined); setNote('Preview unavailable; open the image'); }} />
        : <span>{note}</span>}
    </button>
    <button type="button" className="ssc-link ssc-image-path" title={`Copy path: ${path}`} aria-label={`Copy image path: ${path}`}
      disabled={!!copying} onClick={() => void copy('path')}>{pathParts(path)}</button>
    <div className="ssc-image-actions">
      <span>{copying ? 'Copying…' : 'Click image to copy'}</span>
      <button type="button" className="ssc-link" disabled={!available} onClick={() => openFileInRightPanel(path, rootPath)}>Open image</button>
    </div>
  </div>;
};

const ChatImages: React.FC<{ body: string }> = ({ body }) => {
  const paths = useMemo(() => chatImagePaths(body), [body]);
  return paths.length ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, margin: '8px 0' }}>{paths.map(path => <ChatImage key={path} path={path} />)}</div> : null;
};
const STICK_PX = 120;

interface ChatReading {
  following: boolean; top: number; unseen: number; lastId?: string;
  anchorId?: string; anchorOffset?: number; focusId?: string;
}
const chatReadings = new Map<string, ChatReading>();

export class ChatViewport {
  private reading: ChatReading;
  private observer?: ResizeObserver;
  private programmedTop: number | undefined;
  private lastTop = 0;
  constructor(private key: string, private el: HTMLElement, private content: HTMLElement,
    private changed: (following: boolean, unseen: number) => void) {
    this.reading = { ...(chatReadings.get(key) ?? { following: true, top: 0, unseen: 0 }) };
    this.restore();
    el.addEventListener('scroll', this.onScroll, { passive: true });
    el.addEventListener('wheel', this.onWheel, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => { if (el.clientHeight > 0) this.restore(); });
      this.observer.observe(content);
      this.observer.observe(el);
    }
    this.changed(this.reading.following, this.reading.unseen);
  }
  private remember() {
    if (this.el.clientHeight <= 0) return;
    const top = this.el.getBoundingClientRect().top;
    const anchor = Array.from(this.content.querySelectorAll<HTMLElement>('[data-chat-message-id]'))
      .find(row => row.getBoundingClientRect().bottom > top);
    this.reading.top = this.el.scrollTop;
    this.reading.anchorId = anchor?.dataset.chatMessageId;
    this.reading.anchorOffset = anchor ? anchor.getBoundingClientRect().top - top : undefined;
    chatReadings.delete(this.key);
    chatReadings.set(this.key, { ...this.reading });
    while (chatReadings.size > 64) chatReadings.delete(chatReadings.keys().next().value!);
  }
  private write(top: number) {
    this.el.scrollTop = top;
    this.programmedTop = this.el.scrollTop;
    this.lastTop = this.el.scrollTop;
  }
  private onWheel = (event: WheelEvent) => {
    if (event.deltaY >= 0 || this.el.scrollTop <= 0 || !this.reading.following) return;
    this.reading.following = false;
    this.remember();
    this.changed(false, this.reading.unseen);
  };
  private onScroll = () => {
    if (this.el.clientHeight <= 0) return;
    if (this.programmedTop !== undefined && Math.abs(this.el.scrollTop - this.programmedTop) < 1) {
      this.programmedTop = undefined;
      return;
    }
    this.programmedTop = undefined;
    const distance = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight;
    const up = this.el.scrollTop < this.lastTop - 1;
    this.lastTop = this.el.scrollTop;
    this.reading.following = distance < 2 || (!up && distance < STICK_PX);
    if (this.reading.following) this.reading.unseen = 0;
    this.remember();
    this.changed(this.reading.following, this.reading.unseen);
  };
  private restore() {
    if (this.el.clientHeight <= 0) return;
    if (this.reading.following) this.write(this.el.scrollHeight);
    else {
      const anchor = Array.from(this.content.querySelectorAll<HTMLElement>('[data-chat-message-id]'))
        .find(row => row.dataset.chatMessageId === this.reading.anchorId);
      const top = anchor && this.reading.anchorOffset !== undefined
        ? this.el.scrollTop + anchor.getBoundingClientRect().top - this.el.getBoundingClientRect().top - this.reading.anchorOffset
        : this.reading.top;
      this.write(top);
    }
    this.remember();
  }
  update(ids: readonly string[]) {
    const last = ids.at(-1);
    if (last !== this.reading.lastId) {
      const previous = this.reading.lastId ? ids.indexOf(this.reading.lastId) : -1;
      if (!this.reading.following && this.reading.lastId && last) {
        this.reading.unseen += previous >= 0 ? ids.length - previous - 1 : 1;
      }
      this.reading.lastId = last;
    }
    this.restore();
    this.changed(this.reading.following, this.reading.unseen);
  }
  toBottom = () => {
    this.reading.following = true;
    this.reading.unseen = 0;
    this.restore();
    this.changed(true, 0);
  };
  reveal(id: string) {
    if (this.reading.focusId === id) return;
    const row = Array.from(this.content.querySelectorAll<HTMLElement>('[data-chat-message-id]'))
      .find(row => row.dataset.chatMessageId === id);
    if (!row) return;
    this.reading.focusId = id;
    const bounds = this.el.getBoundingClientRect(), target = row.getBoundingClientRect();
    if (target.top < bounds.top || target.bottom > bounds.bottom) {
      this.reading.following = false;
      this.write(this.el.scrollTop + target.top - bounds.top);
    }
    this.remember();
    this.changed(this.reading.following, this.reading.unseen);
  }
  dispose() {
    this.observer?.disconnect();
    this.el.removeEventListener('scroll', this.onScroll);
    this.el.removeEventListener('wheel', this.onWheel);
  }
}

function useChatViewport(key: string, scroller: React.RefObject<HTMLElement>, content: React.RefObject<HTMLElement>, ids: readonly string[]) {
  const viewport = useRef<ChatViewport>();
  const [stick, setStick] = useState(() => chatReadings.get(key)?.following ?? true);
  const [unseen, setUnseen] = useState(() => chatReadings.get(key)?.unseen ?? 0);
  useLayoutEffect(() => {
    if (!scroller.current || !content.current) return;
    const instance = new ChatViewport(key, scroller.current, content.current, (following, count) => { setStick(following); setUnseen(count); });
    viewport.current = instance;
    return () => { instance.dispose(); viewport.current = undefined; };
  }, [key, scroller, content]);
  useLayoutEffect(() => { viewport.current?.update(ids); });
  const toBottom = useCallback(() => viewport.current?.toBottom(), []);
  const reveal = useCallback((id: string) => viewport.current?.reveal(id), []);
  return { stick, unseen, toBottom, reveal };
}

function JumpToLatest({ following, unseen, onClick }: { following: boolean; unseen: number; onClick: () => void }) {
  const visible = !following && unseen > 0;
  const lastCount = useRef(unseen);
  if (visible) lastCount.current = unseen;
  return (
    <div className="ssc-jump-wrap">
      <button type="button" className="ssc-jump" data-visible={visible || undefined}
        disabled={!visible} tabIndex={visible ? 0 : -1} aria-hidden={!visible}
        aria-label={`Jump to latest, ${lastCount.current} new ${lastCount.current === 1 ? 'message' : 'messages'}`} onClick={onClick}>
        <ArrowDown size={13} aria-hidden="true" />
        <span>Jump to latest</span><span className="ssc-jump-count">{lastCount.current}</span>
      </button>
    </div>
  );
}

function useNow(ms: number, on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms, on]);
  return now;
}

function isWorking(a: SwarmAgent): boolean {
  return !!a.sessionId && (a.status === 'running' || a.status === 'spawning');
}

const LEAVE_MS = 320;
function useLeaving<T>(items: T[], keyOf: (t: T) => string): Array<{ item: T; key: string; leaving: boolean }> {
  const held = useRef(new Map<string, T>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [, bump] = useState(0);
  const live = new Set(items.map(keyOf));

  useEffect(() => {
    for (const [key, timer] of timers.current) {
      if (live.has(key)) { clearTimeout(timer); timers.current.delete(key); }
    }
    for (const key of held.current.keys()) {
      if (!live.has(key) && !timers.current.has(key)) {
        timers.current.set(key, setTimeout(() => { held.current.delete(key); timers.current.delete(key); bump((n) => n + 1); }, LEAVE_MS));
      }
    }
  });
  useEffect(() => () => { for (const t of timers.current.values()) clearTimeout(t); timers.current.clear(); }, []);

  for (const item of items) held.current.set(keyOf(item), item);
  return [...held.current.entries()].map(([key, item]) => ({ key, item, leaving: !live.has(key) }));
}


const Body: React.FC<{
  msg: SwarmMessage;
  swarm?: SwarmRecord;
  isNew: boolean;
  highlighted: boolean;
  onRow?: (id: string, el: HTMLDivElement | null) => void;
  onOpen?: (m: SwarmMessage) => void;
}> = ({ msg, swarm, isNew, highlighted, onRow, onOpen }) => {
  const [open, setOpen] = useState(false);
  const ctx = useContext(MarkupContext);
  const text = useMemo(() => chatImageMessageText(msg.content).replace(/\r\n?/g, '\n').trim(), [msg.content]);
  const fold = useMemo(() => foldBody(text), [text]);
  const blocks = useMemo(() => parseMessage(open ? text : fold.head, { tasks: ctx.tasks, agents: ctx.agents }), [open, text, fold.head, ctx.tasks, ctx.agents]);
  return (
    <div
      ref={(el) => onRow?.(msg.id, el)}
      className={`ssc-body${isNew ? ' is-new' : ''}`}
      data-hi={highlighted ? '' : undefined}
      data-chat-message-id={msg.id}
    >
      <div className="ssc-message-actions">
        <SwarmMessageCopy message={msg} swarm={swarm} />
        {onOpen && <button type="button" className="ssc-message-action" onClick={() => onOpen(msg)} title="Open this message" aria-label="Open this message">
          <Maximize2 size={12} />
        </button>}
      </div>
      <Blocks blocks={blocks} />
      <ChatImages body={msg.content} />
      {msg.historyLarge && <p>The full message is saved. Open saved message history to read it.</p>}
      {fold.folded && (
        <button type="button" className="ssc-fold" onClick={() => setOpen((o) => !o)}>
          {open ? 'Show less' : fold.hiddenLines > 0 ? `Show ${fold.hiddenLines} more lines` : 'Show more'}
        </button>
      )}
    </div>
  );
};


const AddressChip: React.FC<{ to: ChatAddress }> = ({ to }) => {
  if (to.kind === 'all') return null;
  if (to.kind === 'you') return <em className="ssc-to is-you">to you</em>;
  return <em className="ssc-to">{`to ${to.label}`}</em>;
};


const Conversation: React.FC<{
  blocks: ChatBlock[];
  swarm?: SwarmRecord;
  now: number;
  newAfter: number;
  highlight: string | null;
  onRow?: (id: string, el: HTMLDivElement | null) => void;
  onOpen?: (m: SwarmMessage) => void;
  onReply?: (label: string) => void;
}> = ({ blocks, swarm, now, newAfter, highlight, onRow, onOpen, onReply }) => (
  <>
    {blocks.map((b) => {
      if (b.kind === 'day') return <div key={b.key} className="ssc-day"><span>{dayLabel(b.at, now)}</span></div>;
      if (b.kind === 'sys') {
        return (
          <div key={b.key} className="ssc-sys" style={{ ['--msg-tone' as string]: b.line.role ? roleColor(b.line.role) : 'var(--text-tertiary)' }}>
            <span className="ssc-sys-in">
              {b.line.mark && <em className="ssc-sys-mark" data-mark={b.line.mark}>{b.line.mark === 'DONE' ? <CheckMark size={12} /> : <ArrowMark size={12} />}</em>}
              <span>{b.line.agentLabel && <b>{b.line.agentLabel}</b>}{b.line.agentLabel ? ' ' : ''}{b.line.rest}</span>
              <time title={`${dayOf(b.at)} ${clock(b.at)}`}>{ago(b.at, now)}</time>
            </span>
          </div>
        );
      }
      if (b.kind === 'subs') {
        return (
          <div key={b.key} className="ssc-subs" style={{ ['--msg-tone' as string]: roleColor(b.role) }}>
            {b.events.map((e) => (
              <div key={e.id} className="ssc-sub-line">
                <BranchMark size={11} />
                {e.ended
                  ? <span><b>{e.subLabel}</b> finished{e.ms !== undefined ? ` · ${shortDuration(e.ms)}` : ''}</span>
                  : <span><b>{e.parentLabel}</b> started sub-agent <b>{e.subLabel}</b></span>}
              </div>
            ))}
          </div>
        );
      }
      const tone = b.mine ? 'var(--accent)' : b.role ? roleColor(b.role) : 'var(--text-tertiary)';
      const word = TYPE_WORD[b.type];
      const last = b.messages[b.messages.length - 1];
      const sent = b.mine ? deliveryLine(last.delivery) : null;
      return (
        <div
          key={b.key}
          className={`ssc-run${b.mine ? ' is-mine' : ''}`}
          data-type={b.type === 'message' ? undefined : b.type}
          style={{ ['--msg-tone' as string]: tone }}
        >
          <div className="ssc-head">
            <button type="button" className="ssc-summary-drag" draggable
              aria-label={`Drag messages from ${b.label} to summarize in a terminal`}
              title="Drag these messages onto a terminal to insert a summary"
              onDragStart={event => {
                event.stopPropagation();
                beginConversationDrag(event.dataTransfer, buildConversationSummarySource(b.label, b.messages));
              }}
              onDragEnd={endConversationDrag}
              style={{ display: 'inline-flex', alignItems: 'center', padding: 2, border: 0, background: 'transparent', color: 'var(--text-tertiary)', cursor: 'grab', flexShrink: 0 }}>
              <GripVertical size={12} />
            </button>
            {!b.mine && (
              <span className="ssc-cli">
                {b.cli ? <OpenMark kind={openMarkKind(b.cli)} size={15} />
                  : b.role ? <RoleMark role={b.role} size={14} />
                    : b.from === OPERATOR_LABEL ? <PersonMark size={14} /> : <SwarmMark size={14} />}
              </span>
            )}
            {b.mine || !onReply
              ? <b className="ssc-who">{b.label}</b>
              : <button type="button" className="ssc-who" onClick={() => onReply(b.from)} title={`Reply to ${b.label}`}>{b.label}</button>}
            {word && <em className="ssc-kind" data-type={b.type}>{word}</em>}
            {b.messages.some((m) => m.unverified) && <em className="ssc-kind" data-type="unverified" title="This message's signature did not match its sender's token. SpaleStudio shows it but did not act on it.">unverified</em>}
            <AddressChip to={b.to} />
            {!b.mine && onReply && <button type="button" className="ssc-reply" onClick={() => onReply(b.from)}>Reply</button>}
            <time title={`${dayOf(b.at)} ${clock(b.at)}`}>{ago(last.timestamp, now)}</time>
          </div>
          <div className="ssc-stack">
            {b.messages.map((m) => (
              <Body key={m.id} msg={m} swarm={swarm} isNew={m.timestamp > newAfter} highlighted={highlight === m.id} onRow={onRow} onOpen={onOpen} />
            ))}
            {sent && <em className="ssc-delivery">{sent}</em>}
            {sent && canRetract(last.delivery) && <button type="button" className="ssc-undo" title="Undo: back to the message box" onClick={() => { void undoSwarmMessage(last.workspaceId, last.id); }}>Undo</button>}
          </div>
        </div>
      );
    })}
  </>
);


const LiveRow: React.FC<{ agent: SwarmAgent; subs: SubAgent[]; now: number; leaving: boolean }> = ({ agent, subs, now, leaving }) => {
  const running = subs.filter((s) => s.endedAt === undefined);
  return (
    <div className={`ssc-live-row${leaving ? ' is-out' : ''}`} style={{ ['--msg-tone' as string]: roleColor(agent.role) }}>
      <div className="ssc-live-head">
        <span className="ssc-mark"><RoleMark role={agent.role} size={12} /></span>
        <b>{agent.label}</b>
        <span className="ssc-live-text">{agentWorkLine(agent)}</span>
        <time>{shortDuration(Math.max(0, now - agent.lastActivityAt))}</time>
      </div>
      {running.map((s) => (
        <div key={s.id} className="ssc-live-sub">
          <BranchMark size={10} />
          <b title={s.label}>{s.label}</b>
          <span>running</span>
          <time>{shortDuration(Math.max(0, now - s.startedAt))}</time>
        </div>
      ))}
    </div>
  );
};

const LiveRail: React.FC<{ agents: SwarmAgent[]; byParent: Record<string, SubAgent[]> }> = ({ agents, byParent }) => {
  const live = useMemo(() => agents.filter(isWorking), [agents]);
  const rows = useLeaving(live, (a) => a.id);
  const now = useNow(1000, rows.length > 0);
  if (rows.length === 0) return null;
  return (
    <div className="ssc-live">
      {rows.map(({ item, key, leaving }) => <LiveRow key={key} agent={item} subs={byParent[item.id] ?? []} now={now} leaving={leaving} />)}
    </div>
  );
};

export const AgentLive: React.FC<{ agent: SwarmAgent }> = ({ agent }) => {
  const byParent = useSubagentStore((s) => s.byParent);
  const subs = byParent[agent.id] ?? [];
  const working = isWorking(agent);
  const now = useNow(1000, working || subs.length > 0);
  if (!working) {
    const text = activityTextForDisplay(agent.activityText);
    return text ? <div className="ssc-live one is-idle"><div className="ssc-live-row"><div className="ssc-live-head"><span className="ssc-live-text">{text}</span></div></div></div> : null;
  }
  return (
    <div className="ssc-live one">
      <LiveRow agent={agent} subs={subs} now={now} leaving={false} />
    </div>
  );
};


export const MessageModal: React.FC<{
  msg: SwarmMessage | null;
  swarm?: SwarmRecord;
  onOpenTask?: (taskId: string) => void;
  onClose: () => void;
}> = ({ msg, swarm, onOpenTask, onClose }) => {
  const ownerDocument = useOwnerDocument();
  useEffect(() => {
    if (!msg) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    ownerDocument.addEventListener('keydown', k);
    return () => ownerDocument.removeEventListener('keydown', k);
  }, [msg, onClose, ownerDocument]);
  const markup = useMarkupContext(swarm, onOpenTask);
  if (!msg || !isChatMessage(msg)) return null;
  const mine = msg.fromAgentLabel === OPERATOR_LABEL;
  const word = TYPE_WORD[msg.type];
  const blocks = parseMessage(msg.content, { tasks: markup.tasks, agents: markup.agents });
  const from = mine ? undefined : swarm?.agents.find((a) => a.label === msg.fromAgentLabel);
  const tone = mine ? 'var(--accent)' : from ? roleColor(from.role) : 'var(--text-tertiary)';
  return (
    <div className="ssm-veil" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ssm-card" role="dialog" aria-modal="true">
        <div className="ssm-head">
          <div className="ssm-who" style={{ ['--msg-tone' as string]: tone }}>
            <span className="ssc-cli">
              {from?.agentType ? <OpenMark kind={openMarkKind(from.agentType)} size={16} />
                : from ? <RoleMark role={from.role} size={15} />
                  : mine ? <PersonMark size={15} /> : <SwarmMark size={15} />}
            </span>
            <b>{mine ? 'You' : msg.fromAgentLabel}</b>
            {word && <em className="ssc-kind" data-type={msg.type}>{word}</em>}
            <AddressChip to={addressOf(msg)} />
            <time>{dayOf(msg.timestamp)} {clock(msg.timestamp)}</time>
          </div>
          <SwarmMessageCopy message={msg} swarm={swarm} />
          <button type="button" className="ssv-icon-btn" onClick={onClose} aria-label="Close"><X size={15} /></button>
        </div>
        <div className="ssm-body">
          <MarkupContext.Provider value={markup}><Blocks blocks={blocks} /><ChatImages body={msg.content} /></MarkupContext.Provider>
        </div>
      </div>
    </div>
  );
};

function useMarkupContext(swarm: SwarmRecord | undefined, onOpenTask?: (taskId: string) => void): MarkupCtx {
  const tasks = swarm?.tasks;
  const agents = swarm?.agents;
  const rootPath = swarm?.rootPath;
  return useMemo(() => {
    const roles = new Map((agents ?? []).map((a) => [a.label.toLowerCase(), a.role]));
    return {
      tasks: (tasks ?? []).map((t) => ({ id: t.id, title: t.title, status: t.status })),
      agents: (agents ?? []).map((a) => a.label),
      roleOf: (label: string) => roles.get(label.toLowerCase()),
      onOpenTask,
      rootPath,
    };
  }, [tasks, agents, onOpenTask, rootPath]);
}


export const SwarmChatPane: React.FC<{
  swarm: SwarmRecord;
  focusId?: string;
  onReplyTo: (label: string) => void;
  onOpen: (m: SwarmMessage) => void;
  onOpenTask?: (taskId: string) => void;
}> = ({ swarm, focusId, onReplyTo, onOpen, onOpenTask }) => {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const mountedAt = useRef(Date.now());
  const [all, setAll] = useState(false);
  const [hi, setHi] = useState<string | null>(null);

  const byParent = useSubagentStore((s) => s.byParent);
  const list = useMemo(() => swarm.messages.filter(isChatMessage), [swarm.messages]);
  const ids = useMemo(() => list.map(m => m.id), [list]);
  const { stick, unseen, toBottom, reveal } = useChatViewport(JSON.stringify([swarm.projectId, swarm.rootPath, swarm.workspaceId, 'chat']), scroller, content, ids);
  const shown = useMemo(() => (all || !stick ? list : list.slice(-PAGE)), [all, list, stick]);
  const roster = useMemo<ChatAgent[]>(() => swarm.agents.map((a) => ({ id: a.id, label: a.label, role: a.role, cli: a.agentType })), [swarm.agents]);
  const subEvents = useMemo(() => subEventsFrom(roster, byParent), [roster, byParent]);
  const blocks = useMemo(() => buildChatBlocks(shown, subEvents, roster), [shown, subEvents, roster]);
  const markup = useMarkupContext(swarm, onOpenTask);
  const now = useNow(30_000);

  const onRow = useCallback((id: string, el: HTMLDivElement | null) => { if (el) rows.current.set(id, el); else rows.current.delete(id); }, []);

  useEffect(() => {
    if (!focusId || !list.some((m) => m.id === focusId)) return;
    if (!all && !shown.some((m) => m.id === focusId)) setAll(true);
    setHi(focusId);
    const t = setTimeout(() => setHi((h) => (h === focusId ? null : h)), 2800);
    return () => clearTimeout(t);
  }, [focusId, list, shown, all]);
  useLayoutEffect(() => { if (hi) reveal(hi); }, [hi, blocks, reveal]);

  const reply = useCallback((label: string) => {
    if (label === OPERATOR_LABEL) return;
    onReplyTo(label);
  }, [onReplyTo]);

  return (
    <div className="ssd-pane ssc-pane">
      <SwarmHistoryArchive key={swarm.projectId + ':' + swarm.workspaceId} swarm={swarm} />
      <div ref={scroller} className="ssd-pane-body ssc">
        <div ref={content}>
        {shown.length === 0 && subEvents.length === 0 ? (
          <div className="ssd-empty"><b>No messages yet</b><span>Write to the agents in the command bar, or wait for their first report.</span></div>
        ) : (
          <MarkupContext.Provider value={markup}>
            <div className="ssc-list">
              {!all && list.length > PAGE && <button type="button" className="ssv-link" onClick={() => setAll(true)}>Show {list.length - PAGE} earlier messages</button>}
              <Conversation blocks={blocks} swarm={swarm} now={now} newAfter={mountedAt.current} highlight={hi} onRow={onRow} onOpen={onOpen} onReply={reply} />
              <LiveRail agents={swarm.agents} byParent={byParent} />
            </div>
          </MarkupContext.Provider>
        )}
        </div>
        <JumpToLatest following={stick} unseen={unseen} onClick={toBottom} />
      </div>
    </div>
  );
};

export const AgentConversation: React.FC<{ swarm: SwarmRecord; agent: SwarmAgent; onReplyTo?: (label: string) => void; onOpenTask?: (taskId: string) => void }> = ({ swarm, agent, onReplyTo, onOpenTask }) => {
  const content = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const mountedAt = useRef(Date.now());
  const byParent = useSubagentStore((s) => s.byParent);
  const now = useNow(30_000);
  const msgs = useMemo(
    () => swarm.messages.filter((m) => isChatMessage(m) && (m.fromAgentLabel === agent.label || m.toAgentLabel === agent.label)).sort((a, b) => a.timestamp - b.timestamp),
    [swarm.messages, agent.label],
  );
  const roster = useMemo<ChatAgent[]>(() => swarm.agents.map((a) => ({ id: a.id, label: a.label, role: a.role, cli: a.agentType })), [swarm.agents]);
  const subEvents = useMemo(() => subEventsFrom(roster.filter((a) => a.id === agent.id), byParent), [roster, byParent, agent.id]);
  const blocks = useMemo(() => buildChatBlocks(msgs, subEvents, roster), [msgs, subEvents, roster]);
  const markup = useMarkupContext(swarm, onOpenTask);
  const readingKey = JSON.stringify([swarm.projectId, swarm.rootPath, swarm.workspaceId, agent.id]);
  useLayoutEffect(() => { scroller.current = content.current?.closest<HTMLElement>('.ssd-pane-body') ?? null; }, [readingKey]);
  const ids = useMemo(() => msgs.map(m => m.id), [msgs]);
  const { stick, unseen, toBottom } = useChatViewport(readingKey, scroller, content, ids);
  return (
    <MarkupContext.Provider value={markup}>
      <div className="ssc-list" ref={content}>
        {msgs.length === 0 && subEvents.length === 0
          ? <div className="ssd-empty"><b>No messages yet</b><span>Use Message above to direct this agent from the command bar</span></div>
          : <Conversation blocks={blocks} swarm={swarm} now={now} newAfter={mountedAt.current} highlight={null} onReply={onReplyTo} />}
      </div>
      <JumpToLatest following={stick} unseen={unseen} onClick={toBottom} />
    </MarkupContext.Provider>
  );
};
