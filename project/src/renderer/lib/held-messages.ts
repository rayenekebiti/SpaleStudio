import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

export interface HeldMessage { id: string; text: string }

const NONE: HeldMessage[] = [];
const held = new Map<string, HeldMessage[]>();
const listeners = new Set<() => void>();
let nextId = 0;

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const put = (key: string, list: HeldMessage[]) => {
  if (list.length) held.set(key, list); else held.delete(key);
  listeners.forEach(fn => fn());
};

export function heldFor(key: string): HeldMessage[] { return held.get(key) ?? NONE; }

export function holdMessage(key: string, text: string): void {
  put(key, [...heldFor(key), { id: `held-${++nextId}`, text }]);
}

function take(key: string, id: string): HeldMessage | null {
  const list = heldFor(key);
  const found = list.find(m => m.id === id) ?? null;
  if (found) put(key, list.filter(m => m !== found));
  return found;
}

interface Options {
  ready: boolean;
  deliver: (text: string) => Promise<void>;
  onRestore: (text: string) => void;
  onError?: (error: unknown) => void;
}

export interface HeldQueue {
  messages: HeldMessage[];
  undo: (id: string) => void;
  sendNow: (id: string) => void;
}

export function useHeldMessages(key: string, { ready, deliver, onRestore, onError }: Options): HeldQueue {
  const messages = useSyncExternalStore(subscribe, () => heldFor(key), () => heldFor(key));
  const latest = useRef({ deliver, onRestore, onError });
  latest.current = { deliver, onRestore, onError };
  const sending = useRef(false);
  const paused = useRef(false);

  const sendNow = useCallback((id: string) => {
    const message = take(key, id);
    if (!message || sending.current) { if (message) put(key, [message, ...heldFor(key)]); return; }
    sending.current = true;
    latest.current.deliver(message.text).catch(error => {
      put(key, [message, ...heldFor(key)]);
      paused.current = true;
      latest.current.onError?.(error);
    }).finally(() => { sending.current = false; });
  }, [key]);

  const undo = useCallback((id: string) => {
    const message = take(key, id);
    if (message) latest.current.onRestore(message.text);
  }, [key]);

  useEffect(() => {
    if (!ready) { paused.current = false; return; }
    if (messages[0] && !paused.current && !sending.current) sendNow(messages[0].id);
  }, [ready, messages, sendNow]);

  return { messages, undo, sendNow };
}
