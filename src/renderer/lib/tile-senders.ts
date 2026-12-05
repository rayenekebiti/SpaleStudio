export interface TileSender {
  send: (text: string) => Promise<void>;
  interrupt: () => void;
}

const senders = new Map<string, TileSender>();

export function registerTileSender(sessionId: string, sender: TileSender): () => void {
  senders.set(sessionId, sender);
  return () => { if (senders.get(sessionId) === sender) senders.delete(sessionId); };
}

export function tileCanSend(sessionId: string): boolean {
  return senders.has(sessionId);
}

export function sendToTile(sessionId: string, text: string): Promise<void> {
  const sender = senders.get(sessionId);
  if (!sender) return Promise.reject(new Error('This agent is not ready yet. Open its tab and try again.'));
  return sender.send(text);
}

export function interruptTile(sessionId: string): void {
  senders.get(sessionId)?.interrupt();
}
