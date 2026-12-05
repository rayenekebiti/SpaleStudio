import type { BoardStatus } from '../../shared/types';
import { useSwarmStore } from '../stores/swarm-store';
import { swarmController } from './swarm/controller';
import { activityTextForDisplay } from './swarm/activity-text';
import { BOARD_CHANGED_EVENT } from './board/open-project';
import { boardColumns, boardList, memoryGraphView, swarmDetail, swarmSummary } from './remote-studio-model';
import { useBrowserStore } from '../components/browser/browser-store';
import { browserWebUrl, currentBrowserWorkspace, openWorkspaceBrowser } from './browser/workspace-browser';
import { useDestinationStore } from '../stores/destination-store';

type Params = Record<string, unknown>;
type Method = (p: Params, conn: number) => Promise<unknown> | unknown;
type Push = (conn: number, event: Record<string, unknown>) => void;

const SCREEN_WIDTH = 1280;
const SCREEN_MOST_WIDTH = 3840;
const SCREEN_QUALITY = 0.72;
const SCREEN_WATCH_EXPIRES_MS = 45_000;
const SCREEN_MOST_FPS = 2;
const TAB_SETTLE_MS = 10_000;
const SCREEN_INPUT_ACTIONS = ['move', 'click', 'double', 'right', 'scroll', 'down', 'up', 'type', 'key'];
const SCREEN_INPUT_MOST_TEXT = 2000;
const SCREEN_INPUT_MOST_NOTCHES = 100;

const str = (value: unknown, most = 20_000): string => (typeof value === 'string' ? value.slice(0, most) : '');
const line = (text: string | undefined): string | null => activityTextForDisplay(text);

function swarmNamed(id: unknown) {
  const swarm = useSwarmStore.getState().swarms[str(id, 200)];
  if (!swarm) throw new Error('That Swarm is not here any more.');
  return swarm;
}

async function boardColumnsOf(): Promise<Array<{ id: BoardStatus; label: string }>> {
  const { COLUMNS } = await import('../components/panels/BoardPanel');
  return COLUMNS.map((column) => ({ id: column.id, label: column.label }));
}

async function boardOf(boardId: string) {
  const projects = await window.spalestudio.boardProjectsGet();
  const project = projects.find((p) => p.id === boardId);
  if (!project) throw new Error('That board is not here any more.');
  return project;
}

async function cardOf(cardId: string) {
  for (const project of await window.spalestudio.boardProjectsGet()) {
    const card = (await window.spalestudio.boardTasksGet(project.id)).find((task) => task.id === cardId);
    if (card) return card;
  }
  throw new Error('That card is not on any board here.');
}

async function statusOf(value: unknown, fallback?: BoardStatus): Promise<BoardStatus> {
  const wanted = str(value, 40).trim();
  const columns = await boardColumnsOf();
  const column = wanted ? columns.find((c) => c.id === wanted || c.label.toLowerCase() === wanted.toLowerCase()) : undefined;
  if (column) return column.id;
  if (!wanted && fallback) return fallback;
  throw new Error(`Say which column: ${columns.map((c) => c.id).join(', ')}.`);
}

const boardChanged = (boardId: string | null) => { window.dispatchEvent(new CustomEvent(BOARD_CHANGED_EVENT, { detail: boardId })); };

const sleep = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });
const whole = (value: unknown, fallback: number, most: number): number =>
  (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), most) : fallback);

function base64Of(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at++) bytes[at] = text.charCodeAt(at);
  return bytes;
}

async function jpegOf(png: Uint8Array<ArrayBuffer>, maxWidth: number): Promise<{ jpeg: string; width: number; height: number }> {
  const image = await createImageBitmap(new Blob([png], { type: 'image/png' }));
  const scale = Math.min(1, maxWidth / image.width);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')?.drawImage(image, 0, 0, width, height);
  image.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: SCREEN_QUALITY });
  return { jpeg: base64Of(new Uint8Array(await blob.arrayBuffer())), width, height };
}

function browserTabs() {
  const store = useBrowserStore.getState();
  return { workspace: store.workspaceId, tabs: store.tabs.map((tab) => ({ id: tab.id, url: tab.url, title: tab.title ?? null, loading: tab.isLoading, active: tab.id === store.activeTabId })) };
}

