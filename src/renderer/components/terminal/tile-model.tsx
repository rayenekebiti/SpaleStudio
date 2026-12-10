import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cpu, SquareTerminal } from 'lucide-react';
import { CHAT_EFFORT_LABEL } from '../../../shared/chat-types';
import type { ChatModelChoice } from '../../../shared/chat-types';
import type { AgentLaunch } from '../../../shared/types';
import { useCliCaps } from '../../stores/cli-caps-store';
import { askCliDefaults, cliDefaultsChanged, sameModel, savedEffort, useCliDefaults } from '../../lib/cli-defaults';
import { onTerminalInput } from '../../lib/swarm/terminal-feed';
import { followsSettingKeys, modelKeysAt, settingKeys } from '../../lib/setting-keys';
import { useAgentScreen } from '../../lib/agent-screen';
import { ChipSelect, type ChipRow } from './chat-composer';
import { EffortChip, EffortGlyph, effortTitle } from './effort-dial';
import { modelLabel, modelNamed, type ModelInUse } from './tile-chat-items';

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
interface State { queue: string[]; override: Override | null }
const states = new Map<string, State>();
const EMPTY: State = { queue: [], override: null };

/** When the saved defaults are read again after keys: once the CLI has had time to save, and once more for a slow one. */
const READ_AFTER_KEYS_MS = [1_200, 4_500];
/** Another computer is a visit over ssh: one, when the keys have stopped. */
const READ_AFTER_KEYS_THERE_MS = [3_000];

export function tileModelSupported(cli: string): boolean {
  return own(COMMANDS, cli) || own(PICKERS, cli);
}

export interface TileModel {
  supported: boolean;
  queued: boolean;
  model: string;
  effort: string;
  models: ChatModelChoice[];
  efforts: ChatModelChoice['efforts'];
  pick: (kind: 'model' | 'effort', id: string) => void;
  /** This CLI changes its model and effort in a list of its own, which `openPicker` brings up in its terminal. */
  picker: boolean;
  openPicker: (kind: 'model' | 'effort') => void;
}

