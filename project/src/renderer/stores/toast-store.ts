import { create } from 'zustand';
import type { Toast, ToastType } from '../../shared/types';

interface ToastStore {
  toasts: Toast[];
  addToast: (type: ToastType, message: string, duration?: number) => void;
  addAgentToast: (from: string, to: string, text: string) => void;
  removeToast: (id: string) => void;
  holdToast: (id: string) => void;
  releaseToast: (id: string) => void;
}

export const isInstructionRefusal = (message: string) =>
  /^(Agent not started|Message not sent): /.test(message) && /jailbreak|role-play/.test(message);

const AGENT_TOAST_MS = 6000;
const AFTER_HOVER_MS = 2000;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useToastStore = create<ToastStore>((set, get) => {
  const schedule = (id: string, ms: number) => {
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => get().removeToast(id), ms));
  };
  const push = (toast: Omit<Toast, 'id'>) => {
    if (get().toasts.some((t) => t.type === toast.type && t.message === toast.message)) return;
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    set({ toasts: [...get().toasts, { ...toast, id }] });
    if (toast.duration && toast.duration > 0) schedule(id, toast.duration);
  };
  return {
    toasts: [],

    addToast: (type, message, duration = 4000) => {
      if (type === 'error' && isInstructionRefusal(message)) duration = 0;
      push({ type, message, duration });
    },

    addAgentToast: (from, to, text) => {
      push({ type: 'info', message: `${from} → ${to}: ${text}`, duration: AGENT_TOAST_MS, agent: { from, to, text } });
    },

    removeToast: (id) => {
      clearTimeout(timers.get(id));
      timers.delete(id);
      set({ toasts: get().toasts.filter((t) => t.id !== id) });
    },

    holdToast: (id) => {
      clearTimeout(timers.get(id));
      timers.delete(id);
    },

    releaseToast: (id) => {
      const toast = get().toasts.find((t) => t.id === id);
      if (toast?.duration && toast.duration > 0) schedule(id, AFTER_HOVER_MS);
    },
  };
});
