const busy = new Map<string, number>();
const held = new Map<string, Array<() => void>>();
export function beginPairActivity(workspace: string): (() => void) | null {
  if (held.has(workspace)) return null;
  busy.set(workspace, (busy.get(workspace) ?? 0) + 1);
  let done = false;
  return () => { if (!done) { done = true; const left = (busy.get(workspace) ?? 1) - 1; if (left) busy.set(workspace, left); else busy.delete(workspace); } };
}
export async function pairActivity<T>(workspace: string, action: () => Promise<T>, blocked: T): Promise<T> {
  const release = beginPairActivity(workspace);
  if (!release) return blocked;
  try { return await action(); } finally { release(); }
}
export function deferPairChange(workspace: string, action: () => void): boolean {
  const pending = held.get(workspace);
  if (!pending) return false;
  pending.push(action); return true;
}
export function holdPairInterjection(workspace: string): () => void {
  if (held.has(workspace) || busy.has(workspace)) throw Error('Pair review or a person’s interjection is in flight; wait for it to finish.');
  const pending: Array<() => void> = []; held.set(workspace, pending);
  let done = false;
  return () => { if (done) return; done = true; held.delete(workspace); for (const action of pending) action(); };
}
