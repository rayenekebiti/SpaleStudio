import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CHAT_EFFORT_LABEL } from '../../../shared/chat-types';
import type { ChatModelChoice } from '../../../shared/chat-types';
import type { AgentCliCapabilities, AgentLaunch, CliDefaults, TerminalSession } from '../../../shared/types';
import { useCliCaps } from '../../stores/cli-caps-store';
import { askCliDefaults, cliDefaultsChanged, sameModel, savedEffort, sshAddress, useCliDefaults, type CliPlace } from '../../lib/cli-defaults';
import { onTerminalInput } from '../../lib/swarm/terminal-feed';
import { followsSettingKeys, modelKeysAt, settingKeys } from '../../lib/setting-keys';
import { useAgentScreen, type AgentScreen } from '../../lib/agent-screen';
import { modelLabel, modelNamed, type ModelInUse } from './tile-chat-items';
import type { TileModel } from './tile-model-chips';

export { TileModelChips, tileSlashRows, type TileModel } from './tile-model-chips';

// The model and effort of the agent in a tile. What the chips show is never a guess of this app, in the order
// T3 Code's pickers follow (chosen, reported, default): what was picked here and is still on its way to the
// agent, then what the agent's last answer says it ran on (an answer its process now running gave: one written
// before that process started was another run's), then what the agent itself shows on its screen
// (`lib/agent-screen.ts`), then what its command line named, then what the CLI has saved as its own default, and
// last the level its model list marks as the default. With none of those the chip names no level at all. For an
// agent that is not where its terminal's ssh went (`apart`) nothing saved is known: it shows only what was picked
// here, what its own screen says and what its command line named.
//
// A change made in the agent's own terminal is told the same way, without waiting for its next answer: by the
// CLI's reply to the command where its conversation keeps one (Claude Code), and elsewhere by what the CLI
// saved just after keys went to that terminal.
//
// The same rules answer a client of the remote protocol (`agent.chips` in lib/remote-agent.ts): `tileModelChoice`
// is what both show, and a pick waits in one place for both (`changeTileModel`), sent once by whichever is there
// when the agent is free (`sendTileModel`).

interface Commands { model: (id: string) => string; effort: (level: string) => string }

/** CLIs that take the change as a typed command. */
const COMMANDS: Record<string, Commands> = {
  claude: { model: id => `/model ${id}`, effort: level => `/effort ${level}` },
  codex: { model: id => `/model ${id}`, effort: level => `/model --reasoning=${level}` },
};
/** CLIs that change these only in a list of their own: the chip opens that list in the agent's terminal. */
const PICKERS: Record<string, { model: string; effort: string }> = {
  opencode: { model: '/models', effort: '/variants' },
};
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;
const commandKind = (text: string): 'model' | 'effort' => (text.startsWith('/effort ') || text.startsWith('/variants') || text.includes('--reasoning=') ? 'effort' : 'model');
const own = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);

/**
 * `since` is the id of the agent's newest answer when the change went to it: a newer answer than that tells the
 * truth again. `saved` is a change the CLI saved itself, in a list of its own or by a command typed in its
 * terminal: until that newer answer, what it has saved is newer than what it last answered with.
 */
interface Override { model?: string; effort?: string; saved?: boolean; since: string }
export interface TileModelState { queue: string[]; override: Override | null }
type State = TileModelState;
const EMPTY: State = { queue: [], override: null };

// What was picked and is still on its way, by agent (its CLI and its conversation's archive): one place for every
// face that shows the chips, so a pick made in one is seen in the others and sent once.
const states = new Map<string, State>();
const stateListeners = new Set<() => void>();
/** The agents a change is being typed to right now. */
const sendingKeys = new Set<string>();
let privateKeys = 0;

export const tileModelKey = (cli: string, archive: string | null | undefined): string => (archive ? `${cli}\u0000${archive}` : '');
export const tileModelState = (key: string): State => (key && states.get(key)) || EMPTY;
const subscribeStates = (listener: () => void): (() => void) => { stateListeners.add(listener); return () => { stateListeners.delete(listener); }; };

/** Changes what waits for an agent; a change to null or to the same state changes nothing. */
export function changeTileModel(key: string, change: (current: State) => State | null): void {
  if (!key) return;
  const current = tileModelState(key);
  const next = change(current);
  if (!next || next === current) return;
  if (next.queue.length || next.override) states.set(key, next); else states.delete(key);
  for (const listener of [...stateListeners]) listener();
}

