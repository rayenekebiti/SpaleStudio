import { useSwarmStore } from '../stores/swarm-store';
import { languageStatus, requestLanguage } from './language';
import { chatCapable, chatDefaultConfig, useChatStore } from '../stores/chat-store';
import { useTerminalStore, terminalInstances, terminalSerializeAddons } from '../stores/terminal-store';
import { useTrustStore } from '../stores/trust-store';
import { useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import { swarmController } from './swarm/controller';
import { safeSwarm } from './automation-contract';
import { prepareSwarmOptions } from './automation-swarm-options';
import { useBots, sayToBot, createBot, startBot } from './bots/bots';
import { recentRawOutput, tapTerminalOutput } from './terminal-io';
import { writeTerminal } from './terminal-input';
import { CREW, type BudId } from '../components/routines/buds';
import { AGENT_CLIS } from '../../shared/agent-clis';
import { remoteSessionMethods } from './remote-sessions';
import { remoteStudioMethods } from './remote-studio';
import { remoteFeatures } from './remote-studio-model';
import { offscreenSerializer, offscreenTerminal } from './offscreen-screens';
import { detectShellsOnce } from './detected-shells';
import type { SwarmAgentConfig, SwarmRole } from './swarm/types';

type Params = Record<string, unknown>;
const str = (value: unknown, most = 20_000): string => (typeof value === 'string' ? value.slice(0, most) : '');
const appCall = (method: string, ...args: unknown[]): Promise<any> =>
  (window.spalestudio as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method](...args);

function items(thread: { items?: Array<{ id: string; kind: string; text: string; title?: string | null; createdAt: number; streaming?: boolean }> } | null | undefined) {
  return (thread?.items ?? []).slice(-100).map((item) => ({ id: item.id, kind: item.kind, text: str(item.text, 8000), title: item.title ?? null, at: item.createdAt, streaming: !!item.streaming }));
}

async function thread(id: string) {
  const result = await appCall('chatThreads', 'get', { id, limit: 100 });
  if (!result?.ok || !result.thread) throw new Error('That conversation is not here any more.');
  return result.thread;
}

function swarmOf(id: string) {
  const swarm = useSwarmStore.getState().swarms[id];
  if (!swarm) throw new Error('That Swarm is not here any more.');
  return swarm;
}

const ROLES: SwarmRole[] = ['coordinator', 'builder', 'scout', 'reviewer', 'verifier', 'custom'];

async function trustedFolders(): Promise<string[]> {
  const trust = useTrustStore.getState();
  if (!trust.isLoaded) await trust.loadTrustedFolders();
  return useTrustStore.getState().trustedFolders.filter((f) => f.level === 'trusted').map((f) => f.path);
}
async function requireTrusted(path: string, once = false): Promise<string> {
  const folder = str(path, 1000).trim();
  if (!folder) throw new Error('Choose a folder on this computer.');
  await trustedFolders();
  if (useTrustStore.getState().getTrustLevel(folder) !== 'trusted') {
    throw new Error(once
      ? 'SpaleStudio on this computer opens tabs only in trusted folders, so "this time only" is not possible. Choose Always trust, or a trusted folder.'
      : 'That folder is not trusted on this computer. Trust it there first, or choose a trusted one.');
  }
  return folder;
}
async function chatProviders() {
  const chat = useChatStore.getState();
  return chat.providers.length ? chat.providers : chat.loadProviders();
}

interface Watcher { renewed: number; ready: boolean; queue: string[]; bytes: number; size: string; timer: ReturnType<typeof setInterval>; untap: () => void }
const watchers = new Map<string, Watcher>();
const MAX_QUEUED = 1 << 20;
const outbox = new Map<number, Promise<unknown>>();
function sendTo(conn: number, event: Record<string, unknown>): void {
  const next = (outbox.get(conn) ?? Promise.resolve()).then(() => window.spalestudio.remoteControlReply?.(conn, { event })).catch(() => undefined);
  outbox.set(conn, next);
}
function sizeOf(sessionId: string): { cols: number; rows: number } {
  const term = terminalInstances.get(sessionId) ?? offscreenTerminal(sessionId);
  return term ? { cols: term.cols, rows: term.rows } : { cols: 0, rows: 0 };
}
function stopWatch(key: string): void {
  const watcher = watchers.get(key);
  if (!watcher) return;
  clearInterval(watcher.timer); watcher.untap(); watchers.delete(key);
  const conn = key.slice(0, key.indexOf(':'));
  if (![...watchers.keys()].some((k) => k.startsWith(`${conn}:`))) outbox.delete(Number(conn));
}
function snapshot(conn: number, sessionId: string, watcher: Watcher): void {
  const mounted = terminalInstances.get(sessionId);
  const term = mounted ?? offscreenTerminal(sessionId);
  const addon = mounted ? terminalSerializeAddons.get(sessionId) : offscreenSerializer(sessionId);
  const send = (screen: string) => {
    watcher.queue = []; watcher.bytes = 0;
    const size = sizeOf(sessionId);
    watcher.size = `${size.cols}x${size.rows}`;
    sendTo(conn, { kind: 'terminal', sessionId, screen, ...size });
    watcher.ready = true;
  };
  if (term && addon) term.write('', () => { let screen = ''; try { screen = addon.serialize({ scrollback: 500 }); } catch { screen = recentRawOutput(sessionId); } send(screen); });
  else send(recentRawOutput(sessionId));
}
function watch(conn: number, sessionId: string): void {
  const key = `${conn}:${sessionId}`;
  const existing = watchers.get(key);
  if (existing) { existing.renewed = Date.now(); return; }
  const watcher: Watcher = { renewed: Date.now(), ready: false, queue: [], bytes: 0, size: '', untap: () => undefined, timer: setInterval(() => {
    if (Date.now() - watcher.renewed > 45_000 || !useTerminalStore.getState().sessions.some((s) => s.id === sessionId)) { stopWatch(key); return; }
    if (!watcher.ready) return;
    const size = sizeOf(sessionId);
    const resized = `${size.cols}x${size.rows}` !== watcher.size;
    if (!watcher.queue.length && !resized) return;
    watcher.size = `${size.cols}x${size.rows}`;
    const data = watcher.queue.join('');
    watcher.queue = []; watcher.bytes = 0;
    sendTo(conn, { kind: 'terminal-data', sessionId, data, ...size });
  }, 40) };
  watcher.untap = tapTerminalOutput(sessionId, (data) => {
    if (!watcher.ready) return;
    watcher.queue.push(data); watcher.bytes += data.length;
    if (watcher.bytes > MAX_QUEUED) { watcher.ready = false; snapshot(conn, sessionId, watcher); }
  });
  watchers.set(key, watcher);
  snapshot(conn, sessionId, watcher);
}

const methods: Record<string, (p: Params, conn: number) => Promise<unknown> | unknown> = {
  'language.get': () => languageStatus(),
  'language.set': (p) => requestLanguage(p.language),
  'trust.list': async () => ({ folders: await trustedFolders() }),
  'trust.add': async (p) => {
    const folder = str(p.path, 1000).trim();
    if (!folder) throw new Error('Choose a folder on this computer.');
    await trustedFolders();
    if (useTrustStore.getState().getTrustLevel(folder) !== 'trusted') {
      const result = await window.spalestudio.trustSaveFolder(folder, 'trusted', []);
      if (result && result.ok === false) {
        throw new Error(result.reason === 'declined' ? 'Trust for that folder was declined on this computer.'
          : result.reason === 'unsafe-root' ? 'A drive or the home folder is never trusted. Choose a project folder.'
          : 'That folder could not be trusted. Check that it exists on this computer.');
      }
      await useTrustStore.getState().loadTrustedFolders();
    }
    return { folders: await trustedFolders() };
  },
  'trust.remove': async (p) => {
    const folder = str(p.path, 1000).trim();
    if (!folder) throw new Error('Choose a folder on this computer.');
    await trustedFolders();
    await window.spalestudio.trustRemoveFolder(folder);
    await useTrustStore.getState().loadTrustedFolders();
    return { folders: await trustedFolders() };
  },
  'create.options': async () => {
    const providers = (await chatProviders()).filter(chatCapable).map((p) => ({ id: p.provider, name: p.label }));
    return {
      providers, folders: await trustedFolders(), roles: ROLES,
      clis: AGENT_CLIS.filter((c) => !c.extra).map((c) => ({ id: c.id, name: c.name })),
      buds: CREW.map((b) => ({ id: b.id, name: b.name, line: b.line })),
      shells: (await detectShellsOnce()).map((s) => ({ id: s.id, label: s.name, default: s.isDefault })),
    };
  },
  'chat.create': async (p) => {
    const providers = await chatProviders();
    const provider = providers.find((x) => x.provider === p.provider && chatCapable(x)) ?? providers.find(chatCapable);
    if (!provider) throw new Error('No agent on this computer can chat yet.');
    const cwd = await requireTrusted(str(p.cwd, 1000));
    const thread = await useChatStore.getState().create({ ...chatDefaultConfig(providers, cwd, provider.provider), provider: provider.provider, cwd }, str(p.title, 120).trim() || undefined);
    const text = str(p.text);
    if (text.trim()) await useChatStore.getState().send(thread.id, text);
    return { id: thread.id };
  },
  'bud.create': async (p) => {
    const name = str(p.name, 80).trim();
    const job = str(p.job, 4000).trim();
    if (!name || !job) throw new Error('A Bud needs a name and a job.');
    const bud = (CREW.some((b) => b.id === p.bud) ? p.bud : CREW[0].id) as BudId;
    const cwd = await requireTrusted(str(p.cwd, 1000));
    const made = await createBot({ name, bud, job, about: '', provider: str(p.provider, 60) || 'claude', cwd, mode: 'ask' });
    await startBot(made.id);
    return { id: made.id };
  },
  'swarm.create': async (p) => {
    await swarmController.start();
    if (!useSwarmStore.getState().hydrated) throw new Error('SpaleSwarm is not ready on this computer yet.');
    const rootPath = await requireTrusted(str(p.rootPath, 1000));
    const name = str(p.name, 120).trim() || 'SpaleSwarm';
    const goal = str(p.goal, 8000).trim();
    if (!goal) throw new Error('Say what the Swarm should do.');
    const raw = Array.isArray(p.agents) ? (p.agents as Params[]).slice(0, 8) : [];
    const agents: SwarmAgentConfig[] = raw.map((a) => ({
      label: str(a.label, 60).trim(), role: (ROLES.includes(a.role as SwarmRole) ? a.role : 'builder') as SwarmRole,
      agentType: str(a.agentType, 60), autoApprove: false, launchMode: 'normal',
      ...(str(a.model, 96).trim() ? { model: str(a.model, 96).trim() } : {}),
    }));
    if (!agents.length) throw new Error('Give the Swarm at least one agent.');
    if (agents.some((a) => !a.label || !AGENT_CLIS.some((c) => c.id === a.agentType))) throw new Error('Every agent needs a name and an agent CLI.');
    if (new Set(agents.map((a) => a.label.toLowerCase())).size !== agents.length) throw new Error('Give every agent its own name.');
    const selection = await prepareSwarmOptions({ name, goal, rootPath, agents }, appCall);
    const workspaceId = useOpenWorkspacesStore.getState().createSwarmWorkspace();
    if (!workspaceId) throw new Error('A new Swarm could not be made here.');
    await swarmController.createSwarm(workspaceId, { name, goal, rootPath, agents, ...selection }, {});
    if (!useSwarmStore.getState().swarms[workspaceId]) throw new Error('The Swarm did not start.');
    return { id: workspaceId };
  },

  'terminal.list': () => useTerminalStore.getState().sessions.filter((s) => !s.chatOwned)
    .map((s) => ({ id: s.id, name: s.name, type: s.type, cliId: s.cliId ?? null, isActive: s.isActive })),
  'terminal.watch': (p, conn) => {
    const sessionId = str(p.sessionId, 200);
    if (!useTerminalStore.getState().sessions.some((s) => s.id === sessionId)) throw new Error('That terminal is not here any more.');
    watch(conn, sessionId);
    return true;
  },
  'terminal.unwatch': (p, conn) => { stopWatch(`${conn}:${str(p.sessionId, 200)}`); return true; },
  'terminal.write': (p) => {
    const sessionId = str(p.sessionId, 200);
    if (!useTerminalStore.getState().sessions.some((s) => s.id === sessionId && s.isActive)) throw new Error('That terminal is not running here.');
    writeTerminal(sessionId, str(p.data, 8000));
    return true;
  },

  hello: async () => ({ name: (await appCall('getSystemInfo').catch(() => null))?.hostname ?? null, at: Date.now() }),

  overview: async () => {
    const swarms = Object.values(useSwarmStore.getState().swarms).map((s) => ({ ...safeSwarm(s), messages: undefined }));
    const bots = useBots.getState();
    const buds = bots.order.map((id) => bots.bots[id]).filter(Boolean).map((b) => ({ id: b.id, name: b.name, bud: b.bud, job: str(b.job, 400), threadId: b.threadId }));
    const chats = await appCall('chatThreads', 'list', { limit: 100 }).catch(() => null);
    return { swarms, buds, chats: Array.isArray(chats?.threads) ? chats.threads : Array.isArray(chats) ? chats : [] };
  },

  'swarm.read': (p) => {
    const swarm = swarmOf(str(p.id, 200));
    const sessions = new Map(swarm.agents.map((a) => [a.id, a.sessionId ?? null]));
    const safe = safeSwarm(swarm);
    return { ...safe, agents: safe.agents.map((a) => ({ ...a, sessionId: sessions.get(a.id) ?? null })), messages: swarm.messages.slice(-100).map((m) => ({ id: m.id, fromAgentId: m.fromAgentId, toAgentId: m.toAgentId, content: str(m.content, 8000), timestamp: m.timestamp, type: m.type })) };
  },
  'swarm.send': async (p) => {
    const swarm = swarmOf(str(p.id, 200));
    const wanted = str(p.target, 200) || 'all';
    const target = wanted === 'all' ? '@all' : swarm.agents.find((a) => a.id === wanted || a.label === wanted)?.label;
    if (!target) throw new Error('No agent of that name in this Swarm.');
    const text = str(p.text);
    if (!text.trim()) throw new Error('Write something to send.');
    return { delivery: await swarmController.sendOperatorMessage(swarm.workspaceId, target, text) };
  },
  'swarm.stop': async (p) => {
    const swarm = swarmOf(str(p.id, 200));
    await swarmController.stopAll(swarm.workspaceId, { mode: 'graceful', reason: 'Stopped from another computer of the owner', preserveProgress: true, haltWorkspace: true });
    return safeSwarm(useSwarmStore.getState().swarms[swarm.workspaceId]);
  },
  'swarm.resume': async (p) => {
    const swarm = swarmOf(str(p.id, 200));
    await swarmController.resumeMission(swarm.workspaceId, swarm.agents.map((a) => a.id), {});
    return safeSwarm(useSwarmStore.getState().swarms[swarm.workspaceId]);
  },

  'bud.read': async (p) => {
    const bud = useBots.getState().bots[str(p.id, 200)];
    if (!bud) throw new Error('That Bud is not here any more.');
    return { id: bud.id, name: bud.name, items: bud.threadId ? items(await thread(bud.threadId).catch(() => null)) : [] };
  },
  'bud.say': async (p) => {
    const text = str(p.text);
    if (!text.trim()) throw new Error('Write something to say.');
    await sayToBot(str(p.id, 200), text);
    return true;
  },

  'chat.read': async (p) => {
    const t = await thread(str(p.id, 200));
    return { id: t.id, title: t.title, provider: t.provider, status: t.status, items: items(t) };
  },
  'chat.send': async (p) => {
    const id = str(p.id, 200);
    await thread(id);
    const text = str(p.text);
    if (!text.trim()) throw new Error('Write something to send.');
    return appCall('chatThreads', 'send', { id, text, requestId: `remote:${Date.now().toString(36)}`, attachments: [] });
  },

  ...remoteSessionMethods({ push: sendTo, requireTrusted, features: () => remoteFeatures(Object.keys(methods)) }),
  ...remoteStudioMethods(sendTo),
};

let installed = false;
export function installRemoteControl(): void {
  if (installed || !window.spalestudio.onRemoteRequest) return;
  installed = true;
  window.spalestudio.onRemoteRequest((message: { conn: number; request: { id: unknown; method: string; params?: Params } }) => {
    const { conn, request } = message ?? ({} as never);
    const run = methods[request?.method];
    const reply = (body: Record<string, unknown>) => { void window.spalestudio.remoteControlReply?.(conn, { id: request.id, ...body }); };
    if (!run) { reply({ error: 'This SpaleStudio does not do that.' }); return; }
    Promise.resolve().then(() => run(request.params ?? {}, conn))
      .then((result) => reply({ result: result ?? null }))
      .catch((error) => reply({ error: String((error as Error)?.message ?? error).replace(/^Error:\s*/, '') }));
  });
  let queued: ReturnType<typeof setTimeout> | null = null;
  const changed = (kind: string) => {
    if (queued) return;
    queued = setTimeout(() => { queued = null; void window.spalestudio.remoteControlNotify?.({ kind }); }, 600);
  };
  useSwarmStore.subscribe((state, prev) => { if (state.swarms !== prev.swarms) changed('swarm'); });
  useBots.subscribe((state, prev) => { if (state.bots !== prev.bots || state.order !== prev.order) changed('buds'); });
  useChatStore.subscribe((state, prev) => { if (state.threads !== prev.threads) changed('chat'); });
}
