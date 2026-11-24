import { useChatStore } from '../../stores/chat-store';
import { registerRoomTransport, useGroupChat, type RoomTransport } from '../group-chat';
import { answerTo } from '../group-chat-model';
import { visibleText } from '../chat-outgoing';
import { EVERYONE } from './bot-model';
import { budBusyWithTeam, sayToBot, useBots } from './bots';
import { withoutDirectives } from './team-model';

export const BUDS_ROOM = 'buds';
const GROUP_ROOMS = 'buds:';
export const roomScopeOf = (room: string): string => (room === EVERYONE ? BUDS_ROOM : `${GROUP_ROOMS}${room}`);

const botOf = (id: string) => useBots.getState().bots[id];
const threadOf = (id: string) => { const bot = botOf(id); return bot ? useChatStore.getState().threads[bot.threadId] : undefined; };

const transport: RoomTransport = {
  state: (id) => {
    const bot = botOf(id);
    if (!bot) return 'gone';
    const chat = useChatStore.getState();
    const thread = chat.threads[bot.threadId];
    if (!thread) return chat.listLoaded ? 'free' : 'busy';
    return thread.status !== 'idle' || thread.pendingApprovals > 0 || !!chat.busy[bot.threadId] || budBusyWithTeam(id) ? 'busy' : 'free';
  },
  send: (id, text) => sayToBot(id, text),
  running: (id) => { const thread = threadOf(id); return (!!thread && thread.status !== 'idle') || budBusyWithTeam(id); },
  endedSince: (id, since) => { const thread = threadOf(id); return !!thread && thread.status === 'idle' && thread.updatedAt >= since && !budBusyWithTeam(id); },
  readable: () => true,
  answer: async (id, ref) => {
    const bot = botOf(id);
    const items = bot ? useChatStore.getState().items[bot.threadId] : undefined;
    if (!items) return { heard: false, text: '' };
    const said = answerTo(items.filter((item) => item.kind === 'user' || (item.kind === 'assistant' && !item.streaming))
      .map((item) => ({ role: item.kind, text: item.kind === 'user' ? visibleText(item.text) : item.text })), ref);
    return { heard: said.heard, text: withoutDirectives(said.text) };
  },
  stop: (id) => { const bot = botOf(id); if (bot) void useChatStore.getState().cancel(bot.threadId); },
  subscribe: (listener) => {
    const offs = [useChatStore.subscribe(listener), useBots.subscribe(listener)];
    return () => { for (const off of offs) off(); };
  },
};

registerRoomTransport(BUDS_ROOM, transport);
registerRoomTransport(GROUP_ROOMS, transport);

function sweepRooms(): void {
  const groups = useBots.getState().groups;
  const room = useGroupChat.getState();
  for (const thread of Object.values(room.threads)) {
    if (thread.scope.startsWith(GROUP_ROOMS) && !(thread.scope.slice(GROUP_ROOMS.length) in groups)) room.remove(thread.id);
  }
}
sweepRooms();
useBots.subscribe((state, before) => { if (state.groups !== before.groups) sweepRooms(); });
