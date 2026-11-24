import { useChatStore } from '../../stores/chat-store';
import { useToastStore } from '../../stores/toast-store';
import { chatBrowserScope } from './chat-browser-scope';
import { openWorkspaceBrowser } from './workspace-browser';

export async function chatBrowserOwner(from: string, generation: string): Promise<string | null> {
  if (!from.startsWith('chat-browser:') || !generation) return null;
  const id = from.slice('chat-browser:'.length);
  if (!useChatStore.getState().threads[id]) return null;
  try {
    const owner = await window.spalestudio.chatThreads('browserOwner', { id, generation });
    return owner?.current === true && useChatStore.getState().threads[id] ? chatBrowserScope(id) : null;
  } catch { return null; }
}

export async function openChatBrowser(from: string, generation: string, url: string): Promise<boolean> {
  if (!from.startsWith('chat-browser:') || !generation) return false;
  const id = from.slice('chat-browser:'.length);
  if (!useChatStore.getState().threads[id]) return false;
  try {
    const owner = await window.spalestudio.chatThreads('browserOwner', { id, generation });
    if (owner?.current !== true || !useChatStore.getState().threads[id]) return false;
    if (!openWorkspaceBrowser(url, chatBrowserScope(id))) return false;
    useToastStore.getState().addToast('info', 'Chat sent a page to its Browser.');
    return true;
  } catch { return false; }
}
