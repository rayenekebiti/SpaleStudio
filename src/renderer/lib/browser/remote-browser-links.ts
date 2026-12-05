import { useTerminalRemoteStore } from '../../stores/terminal-remote-store';
import { sshComputers } from '../../stores/ssh-computers-store';
import { useSettingsStore } from '../../stores/settings-store';
import type { SshComputer } from '../ssh-computers';

const CHECK_EVERY_MS = 60_000;
const RETRY_AFTER_MS = 60_000;

const reachOf = (computer: SshComputer) => ({
  id: computer.id, host: computer.host, user: computer.user, port: computer.port ?? 0,
  keyFile: useSettingsStore.getState().settings.sshKeyFile ?? '',
});

function wanted(): SshComputer[] {
  const computers = sshComputers();
  const found = new Map<string, SshComputer>();
  for (const entry of Object.values(useTerminalRemoteStore.getState().byId)) {
    const host = (entry.remote.host ?? '').toLowerCase();
    const user = entry.remote.user ?? '';
    const computer = computers.find((c) => c.host.toLowerCase() === host && (!c.user || !user || c.user === user));
    if (computer) found.set(computer.id, computer);
  }
  return [...found.values()];
}

let installed = false;
export function installRemoteBrowserLinks(): void {
  if (installed || typeof window === 'undefined' || !window.spalestudio?.remoteConnect) return;
  installed = true;
  const busy = new Set<string>();
  const failedAt = new Map<string, number>();
  const ensure = () => {
    for (const computer of wanted()) {
      if (busy.has(computer.id) || Date.now() - (failedAt.get(computer.id) ?? 0) < RETRY_AFTER_MS) continue;
      busy.add(computer.id);
      void window.spalestudio.remoteConnect!(reachOf(computer), computer.name)
        .then(() => { failedAt.delete(computer.id); })
        .catch(() => { failedAt.set(computer.id, Date.now()); })
        .finally(() => { busy.delete(computer.id); });
    }
  };
  let known = '';
  useTerminalRemoteStore.subscribe((state) => {
    const now = Object.values(state.byId).map((entry) => entry.remote.processId).sort().join(',');
    if (now === known) return;
    known = now;
    ensure();
  });
  setInterval(ensure, CHECK_EVERY_MS);
}
