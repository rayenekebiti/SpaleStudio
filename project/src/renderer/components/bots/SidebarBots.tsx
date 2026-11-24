import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Plus, Settings2, Trash2 } from 'lucide-react';
import { useChatStore } from '../../stores/chat-store';
import { useDestinationStore } from '../../stores/destination-store';
import { useThreadMarks } from '../../lib/chat-thread-marks';
import { liveRoom, openBot, openBudsRoom, removeBot, removeGroup, roomBots, useBots } from '../../lib/bots/bots';
import { BOT_STATE_WORD, EVERYONE, GROUP_MIN, botState, lastWords, oneLine, type Bot } from '../../lib/bots/bot-model';
import { ContextMenu, type ContextMenuItem } from '../common/ContextMenu';
import { KindMark } from '../layout/home-marks';
import { BudPicture } from '../routines/BudPicture';
import { budById, type BudId } from '../routines/buds';
import { useRoutinesStore } from '../routines/routines-store';
import { showGroupForm, showNewBud, showSchedules, useBudsView } from './buds-view';
import './bots.css';
import './bud-identity.css';


const WELCOME: readonly BudId[] = ['specs', 'snooze', 'cappy'];

const Face: React.FC<{ bud: BudId; small?: boolean }> = ({ bud, small }) => (
  <span className={`sb-bud-face bud-id${small ? ' sb-bud-face--sm' : ''}`} data-bud={bud} aria-hidden="true"><BudPicture bud={bud} /></span>
);

const BudRow: React.FC<{ bot: Bot; selected: boolean; onMenu: (event: React.MouseEvent, id: string) => void }> = ({ bot, selected, onMenu }) => {
  const thread = useChatStore((s) => s.threads[bot.threadId]);
  const said = useChatStore((s) => { const items = s.items[bot.threadId]; if (!items) return ''; for (let at = items.length - 1; at >= 0; at--) if (items[at].kind === 'assistant' && items[at].text) return items[at].text; return ''; });
  const unseen = useThreadMarks((s) => bot.threadId in s.unseen);
  const state = botState(thread, unseen);
  const line = BOT_STATE_WORD[state] && state !== 'unread' ? BOT_STATE_WORD[state] : oneLine(said) || bot.about || budById(bot.bud).line;
  return (
    <button type="button" className={`sb-bot-row sb-bud-row is-${state}${selected ? ' is-selected' : ''}`} data-bot={bot.name}
      aria-current={selected ? 'true' : undefined} aria-label={`${bot.name}${BOT_STATE_WORD[state] ? `, ${BOT_STATE_WORD[state]}` : ''}`}
      title={bot.about || bot.name}
      onClick={() => { void openBot(bot.id); }} onContextMenu={(event) => onMenu(event, bot.id)}>
      <Face bud={bot.bud} />
      <span className="sb-bud-text">
        <span className="sb-bud-top"><span className="sb-bot-name">{bot.name}</span><time>{lastWords(thread?.updatedAt ?? 0)}</time></span>
        <span className="sb-bud-line">{line}</span>
      </span>
      {state !== 'idle' && <span className="sb-bot-state" aria-hidden="true">{state === 'working' ? <i /> : <b />}</span>}
    </button>
  );
};

const RoomRow: React.FC<{ id: string; name: string; bots: readonly Bot[]; selected: boolean; onMenu?: (event: React.MouseEvent, id: string) => void }> = ({ id, name, bots, selected, onMenu }) => (
  <button type="button" className={`sb-bot-row sb-bud-row sb-bot-row--room${selected ? ' is-selected' : ''}`} data-bot-room={id} aria-current={selected ? 'true' : undefined}
    title={id === EVERYONE ? 'Every Bud in one conversation. Tag one, or write to them all.' : `${name}: ${bots.map((bot) => bot.name).join(', ')}`}
    onClick={() => openBudsRoom(id)} onContextMenu={onMenu ? (event) => { event.preventDefault(); onMenu(event, id); } : undefined}>
    <span className="sb-bud-faces" aria-hidden="true">{bots.slice(0, 3).map((bot) => <Face key={bot.id} bud={bot.bud} small />)}</span>
    <span className="sb-bud-text">
      <span className="sb-bud-top"><span className="sb-bot-name">{name}</span></span>
      <span className="sb-bud-line">{bots.map((bot) => bot.name).join(', ')}</span>
    </span>
  </button>
);