export function useTileModel({ cli, archive, sessionId = '', cwd = '', local = true, scope, computer, address, apart = false, launch, inUse, idle, send, onError, showTerminal }: {
  cli: string;
  archive: string | null | undefined;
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
  inUse: ModelInUse | null;
  idle: boolean;
  send: (text: string) => Promise<void>;
  onError: (message: string) => void;
  showTerminal?: () => void;
}): TileModel {
  const commands = own(COMMANDS, cli) ? COMMANDS[cli] : undefined;
  const pickers = own(PICKERS, cli) ? PICKERS[cli] : undefined;
  const supported = !!commands || !!pickers;
  const caps = useCliCaps(supported ? cli : '');
  const there = local ? '' : computer ?? '';
  const away = local || there || !sessionId ? '' : address ?? '';
  const readable = supported && !apart && (local || !!there || !!away);
  const profile = cli === 'codex' ? launch?.profile ?? '' : '';
  // The terminal whose own ssh is on that computer: the way in for one that is not saved, and for a saved one
  // whose password is typed by hand each time.
  const through = !local && sessionId && address ? sessionId : '';
  const place = useMemo(() => ({ scope, computer: there, address: away, terminal: through, profile }), [scope, there, away, through, profile]);
  const defaults = useCliDefaults(readable ? cli : '', cwd, !!pickers, place);
  const savedChanged = readable ? cliDefaultsChanged(cli, cwd, place) : 0;
  const key = archive ? `${cli}\u0000${archive}` : '';
  const [state, setState] = useState<State>(() => (key && states.get(key)) || EMPTY);
  useEffect(() => { setState((key && states.get(key)) || EMPTY); }, [key]);
  const update = useCallback((change: (current: State) => State) => {
    setState(current => {
      const next = change(current);
      if (key) { if (next.queue.length || next.override) states.set(key, next); else states.delete(key); }
      return next;
    });
  }, [key]);

  const answered = inUse?.at ?? '';
  const latestAnswered = useRef(answered);
  latestAnswered.current = answered;
  const sending = useRef(false);
  // A change made here stands until the agent answers again; from then on its own answer is what is shown.
  useEffect(() => {
    const override = state.override;
    if (!override || state.queue.length || sending.current || answered === override.since) return;
    update(current => (current.queue.length || !current.override ? current : { ...current, override: null }));
  }, [answered, state, update]);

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
    const text = state.queue[0];
    if (!text || !idle || sending.current) return;
    sending.current = true;
    void latestSend.current(text).then(
      () => {
        sending.current = false;
        update(current => {
          const queue = current.queue[0] === text ? current.queue.slice(1) : current.queue;
          return { queue, override: current.override ? { ...current.override, since: latestAnswered.current } : null };
        });
        if (pickers && (text === pickers.model || text === pickers.effort)) latestShow.current?.();
      },
      (error: unknown) => {
        sending.current = false;
        update(() => ({ queue: [], override: null }));
        latestError.current(`The model was not changed: ${error instanceof Error ? error.message : String(error)}`);
      },
    );
  }, [state.queue, idle, update, pickers]);

  const models = useMemo<ChatModelChoice[]>(() => {
    const listed = caps?.chat?.models ?? [];
    if (listed.length) return listed;
    const option = caps?.model;
    const ids = [...new Set([...(option?.choices ?? []), ...(option?.suggestions ?? [])].map(id => id.trim()).filter(Boolean))];
    return ids.map(id => ({ id, label: modelLabel(id), efforts: [] }));
  }, [caps]);

  const override = state.override;
  // After the CLI saved a change of its own, what it saved is newer than its last answer.
  const savedFirst = !!override?.saved;
  const flagged = apart ? '' : models.find(choice => choice.isDefault)?.id ?? (cli === 'claude' && models.some(choice => choice.id === 'default') ? 'default' : '');
  const typedModel = useMemo(() => (inUse?.setModel ? modelNamed(models, inUse.setModel) : undefined), [inUse?.setModel, models]);
  // What the command line named stands between the agent's last answer and what its CLI has saved: it is what
  // a run starts on, and the agent's own word is newer.
  // What the agent shows on its own screen is its own word for this run, after it has applied its profile, its
  // settings and its command line: it needs no visit to the computer the agent is on. An answer is newer still.
  // Claude Code names its model once, when it starts: after keys that open its model list went to its terminal
  // that word may be out of date, and is no longer taken.
  const screen = useAgentScreen(sessionId);
  const told = screen && screen.cli === cli ? screen : undefined;
  const toldModel = told?.model && !(cli === 'claude' && modelKeys > (told.modelAt ?? told.at)) ? told.model : undefined;
  const screenModel = useMemo(() => (toldModel ? modelNamed(models, toldModel) : undefined), [toldModel, models]);
  const model = override?.model ?? (savedFirst ? defaults?.picked ?? defaults?.model : undefined) ?? typedModel ?? (inUse?.model || undefined)
    ?? screenModel ?? launch?.model ?? defaults?.model ?? flagged;
  const chosenModel = useMemo(() => models.find(choice => choice.id === model) ?? models.find(choice => sameModel(choice.id, model)), [models, model]);
  const efforts = useMemo<ChatModelChoice['efforts']>(() => {
    // The level a list marks as the default is what the effort chip falls back to: no word on an agent `apart`.
    if (chosenModel?.efforts.length) return apart ? chosenModel.efforts.map(({ isDefault: _, ...level }) => level) : chosenModel.efforts;
    const option = caps?.effort;
    const perModel = option?.perModel?.[model];
    const ids = perModel ?? [...(option?.choices ?? []), ...(option?.suggestions ?? [])];
    return [...new Set(ids.map(id => id.trim()).filter(Boolean))].map(id => ({ id, label: CHAT_EFFORT_LABEL[id]?.title ?? id }));
  }, [chosenModel, model, caps, apart]);
  const saved = savedEffort(defaults, model) || (chosenModel && chosenModel.id !== model ? savedEffort(defaults, chosenModel.id) : '');
  // The level a typed command set is the agent's own word for it; an answer's effort counts for the model it ran on.
  const reported = inUse?.setEffort ?? (inUse?.model && (!model || sameModel(inUse.model, model) || inUse.model === model) ? inUse.effort : undefined);
  // The level on the screen counts for the model the screen names with it.
  const shown = told?.effort && (!screenModel || !model || model === screenModel || sameModel(screenModel, model)) ? told.effort : undefined;
  const effort = override?.effort ?? (savedFirst ? saved || undefined : undefined) ?? reported ?? shown ?? (launch?.effort || saved);

  const pick = useCallback((kind: 'model' | 'effort', id: string) => {
    if (!commands || !SAFE.test(id)) return;
    // Only a level the agent is known to be on is skipped: one that is merely its saved default is still sent.
    const sure = kind === 'model' ? override?.model ?? typedModel ?? (inUse?.model || undefined) ?? screenModel : override?.effort ?? reported ?? shown;
    if (sure === id) return;
    const text = kind === 'model' ? commands.model(id) : commands.effort(id);
    const resetsEffort = kind === 'model' && cli === 'codex';
    update(current => {
      const queue = current.queue.filter(queued => commandKind(queued) !== kind && !(resetsEffort && commandKind(queued) === 'effort'));
      const next: Override = { ...(current.override ?? { since: latestAnswered.current }), [kind]: id };
      delete next.saved;
      if (resetsEffort) {
        const fallback = models.find(choice => choice.id === id)?.efforts.find(level => level.isDefault)?.id;
        if (fallback) next.effort = fallback; else delete next.effort;
      }
      return { queue: [...queue, text], override: next };
    });
  }, [commands, override, inUse, typedModel, screenModel, reported, shown, update, cli, models]);

  const openPicker = useCallback((kind: 'model' | 'effort') => {
    if (!pickers) return;
    const text = kind === 'model' ? pickers.model : pickers.effort;
    update(current => (current.queue.includes(text) ? current : { queue: [...current.queue, text], override: { saved: true, since: latestAnswered.current } }));
  }, [pickers, update]);

  return { supported, queued: state.queue.length > 0, model, effort, models, efforts, pick, picker: !!pickers, openPicker };
}