/** A change made here stands until the agent answers again; from then on its own answer is what is shown. */
export function settleTileModel(key: string, answered: string): void {
  const state = tileModelState(key);
  const override = state.override;
  if (!override || state.queue.length || sendingKeys.has(key) || answered === override.since) return;
  changeTileModel(key, current => (current.queue.length || !current.override ? current : { ...current, override: null }));
}

/**
 * Types the first change waiting for an agent into it, when nothing is being typed to it already: the caller says
 * the agent is free. `answered` is the id of its newest answer once the change went to it.
 */
export function sendTileModel(key: string, cli: string, send: (text: string) => Promise<void>, answered: () => string,
  done: { sent?: () => void; shown?: () => void; failed?: (message: string) => void } = {}): boolean {
  const text = tileModelState(key).queue[0];
  if (!text || sendingKeys.has(key)) return false;
  sendingKeys.add(key);
  const pickers = own(PICKERS, cli) ? PICKERS[cli] : undefined;
  void send(text).then(
    () => {
      sendingKeys.delete(key);
      changeTileModel(key, current => {
        const queue = current.queue[0] === text ? current.queue.slice(1) : current.queue;
        return { queue, override: current.override ? { ...current.override, since: answered() } : null };
      });
      if (pickers && (text === pickers.model || text === pickers.effort)) done.shown?.();
      done.sent?.();
    },
    (error: unknown) => {
      sendingKeys.delete(key);
      changeTileModel(key, () => ({ queue: [], override: null }));
      done.failed?.(`The model was not changed: ${error instanceof Error ? error.message : String(error)}`);
    },
  );
  return true;
}

/** When the saved defaults are read again after keys: once the CLI has had time to save, and once more for a slow one. */
const READ_AFTER_KEYS_MS = [1_200, 4_500];
/** Another computer is a visit over ssh: one, when the keys have stopped. */
const READ_AFTER_KEYS_THERE_MS = [3_000];

export function tileModelSupported(cli: string): boolean {
  return own(COMMANDS, cli) || own(PICKERS, cli);
}

/** Where an agent's chips are read from: what tells where its saved defaults are, and whether they can be read at all. */
export interface TileModelWhere {
  cli: string;
  /** The terminal the agent runs in: keys that go to it can change its model or effort. */
  sessionId?: string;
  /** The agent's folder, and whether it runs on this computer. */
  cwd?: string;
  local?: boolean;
  /** The account scope the agent was started in: on an account of its own it has saved defaults of its own. */
  scope?: string;
  /** The saved computer the agent runs on, when not this one: its saved defaults are read there. */
  computer?: string;
  /** The computer its terminal's own ssh is on when that one is not saved (`sshAddress`): read through that ssh's way in. */
  address?: string;
  /**
   * The agent is not where its terminal's ssh went: a prompt after the first one showed another host or user
   * (`TerminalRemoteEntry.elsewhere`), or its command line ran it as another user or with its settings moved
   * (`AgentLaunch.elsewhere`). What any computer has saved is no word on it, nor is its model list's default.
   */
  apart?: boolean;
  /**
   * What the agent's command line named for its run (`lib/agent-launch.ts`). Its Codex profile is where the
   * saved defaults are read from; a model or effort given there is what the agent is on until it answers.
   */
  launch?: AgentLaunch;
}

/** The place an agent's saved defaults are read from, and whether they are read at all. */
export function tileModelPlace({ cli, sessionId = '', local = true, scope, computer, address, apart = false, launch }: TileModelWhere): { place: CliPlace; readable: boolean } {
  const there = local ? '' : computer ?? '';
  const away = local || there || !sessionId ? '' : address ?? '';
  const readable = tileModelSupported(cli) && !apart && (local || !!there || !!away);
  const profile = cli === 'codex' ? launch?.profile ?? '' : '';
  // The terminal whose own ssh is on that computer: the way in for one that is not saved, and for a saved one
  // whose password is typed by hand each time.
  const through = !local && sessionId && address ? sessionId : '';
  return { place: { scope, computer: there, address: away, terminal: through, profile }, readable };
}

/**
 * The agent of a tile as its chips see it: which CLI, where it runs and what it was started with. `remote` is its
 * terminal's own ssh when one is known (`terminal-remote-store`), `remoteCli` the CLI started over that ssh
 * (`ssh-launch`), `launch` what its command line named there or here, `swarmAgent` the Swarm agent it is.
 */
