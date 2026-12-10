import { create } from 'zustand';
import type { RemoteSession, RemoteWorkspace } from '../renderer/lib/remote-sessions-model';
import { WebLink, linkAddress, reason, takeKey, type LinkState, type Push } from './link';
import { followLanguage } from './locale';

export type AgentTab = 'conversation' | 'terminal' | 'git' | 'files';
export interface AppInfo { version: string | null; computer: string | null; user: string | null; features: string[] | null }

interface WebState {
  link: LinkState;
  info: AppInfo | null;
  workspaces: RemoteWorkspace[];
  sessions: RemoteSession[];
  listed: boolean;
  listError: string;
  /** The open agent, or the form for a new one in a project. */
  open: { kind: 'agent'; id: string } | { kind: 'new'; workspaceId: string | null } | null;
  tab: AgentTab;
}

const SESSIONS_RENEW_MS = 20_000;
const WORKSPACES_AGAIN_MS = 400;

let link: WebLink | null = null;
let broken = false;

export const useWeb = create<WebState>(() => ({
  link: { phase: 'connecting', problem: '', computer: '', user: '', version: '', attempts: 0 },
  info: null,
  workspaces: [],
  sessions: [],
  listed: false,
  listError: '',
  open: null,
  tab: 'conversation',
}));

export function webCall<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return link ? link.call<T>(method, params) : Promise.reject(new Error('Not connected to SpaleStudio.'));
}
export const onPush = (listener: (push: Push) => void): (() => void) => link?.onPush(listener) ?? (() => undefined);
export const onReady = (listener: () => void): (() => void) => link?.onReady(listener) ?? (() => undefined);
export const linkWasBroken = (): boolean => broken;
export const tryAgain = (): void => link?.tryAgain();

export function openAgent(id: string, tab?: AgentTab): void {
  const now = useWeb.getState();
  const session = now.sessions.find((s) => s.id === id);
  useWeb.setState({ open: { kind: 'agent', id }, tab: tab ?? (now.open?.kind === 'agent' && now.open.id === id ? now.tab : session?.kind === 'terminal' ? 'terminal' : 'conversation') });
}
export const openNew = (workspaceId: string | null): void => useWeb.setState({ open: { kind: 'new', workspaceId } });
export const closeOpen = (): void => useWeb.setState({ open: null });
export const setTab = (tab: AgentTab): void => useWeb.setState({ tab });

let workspacesTimer: ReturnType<typeof setTimeout> | null = null;
function readWorkspacesSoon(): void {
  if (workspacesTimer) return;
  workspacesTimer = setTimeout(() => {
    workspacesTimer = null;
    void webCall<{ workspaces: RemoteWorkspace[] }>('workspaces.list').then((answer) => useWeb.setState({ workspaces: answer?.workspaces ?? [] }), () => undefined);
  }, WORKSPACES_AGAIN_MS);
}

export async function readLists(): Promise<void> {
  try {
    const [workspaces, sessions] = await Promise.all([
      webCall<{ workspaces: RemoteWorkspace[] }>('workspaces.list'),
      webCall<{ sessions: RemoteSession[] }>('sessions.list'),
    ]);
    useWeb.setState({ workspaces: workspaces?.workspaces ?? [], sessions: sessions?.sessions ?? [], listed: true, listError: '' });
  } catch (failure) {
    useWeb.setState({ listError: reason(failure) });
  }
}

function sessionPushed(session: RemoteSession): void {
  const now = useWeb.getState();
  const at = now.sessions.findIndex((s) => s.id === session.id);
  const sessions = at >= 0 ? now.sessions.map((s, i) => (i === at ? session : s)) : [...now.sessions, session];
  useWeb.setState({ sessions });
  if (session.workspaceId && !now.workspaces.some((w) => w.id === session.workspaceId)) readWorkspacesSoon();
}

function sessionClosed(id: string): void {
  useWeb.setState((now) => ({ sessions: now.sessions.filter((s) => s.id !== id) }));
}

/** Starts the page's link once: the key from the address, the connection, and the list of agents kept up to date. */
export function startWeb(address = linkAddress(location)): WebLink {
  if (link) return link;
  const key = takeKey();
  broken = key.broken;
  link = new WebLink(key.key, address);
  useWeb.setState({ link: link.state });
  link.onState((state) => useWeb.setState({ link: state }));
  link.onPush((push) => {
    if (push.kind === 'session' && push.session && typeof push.session === 'object') sessionPushed(push.session as RemoteSession);
    else if (push.kind === 'session-closed' && typeof push.sessionId === 'string') sessionClosed(push.sessionId);
  });
  let renew: ReturnType<typeof setInterval> | null = null;
  link.onState((state) => { if (state.phase !== 'ready' && renew) { clearInterval(renew); renew = null; } });
  link.onReady(() => {
    void webCall<AppInfo>('app.info').then((info) => useWeb.setState({ info }), () => useWeb.setState({ info: null }));
    void webCall<{ active?: string }>('language.get').then((status) => followLanguage(status?.active), () => undefined);
    void readLists();
    const watch = () => { void webCall('sessions.watch').catch(() => undefined); };
    watch();
    // The watch ends on the other side when it is not renewed; renewing it also keeps the link from going silent.
    if (renew) clearInterval(renew);
    renew = setInterval(watch, SESSIONS_RENEW_MS);
  });
  link.start();
  return link;
}

/** The feature groups the other side answers (app.info), or null when it did not say. */
export const hasFeature = (info: AppInfo | null, group: string): boolean => !info?.features || info.features.includes(group);
