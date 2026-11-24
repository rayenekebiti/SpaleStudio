import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CalendarClock, MonitorDot, Settings2, ShieldCheck } from 'lucide-react';
import { useChatStore } from '../../stores/chat-store';
import { liveRoom, roomBots, startBot, useBots } from '../../lib/bots/bots';
import { APPROVAL_WORD, BOT_STATE_WORD, EVERYONE, GROUP_MIN, approvalOf, botState, oneLine, type Bot } from '../../lib/bots/bot-model';
import { ChatPane } from '../chat/ChatPane';
import { budById } from '../routines/buds';
import { BudPicture } from '../routines/BudPicture';
import { useRoutinesStore } from '../routines/routines-store';
import { HelperStrip, toggleComputer, useComputerOpen } from './BotBar';
import { BudGroupForm } from './BudGroupForm';
import { BudPanel, type BudPanelTab } from './BudPanel';
import { BudsHome } from './BudsHome';
import { setBudPanel, showGroupForm, useBudsView } from './buds-view';
import './bots.css';
import './bud-identity.css';
import './buds-page.css';


const RoutinesPane = React.lazy(() => import('../routines/RoutinesPane').then((m) => ({ default: m.RoutinesPane })));
const BudsRoom = React.lazy(() => import('./BudsRoom').then((m) => ({ default: m.BudsRoom })));

const THREE_COLUMNS = 1100;
const useView = useBudsView;
const setPanel = setBudPanel;

const Face: React.FC<{ bot: Pick<Bot, 'bud'>; moving?: boolean; small?: boolean }> = ({ bot, moving, small }) => (
  <span className={`bm-face bud-id${small ? ' bm-face--sm' : ''}`} data-bud={bot.bud} aria-hidden="true"><BudPicture bud={bot.bud} moving={moving} /></span>
);

const Faces: React.FC<{ bots: readonly Bot[] }> = ({ bots }) => (
  <span className="bm-faces" aria-hidden="true">{bots.slice(0, 3).map((bot) => <Face key={bot.id} bot={bot} small />)}</span>
);

const Head: React.FC<{ bot: Bot; panelOpen: boolean; narrow: boolean }> = ({ bot, panelOpen, narrow }) => {
  const thread = useChatStore((s) => s.threads[bot.threadId]);
  const state = botState(thread, false);
  const computerOpen = useComputerOpen();
  const mode = approvalOf({ mode: thread?.mode ?? bot.mode, auto: bot.auto });
  const openPanel = (panelTab: BudPanelTab) => { useView.setState({ panelTab }); setPanel(true, narrow); };
  return (
    <header className={`bm-head is-${state}`} data-bot-bar={bot.name}>
      <span />
      <button type="button" className="bm-pill" aria-expanded={panelOpen} onClick={() => setPanel(!panelOpen, narrow)}
        title={panelOpen ? `Close ${bot.name}'s panel` : `${bot.name}: routines, memory and what it was told to be`}>
        <Face bot={bot} moving={state === 'working'} small />
        <span className="bot-bar-who"><strong>{bot.name}</strong><span>{BOT_STATE_WORD[state] || budById(bot.bud).role}</span></span>
      </button>
      <div className="bm-head-acts">
        <button type="button" className="bm-chip" onClick={() => openPanel('about')} data-bot-approvals={mode} title="What it may do without asking. This holds for its routines and for a teammate's question too.">
          <ShieldCheck size={13} aria-hidden="true" /><span>{APPROVAL_WORD[mode] ?? mode}</span>
        </button>
        {bot.routines.length > 0 && (
          <button type="button" className="bm-chip" data-bot-routines-count onClick={() => openPanel('routines')} title={`${bot.name} runs ${bot.routines.length} routine${bot.routines.length === 1 ? '' : 's'} on its own`}>
            <CalendarClock size={13} aria-hidden="true" /><b>{bot.routines.length}</b>
          </button>
        )}
        <button type="button" className={`bm-icon${computerOpen ? ' is-on' : ''}`} aria-pressed={computerOpen} aria-label={`${bot.name}'s computer`} data-bot-computer onClick={toggleComputer}
          title={computerOpen ? `Close ${bot.name}'s computer` : `${bot.name}'s computer: its browser and its folder, beside this conversation`}><MonitorDot size={15} aria-hidden="true" /></button>
        <button type="button" className="bm-icon bot-bar-icon" aria-label={`${bot.name}'s settings`} title="Settings" onClick={() => useBots.getState().openSheet({ mode: 'edit', id: bot.id })}><Settings2 size={15} aria-hidden="true" /></button>
      </div>
    </header>
  );
};