export const SidebarBots: React.FC<{ collapsed: boolean }> = ({ collapsed }) => {
  const bots = useBots((s) => s.bots);
  const order = useBots((s) => s.order);
  const groups = useBots((s) => s.groups);
  const groupOrder = useBots((s) => s.groupOrder);
  const threads = useChatStore((s) => s.threads);
  const selectedId = useChatStore((s) => s.selectedId);
  const chatVisible = useDestinationStore((s) => s.open === 'chat');
  const pageOpen = useDestinationStore((s) => s.open === 'routines');
  const room = useBots(liveRoom);
  const inRoom = !!room && chatVisible;
  const tab = useBudsView((s) => s.tab);
  const formGroupId = useBudsView((s) => s.groupId);
  const schedules = useRoutinesStore((s) => s.collection?.routines.length ?? 0);
  const openPage = showNewBud;
  const unseen = useThreadMarks((s) => s.unseen);
  const rows = useMemo(() => order.map((id) => bots[id]).filter(Boolean), [bots, order]);
  const made = useMemo(() => groupOrder.map((id) => groups[id]).filter(Boolean), [groups, groupOrder]);
  const canGroup = rows.length >= GROUP_MIN;
  const [menu, setMenu] = useState<{ x: number; y: number; id: string; what: 'bud' | 'group' } | null>(null);
  useEffect(() => {
    void Promise.resolve().then(() => useRoutinesStore.getState().refresh()).catch(() => { });
    const chat = useChatStore.getState();
    if (!chat.listLoaded) void chat.loadList().catch(() => { });
  }, []);

  const pageShows = pageOpen ? (tab === 'schedules' && schedules > 0 ? 'schedules' : tab === 'group' && canGroup ? 'group' : 'new') : null;
  const editing = pageShows === 'group' && formGroupId && groups[formGroupId] ? formGroupId : null;
  const lit = pageShows === 'new';

  const remove = async (id: string) => {
    const bot = useBots.getState().bots[id];
    if (!bot) return;
    const sure = await window.spalestudio.showConfirmDialog('Delete Bud',
      `Delete ${bot.name}? Its conversation, its memory and its job are deleted with it. This cannot be undone.`, 'Delete');
    if (sure) await removeBot(id);
  };
  const removeRoom = async (id: string) => {
    const group = useBots.getState().groups[id];
    if (!group) return;
    const sure = await window.spalestudio.showConfirmDialog('Delete group',
      `Delete the group ${group.name}? What was said in it goes with it. Its Buds stay, each with its own conversation and memory.`, 'Delete');
    if (sure) removeGroup(id);
  };
  const menuItems: ContextMenuItem[] = !menu ? [] : menu.what === 'group' ? [
    { label: 'Name and members', icon: <Settings2 size={13} />, onClick: () => showGroupForm(menu.id) },
    { divider: true },
    { label: 'Delete group', icon: <Trash2 size={13} />, onClick: () => { void removeRoom(menu.id); } },
  ] : [
    { label: 'Settings and memory', icon: <Settings2 size={13} />, onClick: () => useBots.getState().openSheet({ mode: 'edit', id: menu.id }) },
    { divider: true },
    { label: 'Delete', icon: <Trash2 size={13} />, onClick: () => { void remove(menu.id); } },
  ];
  const openMenu = (what: 'bud' | 'group') => (event: React.MouseEvent, id: string) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, id, what }); };

  if (collapsed) {
    const waiting = rows.some((bot) => { const state = botState(threads[bot.threadId], bot.threadId in unseen); return state === 'asking' || state === 'unread'; });
    return (
      <div className="sb-head sb-head--rail sb-bots-rail" data-sidebar-bots>
        <button type="button" className={`sb-rail-add sb-bots-rail-btn${pageOpen ? ' is-active' : ''}`} aria-label={`Spale Buds${rows.length ? ` (${rows.length})` : ''}`} title="Spale Buds" onClick={openPage}>
          <KindMark kind="routines" size={18} />
          {waiting && <span className="sb-bots-rail-dot" aria-hidden="true" />}
        </button>
      </div>
    );
  }
  return (
    <div className="sb-bots" data-sidebar-bots>
      <div className="sb-head">
        <button type="button" className={`sb-head-title sb-bots-title${lit ? ' is-active' : ''}`} aria-current={lit ? 'page' : undefined} title="Spale Buds: the whole crew" onClick={openPage}>
          <span className="sb-head-label">Spale Buds</span>
          {rows.length > 0 && <span className="sb-head-count" aria-label={`${rows.length} Buds`}>{rows.length}</span>}
        </button>
        <div className="sb-head-actions">
          <button type="button" className="sb-head-btn sb-head-add" title="New Bud: a teammate with one conversation, a job and a memory" aria-label="New Bud"
            onClick={showNewBud}><Plus size={14} /></button>
        </div>
      </div>
      <nav className="sb-bot-list" aria-label="Buds">
        {rows.length === 0 && (
          <button type="button" className="sb-bot-row sb-bot-empty" title="Nine Buds, each with a job it is good at. Pick one to work with." onClick={openPage}>
            <span className="sb-bot-crew" aria-hidden="true">{WELCOME.map((bud) => <BudPicture key={bud} bud={bud} />)}</span>
            <span className="sb-bot-name">Meet the crew</span>
          </button>
        )}
        {canGroup && (
          <div className="sb-bot-sec" data-buds-groups>
            <span>Groups</span>
            <button type="button" className={`sb-head-btn sb-bot-sec-add${pageShows === 'group' && !editing ? ' is-active' : ''}`} aria-label="New group" data-buds-new-group
              title="New group: some of your Buds in one conversation" onClick={() => showGroupForm()}><Plus size={13} /></button>
          </div>
        )}
        {canGroup && <RoomRow id={EVERYONE} name="Everyone" bots={rows} selected={inRoom && room === EVERYONE} />}
        {canGroup && made.map((group) => (
          <RoomRow key={group.id} id={group.id} name={group.name} bots={roomBots(group.id, { bots, order, groups })}
            selected={(inRoom && room === group.id) || editing === group.id} onMenu={openMenu('group')} />
        ))}
        {canGroup && <div className="sb-bot-sec"><span>Buds</span></div>}
        {rows.map((bot) => (
          <BudRow key={bot.id} bot={bot} selected={chatVisible && !inRoom && selectedId === bot.threadId} onMenu={openMenu('bud')} />
        ))}
        {schedules > 0 && (
          <button type="button" className={`sb-bot-row sb-bot-row--schedules${pageShows === 'schedules' ? ' is-selected' : ''}`} data-buds-schedules
            title="The older schedules, from before Buds had routines of their own" onClick={showSchedules}>
            <span className="sb-bot-face sb-bot-face--room" aria-hidden="true"><CalendarClock size={15} /></span>
            <span className="sb-bot-name">Schedules</span>
            <span className="sb-bot-count">{schedules}</span>
          </button>
        )}
      </nav>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
    </div>
  );
};
