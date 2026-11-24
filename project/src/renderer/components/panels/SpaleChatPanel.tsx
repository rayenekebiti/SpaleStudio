import React from 'react';
import { useChatStore } from '../../stores/chat-store';
import { ChatPane } from '../chat/ChatPane';
import { SpaleChatThreads } from '../chat/SpaleChatThreads';
import { liveRoom, useBots } from '../../lib/bots/bots';

const BudsMessenger = React.lazy(() => import('../bots/BudsMessenger').then(m => ({ default: m.BudsMessenger })));

export const SpaleChatPanel: React.FC<{ restoreThreadId?: string }> = () => {
  const selectedId = useChatStore(s => s.selectedId);
  const room = useBots(liveRoom);
  const buds = useBots(s => !!selectedId && Object.values(s.bots).some(bot => bot.threadId === selectedId));
  if (room || buds) return <React.Suspense fallback={null}><BudsMessenger place="chat" /></React.Suspense>;
  return <SpaleChatThreads><ChatPane threadId={selectedId} onCreated={id => useChatStore.getState().select(id)} /></SpaleChatThreads>;
};
