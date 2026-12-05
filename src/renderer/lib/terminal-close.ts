type ClosePhase='closing'|'closed'|'failed';
const closeObservers=new Set<(id:string,phase:ClosePhase)=>void>();
export function subscribeTerminalCloses(observer:(id:string,phase:ClosePhase)=>void):()=>void {closeObservers.add(observer);return()=>{closeObservers.delete(observer);};}
function recordTerminalClosePhase(id:string,phase:ClosePhase):void {for(const observer of closeObservers)try{observer(id,phase);}catch{}}
const pending = new Map<string, Promise<void>>();

export function trackTerminalClose(id: string, close: () => unknown | Promise<unknown>): Promise<void> {
  const existing = pending.get(id);
  if (existing) return existing;
  const task = Promise.resolve().then(close).then(() => { recordTerminalClosePhase(id,'closed'); }, error => { recordTerminalClosePhase(id,'failed'); throw error; });
  const tracked = task.finally(() => { if (pending.get(id) === tracked) pending.delete(id); });
  pending.set(id, tracked);
  recordTerminalClosePhase(id,'closing');
  return tracked;
}

export function hasPendingTerminalClose(id: string): boolean {
  return pending.has(id);
}

export async function awaitPendingTerminalCloses(): Promise<void> {
  while (pending.size > 0) await Promise.allSettled([...pending.values()]);
}
