import { create } from 'zustand';
import type { SshComputer } from './ssh-computers';
import { useSettingsStore } from '../stores/settings-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useToastStore } from '../stores/toast-store';
import { useDestinationStore } from '../stores/destination-store';
import { openInAppBrowser } from './browser/open-url';
import { AGENT_CLIS } from '../../shared/agent-clis';

function reachOf(computer: SshComputer) {
  return { id: computer.id, host: computer.host, user: computer.user, port: computer.port ?? 0, keyFile: useSettingsStore.getState().settings.sshKeyFile ?? '' };
}
const reason = (failure: unknown) => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');


export interface RemotePage { localPort: number; remotePort: number; computer: string }
interface PagesState { pages: RemotePage[] }
export const useRemotePagesStore = create<PagesState>(() => ({ pages: [] }));

export async function refreshRemotePages(): Promise<void> {
  const list = await window.spalestudio.sshForwardList?.().catch(() => []) ?? [];
  useRemotePagesStore.setState({ pages: list });
}

export async function openRemotePage(computer: SshComputer, remotePort: number): Promise<void> {
  if (!window.spalestudio.sshForward) throw new Error('This build cannot reach pages on another computer yet.');
  const { localPort } = await window.spalestudio.sshForward(reachOf(computer), computer.name, remotePort);
  await refreshRemotePages();
  useDestinationStore.getState().close();
  openInAppBrowser(`http://127.0.0.1:${localPort}/`);
}

export async function closeRemotePage(localPort: number): Promise<void> {
  await window.spalestudio.sshForwardStop?.(localPort);
  await refreshRemotePages();
}


export interface RemoteEntry { name: string; dir: boolean; size: number; modified: string }

export async function listRemoteFolder(computer: SshComputer, path: string): Promise<{ path: string; entries: RemoteEntry[] }> {
  if (!window.spalestudio.sshFilesList) throw new Error('This build cannot open another computer\'s files yet.');
  return window.spalestudio.sshFilesList(reachOf(computer), path);
}

const OLD_BUILD = "This build cannot do that with another computer’s files yet.";

export async function sendToComputer(computer: SshComputer, localPaths: string[], remoteFolder: string): Promise<number> {
  if (!window.spalestudio.sshFilesUpload) throw new Error(OLD_BUILD);
  return (await window.spalestudio.sshFilesUpload(reachOf(computer), localPaths, remoteFolder)).sent;
}

export async function bringFromComputer(computer: SshComputer, remote: string, isFolder: boolean, localFolder: string): Promise<string> {
  if (!window.spalestudio.sshFilesDownload) throw new Error(OLD_BUILD);
  return (await window.spalestudio.sshFilesDownload(reachOf(computer), remote, isFolder, localFolder)).localPath;
}

export async function deleteOnComputer(computer: SshComputer, remote: string, isFolder: boolean): Promise<number> {
  if (!window.spalestudio.sshFilesDelete) throw new Error(OLD_BUILD);
  return (await window.spalestudio.sshFilesDelete(reachOf(computer), remote, isFolder)).removed;
}

export async function renameOnComputer(computer: SshComputer, remote: string, newName: string): Promise<void> {
  if (!window.spalestudio.sshFilesRename) throw new Error(OLD_BUILD);
  await window.spalestudio.sshFilesRename(reachOf(computer), remote, newName);
}

export async function newFolderOnComputer(computer: SshComputer, parentFolder: string, name: string): Promise<void> {
  if (!window.spalestudio.sshFilesNewFolder) throw new Error(OLD_BUILD);
  await window.spalestudio.sshFilesNewFolder(reachOf(computer), parentFolder, name);
}

export async function sendOnToComputer(from: SshComputer, remote: string, isFolder: boolean, to: SshComputer, toFolder: string): Promise<void> {
  if (!window.spalestudio.sshFilesSendOn) throw new Error(OLD_BUILD);
  await window.spalestudio.sshFilesSendOn(reachOf(from), remote, isFolder, reachOf(to), toFolder);
}

const copies = new Map<string, { computer: SshComputer; remote: string }>();

export function remoteJoin(folder: string, name: string): string {
  const windows = /^\/?[A-Za-z]:/.test(folder);
  const sep = windows && folder.includes('\\') ? '\\' : '/';
  return `${folder.replace(/[\\/]+$/, '')}${sep}${name}`;
}

export async function openRemoteFile(computer: SshComputer, remote: string): Promise<void> {
  if (!window.spalestudio.sshFilesFetch) throw new Error('This build cannot open another computer\'s files yet.');
  const { localPath } = await window.spalestudio.sshFilesFetch(reachOf(computer), computer.name, remote);
  copies.set(localPath, { computer, remote });
  watchSaves();
  useDestinationStore.getState().close();
  await useFileExplorerStore.getState().openFile(localPath);
}

let watching = false;
function watchSaves(): void {
  if (watching) return;
  watching = true;
  useFileExplorerStore.subscribe((state, previous) => {
    for (const file of state.openFiles) {
      const copy = copies.get(file.path);
      if (!copy) continue;
      const before = previous.openFiles.find((f) => f.path === file.path);
      if ((before?.isDirty || before?.isSaving) && !file.isDirty && !file.isSaving) {
        void window.spalestudio.sshFilesSendBack?.(reachOf(copy.computer), file.path, copy.remote)
          .then(() => useToastStore.getState().addToast('success', `Saved on ${copy.computer.name}`, 2500))
          .catch((failure) => useToastStore.getState().addToast('error', `Not saved on ${copy.computer.name}: ${reason(failure)}`, 8000));
      }
    }
  });
}

const remoteClis = new Map<string, { at: number; ids: Promise<string[]> }>();
const REMOTE_CLIS_FRESH_MS = 60_000;

/** The agent CLIs a saved computer can start, asked over ssh and kept for a minute. */
export function agentClisOn(computer: SshComputer, fresh = false): Promise<string[]> {
  const known = remoteClis.get(computer.id);
  if (known && !fresh && Date.now() - known.at < REMOTE_CLIS_FRESH_MS) return known.ids;
  if (!window.spalestudio.sshAgentClis) return Promise.reject(new Error('This build cannot look for agents on another computer yet.'));
  const bins = [...new Set(AGENT_CLIS.map(cli => cli.bin).filter(Boolean))];
  const ids = window.spalestudio.sshAgentClis(reachOf(computer), bins)
    .then(found => AGENT_CLIS.filter(cli => found.includes(cli.bin)).map(cli => cli.id));
  ids.catch(() => remoteClis.delete(computer.id));
  remoteClis.set(computer.id, { at: Date.now(), ids });
  return ids;
}