export function tileModelAgent(session: Pick<TerminalSession, 'id' | 'cliId' | 'cwd' | 'ssh'>, seen: {
  archive: string | null | undefined; remoteCli?: string; remote?: { remote?: { host?: string | null; user?: string | null; port?: number | null }; elsewhere?: boolean };
  launch?: AgentLaunch; swarmAgent?: string;
}): TileModelWhere & { archive: string | null | undefined } {
  const away = !!seen.remote || !!seen.remoteCli;
  return {
    cli: tileProvider(session, seen.remoteCli), archive: seen.archive, sessionId: session.id, cwd: session.cwd ?? '', local: !away,
    scope: seen.swarmAgent ? `swarm:${seen.swarmAgent}` : seen.archive ?? undefined, computer: session.ssh?.computer, address: sshAddress(seen.remote?.remote),
    // Not where the terminal's ssh went: a later prompt there showed another host or user, or it was started as another user.
    apart: away && (!!seen.remote?.elsewhere || !!seen.launch?.elsewhere), launch: seen.launch,
  };
}

/** The CLI a tile's chat talks to: the one started over its ssh, else its own, else Claude Code. */
export const tileProvider = (session: Pick<TerminalSession, 'cliId'>, remoteCli?: string): string =>
  remoteCli ?? (session.cliId && session.cliId !== 'unknown' ? session.cliId : 'claude');

/** The Swarm agent that runs in a terminal: its account scope is its own. */
export function swarmAgentIn(swarms: Record<string, { agents?: Array<{ id: string; sessionId?: string | null }> }>, sessionId: string): string {
  for (const swarm of Object.values(swarms)) {
    const agent = swarm.agents?.find(candidate => candidate.sessionId === sessionId);
    if (agent) return agent.id;
  }
  return '';
}

/** What the chips of an agent stand on, each read where the agent's chat face reads it. */
export interface TileModelFacts {
  cli: string;
  apart: boolean;
  caps: AgentCliCapabilities | undefined;
  /** What the CLI has saved, when it can be read for this agent. */
  defaults: CliDefaults | null;
  inUse: ModelInUse | null;
  /** What the agent shows on its own screen, and when keys that open its model list last went to its terminal. */
  screen: AgentScreen | undefined;
  modelKeys: number;
  launch: AgentLaunch | undefined;
  override: Override | null;
}

/** What the chips show, and what the agent is known to be on: a pick of that is not sent again. */
export interface TileModelChoice {
  supported: boolean;
  picker: boolean;
  model: string;
  effort: string;
  models: ChatModelChoice[];
  efforts: ChatModelChoice['efforts'];
  sure: { model?: string; effort?: string };
}

