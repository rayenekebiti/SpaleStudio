export function watchAgentHistoryContext(abort: AbortController, context: {
  read(): { projectId: string | null; workspaceId: string | null };
  subscribe(changed: () => void): () => void;
}): () => void {
  const initial = context.read();
  let stopped = false;
  let unsubscribe = () => {};
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    abort.signal.removeEventListener('abort', dispose);
  };
  const check = () => {
    const current = context.read();
    if (current.projectId !== initial.projectId || current.workspaceId !== initial.workspaceId) abort.abort();
  };
  if (abort.signal.aborted) return dispose;
  unsubscribe = context.subscribe(check);
  abort.signal.addEventListener('abort', dispose, { once: true });
  check();
  if (abort.signal.aborted) dispose();
  return dispose;
}
