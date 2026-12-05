import React from 'react';
import { useChatStore } from '../../stores/chat-store';
import { ChatPane } from '../chat/ChatPane';
import { SpaleChatThreads } from '../chat/SpaleChatThreads';

export const SpaleChatPanel: React.FC<{ restoreThreadId?: string }> = () => {
  const selectedId = useChatStore(s => s.selectedId);
  return <SpaleChatThreads><ChatPane threadId={selectedId} onCreated={id => useChatStore.getState().select(id)} /></SpaleChatThreads>;
};