export function tileModelChoice({ cli, apart, caps: given, defaults, inUse, screen, modelKeys, launch, override }: TileModelFacts): TileModelChoice {
  const supported = tileModelSupported(cli);
  const caps = supported ? given : undefined;
  const models: ChatModelChoice[] = (() => {
    const listed = caps?.chat?.models ?? [];
    if (listed.length) return listed;
    const option = caps?.model;
    const ids = [...new Set([...(option?.choices ?? []), ...(option?.suggestions ?? [])].map(id => id.trim()).filter(Boolean))];
    return ids.map(id => ({ id, label: modelLabel(id), efforts: [] }));
  })();
  // After the CLI saved a change of its own, what it saved is newer than its last answer.
  const savedFirst = !!override?.saved;
  const flagged = apart ? '' : models.find(choice => choice.isDefault)?.id ?? (cli === 'claude' && models.some(choice => choice.id === 'default') ? 'default' : '');
  const typedModel = inUse?.setModel ? modelNamed(models, inUse.setModel) : undefined;
  // What the command line named stands between the agent's last answer and what its CLI has saved: it is what
  // a run starts on, and the agent's own word is newer.
  // What the agent shows on its own screen is its own word for this run, after it has applied its profile, its
  // settings and its command line: it needs no visit to the computer the agent is on. An answer is newer still.
  // Claude Code names its model once, when it starts: after keys that open its model list went to its terminal
  // that word may be out of date, and is no longer taken.
  const told = screen && screen.cli === cli ? screen : undefined;
  const toldModel = told?.model && !(cli === 'claude' && modelKeys > (told.modelAt ?? told.at)) ? told.model : undefined;
  const screenModel = toldModel ? modelNamed(models, toldModel) : undefined;
  const model = override?.model ?? (savedFirst ? defaults?.picked ?? defaults?.model : undefined) ?? typedModel ?? (inUse?.model || undefined)
    ?? screenModel ?? launch?.model ?? defaults?.model ?? flagged;
  const chosenModel = models.find(choice => choice.id === model) ?? models.find(choice => sameModel(choice.id, model));
  const efforts: ChatModelChoice['efforts'] = (() => {
    // The level a list marks as the default is what the effort chip falls back to: no word on an agent `apart`.
    if (chosenModel?.efforts.length) return apart ? chosenModel.efforts.map(({ isDefault: _, ...level }) => level) : chosenModel.efforts;
    const option = caps?.effort;
    const perModel = option?.perModel?.[model];
    const ids = perModel ?? [...(option?.choices ?? []), ...(option?.suggestions ?? [])];
    return [...new Set(ids.map(id => id.trim()).filter(Boolean))].map(id => ({ id, label: CHAT_EFFORT_LABEL[id]?.title ?? id }));
  })();
  const saved = savedEffort(defaults, model) || (chosenModel && chosenModel.id !== model ? savedEffort(defaults, chosenModel.id) : '');
  // The level a typed command set is the agent's own word for it; an answer's effort counts for the model it ran on.
  const reported = inUse?.setEffort ?? (inUse?.model && (!model || sameModel(inUse.model, model) || inUse.model === model) ? inUse.effort : undefined);
  // The level on the screen counts for the model the screen names with it.
  const shown = told?.effort && (!screenModel || !model || model === screenModel || sameModel(screenModel, model)) ? told.effort : undefined;
  const effort = override?.effort ?? (savedFirst ? saved || undefined : undefined) ?? reported ?? shown ?? (launch?.effort || saved);
  // Only a level the agent is known to be on is skipped: one that is merely its saved default is still sent.
  const sure = { model: override?.model ?? typedModel ?? (inUse?.model || undefined) ?? screenModel, effort: override?.effort ?? reported ?? shown };
  return { supported, picker: own(PICKERS, cli), model, effort, models, efforts, sure };
}

/** What waits for an agent after a pick in its model or effort chip; null when there is nothing to send. */
export function pickTileModel(current: State, cli: string, choice: TileModelChoice, kind: 'model' | 'effort', id: string, answered: string): State | null {
  const commands = own(COMMANDS, cli) ? COMMANDS[cli] : undefined;
  if (!commands || !SAFE.test(id)) return null;
  if ((kind === 'model' ? choice.sure.model : choice.sure.effort) === id) return null;
  const text = kind === 'model' ? commands.model(id) : commands.effort(id);
  const resetsEffort = kind === 'model' && cli === 'codex';
  const queue = current.queue.filter(queued => commandKind(queued) !== kind && !(resetsEffort && commandKind(queued) === 'effort'));
  const next: Override = { ...(current.override ?? { since: answered }), [kind]: id };
  delete next.saved;
  if (resetsEffort) {
    const fallback = choice.models.find(model => model.id === id)?.efforts.find(level => level.isDefault)?.id;
    if (fallback) next.effort = fallback; else delete next.effort;
  }
  return { queue: [...queue, text], override: next };
}

/** What waits for an agent whose CLI changes these in a list of its own: the command that opens that list. */
export function openTileModelPicker(current: State, cli: string, kind: 'model' | 'effort', answered: string): State | null {
  const pickers = own(PICKERS, cli) ? PICKERS[cli] : undefined;
  if (!pickers) return null;
  const text = kind === 'model' ? pickers.model : pickers.effort;
  return current.queue.includes(text) ? current : { queue: [...current.queue, text], override: { saved: true, since: answered } };
}