const BudStart: React.FC<{ bot: Bot }> = ({ bot }) => {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    if (busy) return;
    setBusy(true);
    try { await startBot(bot.id); } finally { setBusy(false); }
  };
  return (
    <div className="chat-draft-hero bm-start" data-bud-start-here={bot.name}>
      <h1>{bot.name} has not started yet</h1>
      <p>{bot.job ? oneLine(bot.job) : `${bot.name} has no job yet. Start it and it asks what its job should be, or write to it below.`}</p>
      <button type="button" className="bm-start-go" disabled={busy} onClick={() => { void start(); }}>
        <span>{busy ? 'Starting…' : `Start ${bot.name}`}</span><ArrowRight size={15} aria-hidden="true" />
      </button>
    </div>
  );
};

export const BudsMessenger: React.FC<{ place: 'home' | 'chat' }> = ({ place }) => {
  const bots = useBots((s) => s.bots);
  const order = useBots((s) => s.order);
  const groups = useBots((s) => s.groups);
  const mine = useMemo(() => order.map((id) => bots[id]).filter(Boolean), [bots, order]);
  const liveRoomId = useBots(liveRoom);
  const roomId = place === 'chat' ? liveRoomId : null;
  const roomGroup = roomId && roomId !== EVERYONE ? groups[roomId] : undefined;
  const inRoom = useMemo(() => (roomId ? roomBots(roomId, { bots, order, groups }) : []), [roomId, bots, order, groups]);
  const selectedId = useChatStore((s) => s.selectedId);
  const current = place === 'chat' && !roomId ? mine.find((bot) => bot.threadId === selectedId) : undefined;
  const working = useChatStore((s) => (current ? s.threads[current.threadId]?.status === 'running' : false));
  const schedules = useRoutinesStore((s) => s.collection?.routines.length ?? 0);
  const tab = useView((s) => s.tab);
  const formGroupId = useView((s) => s.groupId);
  const root = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => setNarrow(el.clientWidth > 0 && el.clientWidth < THREE_COLUMNS);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);
  const panelOpen = useView((s) => (narrow ? s.drawer : s.panel));
  const panelTab = useView((s) => s.panelTab);
  useEffect(() => {
    void Promise.resolve().then(() => useRoutinesStore.getState().refresh()).catch(() => { });
    const chat = useChatStore.getState();
    if (!chat.listLoaded) void chat.loadList().catch(() => { });
  }, []);

  const canGroup = mine.length >= GROUP_MIN;
  const showing: 'new' | 'group' | 'schedules' | null = place !== 'home' ? null : tab === 'schedules' && schedules > 0 ? 'schedules' : tab === 'group' && canGroup ? 'group' : 'new';
  const editing = showing === 'group' && formGroupId && groups[formGroupId] ? formGroupId : null;
  const withPanel = !!current && panelOpen;

  return (
    <section ref={root} className={`bm${withPanel ? ' has-panel' : ''}`} data-buds-page data-buds-place={place} data-tab={showing ?? undefined}>
      <div className="bm-main">
        {showing === 'schedules' && <div className="bud-page bm-home" data-tab="schedules"><div className="bud-page-schedules"><React.Suspense fallback={null}><RoutinesPane embedded /></React.Suspense></div></div>}
        {showing === 'new' && <div className="bud-page bm-home" data-tab="new"><BudsHome /></div>}
        {showing === 'group' && <div className="bud-page bm-home" data-tab="group"><BudGroupForm key={editing ?? 'new'} groupId={editing} /></div>}
        {roomId && (
          <div className="bm-chat">
            <header className="bm-head" data-buds-room-head={roomId}>
              <span />
              {roomGroup
                ? <button type="button" className="bm-pill" title={`${roomGroup.name}: change its name and who is in it`} onClick={() => showGroupForm(roomGroup.id)}>
                  <Faces bots={inRoom} /><span className="bot-bar-who"><strong>{roomGroup.name}</strong><span>{inRoom.map((bot) => bot.name).join(', ')}</span></span>
                </button>
                : <span className="bm-pill bm-pill--still"><Faces bots={inRoom} /><span className="bot-bar-who"><strong>Everyone</strong><span>{inRoom.length} Buds in one conversation</span></span></span>}
              <span />
            </header>
            <div className="bm-chat-body"><React.Suspense fallback={null}><BudsRoom key={roomId} room={roomId} /></React.Suspense></div>
          </div>
        )}
        {current && (
          <div className="bm-chat bot-host">
            <Head bot={current} panelOpen={panelOpen} narrow={narrow} />
            <HelperStrip threadId={current.threadId} />
            <div className="bm-chat-body"><ChatPane threadId={current.threadId} onCreated={(id) => useChatStore.getState().select(id)} hero={<BudStart key={current.id} bot={current} />} /></div>
          </div>
        )}
      </div>

      {current && panelOpen && <BudPanel bot={current} working={working} tab={panelTab} onTab={(next) => useView.setState({ panelTab: next })} onClose={() => setPanel(false, narrow)} />}
    </section>
  );
};