async function pageScope(tabId: unknown): Promise<string> {
  const wanted = str(tabId, 200);
  const store = useBrowserStore.getState();
  if (wanted && store.tabs.some((tab) => tab.id === wanted) && store.activeTabId !== wanted) {
    store.activateTab(wanted);
    const until = Date.now() + TAB_SETTLE_MS;
    await sleep(300);
    while (Date.now() < until && useBrowserStore.getState().activeTab()?.isLoading) await sleep(250);
  } else if (wanted && !store.tabs.some((tab) => tab.id === wanted)) {
    throw new Error('That Browser tab is not open. browser.tabs lists them.');
  }
  const scope = useBrowserStore.getState().workspaceId ?? currentBrowserWorkspace();
  const pages = (await window.spalestudio.browserPhoneTabs?.())?.tabs ?? [];
  if (!pages.some((page) => page.id === scope && page.mounted)) throw new Error('The Browser is not open in SpaleStudio. Open a page with browser.open first.');
  return scope;
}

async function captureScreen(p: Params) {
  const width = whole(p.maxWidth, SCREEN_WIDTH, SCREEN_MOST_WIDTH);
  const shot = await window.spalestudio.deskScreen?.(typeof p.monitor === 'number' ? Math.round(p.monitor) : -1, width, Math.round(SCREEN_QUALITY * 100));
  if (!shot) throw new Error('This SpaleStudio cannot read the screen.');
  if (shot.jpeg) return { jpeg: shot.jpeg, width: shot.width, height: shot.height, monitor: shot.monitor, monitors: shot.monitors };
  if (!shot.png) throw new Error('This SpaleStudio cannot read the screen.');
  const image = await jpegOf(bytesOf(shot.png), width);
  return { ...image, monitor: shot.monitor, monitors: shot.monitors };
}

interface ScreenWatcher { renewed: number; timer: ReturnType<typeof setInterval>; busy: boolean }
const screenWatchers = new Map<number, ScreenWatcher>();

function stopScreenWatch(conn: number): void {
  const watcher = screenWatchers.get(conn);
  if (!watcher) return;
  clearInterval(watcher.timer);
  screenWatchers.delete(conn);
}