export function useTileModel({ cli, archive, sessionId = '', cwd = '', local = true, scope, computer, address, apart = false, launch, inUse, idle, send, onError, showTerminal }: TileModelWhere & {
  archive: string | null | undefined;
  inUse: ModelInUse | null;
  idle: boolean;
  send: (text: string) => Promise<void>;
  onError: (message: string) => void;
  showTerminal?: () => void;
}): TileModel {
  const supported = tileModelSupported(cli);
  const pickers = own(PICKERS, cli);
  const caps = useCliCaps(supported ? cli : '');
  const where = tileModelPlace({ cli, sessionId, cwd, local, scope, computer, address, apart, launch });
  const readable = where.readable;
  const { scope: placeScope, computer: there, address: away, terminal: through, profile } = where.place;
  const place = useMemo(() => ({ scope: placeScope, computer: there, address: away, terminal: through, profile }), [placeScope, there, away, through, profile]);
  const defaults = useCliDefaults(readable ? cli : '', cwd, pickers, place);
  const savedChanged = readable ? cliDefaultsChanged(cli, cwd, place) : 0;
  // A tile with no conversation archive yet keeps what was picked in it to itself, as long as it is open.
  const mine = useRef('');
  if (!mine.current) mine.current = `\u0001tile:${++privateKeys}`;
  const key = tileModelKey(cli, archive) || mine.current;
  useEffect(() => {
    const kept = mine.current;
    if (key !== kept) states.delete(kept);
    return () => { states.delete(kept); };
  }, [key]);
  const read = useCallback(() => tileModelState(key), [key]);
  const state = useSyncExternalStore(subscribeStates, read, read);
  const update = useCallback((change: (current: State) => State | null) => changeTileModel(key, change), [key]);

  const answered = inUse?.at ?? '';
  const latestAnswered = useRef(answered);
  latestAnswered.current = answered;
  // A change made here stands until the agent answers again; from then on its own answer is what is shown.
  useEffect(() => { settleTileModel(key, answered); }, [answered, state, key]);

  // Keys that go to the agent's terminal may be a model or effort command, or a pick in the CLI's own list:
  // what it has saved is read again once it has had time to save.
  const [modelKeys, setModelKeys] = useState(() => modelKeysAt(sessionId));
  useEffect(() => { setModelKeys(modelKeysAt(sessionId)); }, [sessionId]);
  useEffect(() => {
    if (!sessionId || !supported) return undefined;
    let timers: number[] = [];
    const elsewhere = !!place.computer || !!place.address;
    const off = onTerminalInput((id, data) => {
      if (id !== sessionId || !data || !settingKeys(sessionId, data, Date.now(), cli)) return;
      setModelKeys(modelKeysAt(sessionId));
      if (!readable) return;
      for (const timer of timers) window.clearTimeout(timer);
      timers = (elsewhere ? READ_AFTER_KEYS_THERE_MS : READ_AFTER_KEYS_MS).map(wait => window.setTimeout(() => askCliDefaults(cli, cwd, place, true), wait));
    });
    return () => { off(); for (const timer of timers) window.clearTimeout(timer); };
  }, [sessionId, supported, readable, cli, cwd, place]);
  // Claude Code on this computer writes its reply to such a command into the conversation, which says it for
  // that agent alone. Elsewhere a change of what the CLI has saved, right after keys went to this terminal, is
  // the change made in it: newer than its last answer.
  const savedTellsTyped = cli !== 'claude' || !local;
  const seenChange = useRef(savedChanged);
  useEffect(() => {
    if (savedChanged === seenChange.current) return;
    seenChange.current = savedChanged;
    if (!savedTellsTyped || !sessionId || !followsSettingKeys(sessionId, savedChanged)) return;
    update(current => ({ queue: current.queue, override: { ...(current.override ?? {}), saved: true, since: current.override?.since ?? latestAnswered.current } }));
  }, [savedChanged, sessionId, savedTellsTyped, update]);

  const latestSend = useRef(send);
  latestSend.current = send;
  const latestError = useRef(onError);
  latestError.current = onError;
  const latestShow = useRef(showTerminal);
  latestShow.current = showTerminal;
  useEffect(() => {
    if (!state.queue[0] || !idle) return;
    sendTileModel(key, cli, text => latestSend.current(text), () => latestAnswered.current,
      { shown: () => latestShow.current?.(), failed: message => latestError.current(message) });
  }, [state.queue, idle, key, cli]);

  const screen = useAgentScreen(sessionId);
  const choice = useMemo(() => tileModelChoice({ cli, apart, caps, defaults, inUse, screen, modelKeys, launch, override: state.override }),
    [cli, apart, caps, defaults, inUse, screen, modelKeys, launch, state.override]);

  const pick = useCallback((kind: 'model' | 'effort', id: string) => {
    update(current => pickTileModel(current, cli, choice, kind, id, latestAnswered.current));
  }, [update, cli, choice]);
  const openPicker = useCallback((kind: 'model' | 'effort') => {
    update(current => openTileModelPicker(current, cli, kind, latestAnswered.current));
  }, [update, cli]);

  return { supported, queued: state.queue.length > 0, model: choice.model, effort: choice.effort, models: choice.models, efforts: choice.efforts, pick, picker: pickers, openPicker };
}
