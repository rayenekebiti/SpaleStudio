import { useTrustStore } from '../stores/trust-store';

export async function requestChatFolderTrust(folder: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (!useTrustStore.getState().isLoaded) {
    await useTrustStore.getState().loadTrustedFolders();
  }
  if (signal?.aborted) return false;
  if (useTrustStore.getState().isInsideTrusted(folder)) return true;
  if (useTrustStore.getState().pendingPrompt) return false;
  return new Promise<boolean>(resolve => {
    let done = false;
    let release = () => {};
    const finish = (trusted: boolean) => {
      if (done) return;
      done = true;
      release();
      signal?.removeEventListener('abort', abort);
      resolve(trusted && !signal?.aborted);
    };
    const accepted = () => finish(useTrustStore.getState().isInsideTrusted(folder));
    const abort = () => {
      finish(false);
      if (useTrustStore.getState().pendingPrompt?.onTrusted === accepted) {
        useTrustStore.getState().dismissPrompt();
      }
    };
    useTrustStore.getState().requestTrustPrompt(folder, [], accepted);
    release = useTrustStore.subscribe(state => {
      if (state.pendingPrompt && state.pendingPrompt.onTrusted !== accepted) finish(false);
      else if (state.promptAnswer && state.promptAnswer !== 'trust') finish(false);
    });
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}