export function remoteStudioMethods(push: Push): Record<string, Method> {
  return {
    'swarm.list': () => ({ swarms: Object.values(useSwarmStore.getState().swarms).map((swarm) => swarmSummary(swarm, line)) }),

    'swarm.get': (p) => swarmDetail(swarmNamed(p.id), line),

    'swarm.start': async (p) => {
      const swarm = swarmNamed(p.id);
      await swarmController.resumeMission(swarm.workspaceId, swarm.agents.map((a) => a.id), {});
      return swarmSummary(useSwarmStore.getState().swarms[swarm.workspaceId] ?? swarm, line);
    },

    'board.list': async () => {
      const [projects, summary] = await Promise.all([window.spalestudio.boardProjectsGet(), window.spalestudio.boardSummary().catch(() => null)]);
      return { boards: boardList(projects, Object.values(useSwarmStore.getState().swarms)), summary };
    },

    'board.get': async (p) => {
      const project = await boardOf(str(p.id, 200));
      const [tasks, columns] = await Promise.all([window.spalestudio.boardTasksGet(project.id), boardColumnsOf()]);
      return { id: project.id, name: project.name, columns: boardColumns(columns, tasks) };
    },

    'board.add': async (p) => {
      const project = await boardOf(str(p.boardId, 200));
      const title = str(p.title, 1000).trim();
      if (!title) throw new Error('Give the card a title.');
      const status = await statusOf(p.status, 'todo');
      const made = await window.spalestudio.boardTaskCreate(project.id, title, status);
      if (!made.ok || !made.task) throw new Error(made.error || 'The card was not added.');
      boardChanged(project.id);
      return { card: made.task };
    },

    'board.update': async (p) => {
      const card = await cardOf(str(p.cardId, 200));
      const title = str(p.title, 1000).trim();
      if (!title) throw new Error('Give the card a title.');
      const renamed = await window.spalestudio.boardTaskRename(card.id, title);
      if (!renamed.ok) throw new Error(renamed.error || 'The card was not renamed.');
      boardChanged(card.projectId);
      return { ok: true, title: renamed.title ?? title };
    },

    'board.move': async (p) => {
      const card = await cardOf(str(p.cardId, 200));
      const status = await statusOf(p.status);
      const moved = await window.spalestudio.boardTaskMove(card.id, status);
      if (!moved.ok) throw new Error(moved.error || 'The card was not moved.');
      boardChanged(card.projectId);
      return { ok: true, status };
    },

    'board.delete': async (p) => {
      const card = await cardOf(str(p.cardId, 200));
      const deleted = await window.spalestudio.boardTaskDelete(card.id);
      if (!deleted.ok) throw new Error('The card was not deleted.');
      boardChanged(card.projectId);
      return { ok: true };
    },

    'memory.graph': async (p) => {
      const [graph, hubs] = await Promise.all([window.spalestudio.memoryGraph(), window.spalestudio.memoryHubsGet()]);
      return memoryGraphView(graph, hubs, p.limit);
    },

    'memory.note': async (p) => {
      const note = await window.spalestudio.memoryNoteGet(str(p.id, 4000));
      if (!note) throw new Error('That note is not here any more.');
      return {
        id: note.id, title: note.title, hub: note.hub, file: note.file, markdown: note.body, words: note.words,
        links: note.links, backlinks: note.backlinks, updatedAt: new Date(note.updatedAtMs).toISOString(), partial: !!note.metadataPartial,
      };
    },

    'browser.tabs': async () => ({ ...browserTabs(), pages: (await window.spalestudio.browserPhoneTabs?.())?.tabs ?? [] }),

    'browser.open': async (p) => {
      const url = browserWebUrl(str(p.url, 8192));
      if (!url) throw new Error('That is not a web address.');
      if (!openWorkspaceBrowser(url)) throw new Error('The Browser did not open it.');
      if (useDestinationStore.getState().open && useDestinationStore.getState().open !== 'chat') useDestinationStore.getState().close();
      return browserTabs();
    },

    'browser.navigate': async (p) => {
      const url = browserWebUrl(str(p.url, 8192));
      if (!url) throw new Error('That is not a web address.');
      await pageScope(p.tabId);
      useBrowserStore.getState().navigateActive(url);
      return browserTabs();
    },

    'browser.close': async (p) => {
      const id = str(p.tabId, 200);
      if (!useBrowserStore.getState().tabs.some((tab) => tab.id === id)) throw new Error('That tab is not open.');
      useBrowserStore.getState().closeTab(id);
      return browserTabs();
    },

    'browser.read': async (p) => {
      const scope = await pageScope(p.tabId);
      const page = await window.spalestudio.browserPhonePage?.(scope, 'read', {});
      if (!page) throw new Error('This SpaleStudio cannot read Browser pages.');
      return page;
    },

    'browser.screenshot': async (p) => {
      const scope = await pageScope(p.tabId);
      const shot = await window.spalestudio.browserCapture(scope);
      if (!shot?.ok || !shot.bytes) throw new Error(shot?.error || 'The page could not be captured.');
      return jpegOf(new Uint8Array(shot.bytes), whole(p.maxWidth, SCREEN_WIDTH, SCREEN_MOST_WIDTH));
    },

    'browser.click': async (p) => {
      const scope = await pageScope(p.tabId);
      return window.spalestudio.browserPhonePage?.(scope, 'click', { selector: str(p.selector, 2000), text: str(p.text, 500), ...(typeof p.x === 'number' && typeof p.y === 'number' ? { x: p.x, y: p.y } : {}) });
    },

    'browser.type': async (p) => {
      const scope = await pageScope(p.tabId);
      return window.spalestudio.browserPhonePage?.(scope, 'type', { selector: str(p.selector, 2000), text: str(p.target, 500), value: str(p.text, 20_000), submit: p.submit === true });
    },

    'programs.list': async () => (await window.spalestudio.deskPrograms?.()) ?? { programs: [] },

    'programs.installed': async (p) => (await window.spalestudio.deskInstalled?.(str(p.query, 200))) ?? { programs: [], total: 0 },

    'programs.launch': async (p) => {
      const target = str(p.name, 400).trim() || str(p.path, 2000).trim();
      if (!target) throw new Error('Say which program to open: a name or path from programs.installed.');
      return window.spalestudio.deskLaunch?.(target);
    },

    'programs.close': async (p) => {
      if (typeof p.pid !== 'number' || !Number.isInteger(p.pid) || p.pid <= 0) throw new Error('Say which program: its pid from programs.list.');
      return window.spalestudio.deskClose?.(p.pid);
    },

    'media.players': async () => {
      const media = await window.spalestudio.deskMedia?.();
      if (!media) throw new Error('This SpaleStudio cannot see media players.');
      const spotify = ((await window.spalestudio.deskPrograms?.())?.programs ?? []).some((program) => program.name.toLowerCase() === 'spotify');
      return { ...media, spotifyRunning: spotify || media.players.some((player) => String(player.app ?? '').toLowerCase().includes('spotify')) };
    },

    'media.state': async (p) => {
      const media = await window.spalestudio.deskMedia?.();
      if (!media) throw new Error('This SpaleStudio cannot see media players.');
      const wanted = str(p.player, 300);
      const player = media.players.find((one) => (wanted ? one.id === wanted : one.current)) ?? (wanted ? null : media.players[0] ?? null);
      if (wanted && !player) throw new Error('That player is not open. media.players lists them.');
      return { player };
    },

    'media.control': async (p) => {
      const action = str(p.action, 40);
      if (!action) throw new Error('Say the action: play, pause, toggle, next, previous, volumeUp, volumeDown or mute.');
      return window.spalestudio.deskMediaControl?.(str(p.player, 300), action);
    },

    'screen.capture': (p) => captureScreen(p),

    'screen.watch': (p, conn) => {
      const existing = screenWatchers.get(conn);
      if (existing) { existing.renewed = Date.now(); return { ok: true }; }
      const fps = Math.min(SCREEN_MOST_FPS, typeof p.fps === 'number' && p.fps > 0 ? p.fps : 1);
      const watcher: ScreenWatcher = { renewed: Date.now(), busy: false, timer: setInterval(() => {
        if (Date.now() - watcher.renewed > SCREEN_WATCH_EXPIRES_MS) { stopScreenWatch(conn); return; }
        if (watcher.busy) return;
        watcher.busy = true;
        void captureScreen(p).then((frame) => push(conn, { kind: 'screen', ...frame }), () => undefined).finally(() => { watcher.busy = false; });
      }, Math.round(1000 / fps)) };
      screenWatchers.set(conn, watcher);
      return { ok: true };
    },

    'screen.unwatch': (_p, conn) => { stopScreenWatch(conn); return { ok: true }; },

    'screen.input': async (p) => {
      const action = str(p.action, 40);
      if (!SCREEN_INPUT_ACTIONS.includes(action)) throw new Error(`Say the action: ${SCREEN_INPUT_ACTIONS.join(', ')}.`);
      const fraction = (value: unknown): number | null => {
        if (value === undefined || value === null) return null;
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error('x and y are fractions of the screen, from 0 to 1.');
        return value;
      };
      const [x, y] = [fraction(p.x), fraction(p.y)];
      if ((x === null) !== (y === null)) throw new Error('Give both x and y, or neither to act where the pointer is.');
      if (action === 'move' && x === null) throw new Error('Say where to move: x and y, from 0 to 1.');
      const amount = typeof p.amount === 'number' && Number.isFinite(p.amount) ? Math.round(p.amount) : 0;
      if (action === 'scroll' && (amount === 0 || Math.abs(amount) > SCREEN_INPUT_MOST_NOTCHES)) throw new Error(`amount is the wheel notches to scroll, from -${SCREEN_INPUT_MOST_NOTCHES} to ${SCREEN_INPUT_MOST_NOTCHES} and not 0; negative scrolls down.`);
      const text = typeof p.text === 'string' ? p.text : '';
      if (action === 'type' && !text) throw new Error('Say the text to type.');
      if (action === 'type' && [...text].length > SCREEN_INPUT_MOST_TEXT) throw new Error(`text is at most ${SCREEN_INPUT_MOST_TEXT} characters at a time.`);
      const keys = str(p.keys, 100).trim();
      if (action === 'key' && !keys) throw new Error('Say the keys to press, such as ctrl+c, alt+tab or enter.');
      const done = await window.spalestudio.deskInput?.(action, typeof p.monitor === 'number' && Number.isFinite(p.monitor) ? Math.round(p.monitor) : -1, x, y, action === 'type' ? text : '', action === 'key' ? keys : '', amount);
      if (!done) throw new Error('This SpaleStudio cannot move the pointer or type.');
      return done;
    },

    'screen.live.ready': async () => {
      const sunshine = await window.spalestudio.sunshineReady?.();
      if (!sunshine) throw new Error('This SpaleStudio cannot set up Sunshine.');
      return sunshine;
    },

    'screen.live.pair': async (p) => {
      const known = (Array.isArray(p.known) ? p.known : []).filter((id): id is string | number => typeof id === 'string' || typeof id === 'number').slice(0, 200);
      const done = await window.spalestudio.sunshinePair?.(str(p.pin, 8), str(p.name, 80), known);
      if (!done) throw new Error('This SpaleStudio cannot set up Sunshine.');
      return done;
    },

    'memory.search': async (p) => {
      const query = str(p.query, 500).trim();
      if (!query) throw new Error('Say what to search for.');
      const limit = typeof p.limit === 'number' && Number.isInteger(p.limit) && p.limit > 0 ? Math.min(p.limit, 100) : 20;
      const result = await window.spalestudio.memorySearch(query, undefined, limit);
      if (!result.ok) throw new Error(result.error || 'The search did not run.');
      return {
        query, hits: (result.hits ?? []).map((hit) => ({ id: hit.id, title: hit.title, hub: hit.hub, file: hit.file, score: hit.score, snippet: hit.snippet, updatedAt: new Date(hit.updatedAtMs).toISOString() })),
        partial: (result.index ?? []).some((hub) => hub.partial),
      };
    },
  };
}