export const TileModelChips: React.FC<{ tile: TileModel; providerName: string; disabled: boolean }> = ({ tile, providerName, disabled }) => {
  if (!tile.supported) return null;
  const chosen = tile.models.find(choice => choice.id === tile.model) ?? tile.models.find(choice => sameModel(choice.id, tile.model));
  const modelText = tile.model ? (chosen && chosen.id === tile.model ? chosen.label : modelLabel(tile.model)) : 'Model';
  const efforts = tile.efforts.map(level => ({ id: level.id, title: CHAT_EFFORT_LABEL[level.id]?.title ?? level.label, detail: level.detail ?? CHAT_EFFORT_LABEL[level.id]?.detail, isDefault: level.isDefault }));
  if (tile.picker) {
    const steps = efforts.map(level => level.id);
    const effortText = tile.effort ? effortTitle(efforts.find(level => level.id === tile.effort), tile.effort) : 'Effort';
    return <>
      <button type="button" className="asg-chip" aria-label="Model" disabled={disabled}
        title={`Model: ${modelText}. Opens ${providerName}'s own list in its terminal.`} onClick={() => tile.openPicker('model')}>
        <span className="asg-chip-icon" aria-hidden="true"><Cpu size={12} /></span>
        <span className="asg-chip-label">{modelText}</span>
        <SquareTerminal size={10} className="asg-chip-chevron" aria-hidden="true" />
      </button>
      {(efforts.length > 0 || !!tile.effort) && <button type="button" className="asg-chip asg-chip--effort" aria-label="Reasoning effort" disabled={disabled}
        title={`Reasoning effort: ${effortText}. Opens ${providerName}'s own list in its terminal.`} onClick={() => tile.openPicker('effort')}>
        <span className="asg-chip-icon asg-chip-icon--effort"><EffortGlyph level={tile.effort} steps={steps.length ? steps : [tile.effort]} known={!!tile.effort} /></span>
        <span className="asg-chip-label">{effortText}</span>
        <SquareTerminal size={10} className="asg-chip-chevron" aria-hidden="true" />
      </button>}
    </>;
  }
  const modelRows: ChipRow[] = tile.models.map(choice => ({ id: choice.id, title: choice.label, detail: choice.detail, badge: choice.isDefault ? 'Default' : undefined }));
  if (tile.model && !chosen) modelRows.unshift({ id: tile.model, title: modelLabel(tile.model), detail: tile.model !== modelLabel(tile.model) ? tile.model : undefined });
  return <>
    <ChipSelect label="Model" value={chosen?.id ?? tile.model} rows={modelRows} disabled={disabled || !modelRows.length} icon={<Cpu size={12} />}
      triggerLabel={modelText}
      panelTitle={`${providerName} models`} panelDetail={tile.queued ? 'Switches when the current turn ends.' : 'Switch mid-conversation; nothing is lost.'}
      help={!modelRows.length ? `${providerName} offers no model list here` : tile.queued ? 'Model (changes when the current turn ends)' : 'Model'}
      onSelect={id => tile.pick('model', id)} />
    {efforts.length > 0 && <EffortChip value={tile.effort} levels={efforts} disabled={disabled}
      help={tile.queued ? 'Reasoning effort (changes when the current turn ends)' : undefined}
      onSelect={id => tile.pick('effort', id)} />}
  </>;
};
