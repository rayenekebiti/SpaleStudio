import { flushAllAgentDrafts, hasUnsavedAgentDrafts, setAgentDraftCloseLocked } from '../components/terminal/agent-session-gui-drafts';
import { useToastStore } from '../stores/toast-store';
import { flushPendingSwarmDrafts, hasPendingSwarmDrafts } from './swarm-wizard-drafts';

interface CloseRequest { requestId: string; error?: string }
interface ClosePort {
  agentDraftRegister(): Promise<void>;
  agentDraftCloseAck(requestId: string, ok: boolean, error?: string): Promise<void>;
  onAgentDraftPrepareClose(callback: (request: CloseRequest) => void): () => void;
  onAgentDraftReleaseClose(callback: (request: CloseRequest) => void): () => void;
}
interface DraftPort { lock(value: boolean): void; flush(): Promise<void>; dirty(): boolean; error(message: string): void; freeze?(): () => void }

export function startAgentDraftCloseResponder(api: ClosePort, drafts: DraftPort): () => void {
  let current: string | undefined;
  let registered = false;
  let thaw: (() => void) | undefined;
  let disposed = false;
  drafts.lock(true);
  const offPrepare = api.onAgentDraftPrepareClose(({ requestId }) => {
    if (disposed || !requestId || requestId === current) return;
    current = requestId; drafts.lock(true);
    thaw ??= drafts.freeze?.();
    void (async () => {
      let error: string | undefined;
      try {
        await drafts.flush();
        if (drafts.dirty()) throw new Error('An agent draft is still waiting to be saved.');
      } catch (failure) { error = String(failure).slice(0, 600); }
      if (disposed || current !== requestId) return;
      try { await api.agentDraftCloseAck(requestId, !error, error); }
      catch { }
    })();
  });
  const offRelease = api.onAgentDraftReleaseClose(({ requestId, error }) => {
    if (disposed || requestId !== current) return;
    current = undefined;
    thaw?.(); thaw = undefined;
    drafts.lock(!registered);
    if (error) drafts.error(error);
  });
  void api.agentDraftRegister().then(() => {
    if (disposed) return;
    registered = true;
    if (!current) drafts.lock(false);
  }).catch(error => {
    if (!disposed) drafts.error(`Safe draft closing is unavailable. Open a terminal to continue: ${String(error)}`);
  });
  return () => { disposed = true; offPrepare(); offRelease(); thaw?.(); thaw = undefined; };
}

export function freezeAgentWindowInput(root: HTMLElement | null): () => void {
  if (!root) return () => {};
  const wasInert = root.inert;
  root.inert = true;
  return () => { root.inert = wasInert; };
}

let started = false;
export function installAgentDraftCloseResponder(): void {
  if (started) return;
  started = true;
  startAgentDraftCloseResponder(window.spalestudio, {
    lock: setAgentDraftCloseLocked,
    flush: async () => {
      flushPendingSwarmDrafts();
      await flushAllAgentDrafts();
      flushPendingSwarmDrafts();
    },
    dirty: () => hasUnsavedAgentDrafts() || hasPendingSwarmDrafts(),
    freeze: () => freezeAgentWindowInput(document.getElementById('root')),
    error: message => useToastStore.getState().addToast('error', message),
  });
}
