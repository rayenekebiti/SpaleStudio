import { create } from 'zustand';

export interface ChatDeleteConfirmationRequest {
  id: number;
  title: string;
  message: string;
  confirmLabel: string;
}
interface ChatDeleteConfirmationState {
  selected: ChatDeleteConfirmationRequest | null;
  finish: (id: number, accepted: boolean) => void;
  cancel: (id: number) => void;
}
let nextRequestId = 0;
let pending: { id: number; resolve: (accepted: boolean) => void } | null = null;

export const useChatDeleteConfirmationStore = create<ChatDeleteConfirmationState>((set, get) => ({
  selected: null,
  finish: (id, accepted) => {
    if (get().selected?.id !== id || pending?.id !== id) return;
    const request = pending;
    pending = null;
    set({ selected: null });
    request.resolve(accepted === true);
  },
  cancel: id => get().finish(id, false),
}));

export function confirmChatDeletion(title: string, message: string, confirmLabel = 'Delete'): Promise<boolean> {
  const previous = pending;
  const id = ++nextRequestId;
  return new Promise(resolve => {
    pending = { id, resolve };
    previous?.resolve(false);
    useChatDeleteConfirmationStore.setState({ selected: { id, title, message, confirmLabel } });
  });
}
