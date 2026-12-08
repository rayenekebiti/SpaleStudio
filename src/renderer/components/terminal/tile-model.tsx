import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cpu, SquareTerminal } from 'lucide-react';
import { CHAT_EFFORT_LABEL } from '../../../shared/chat-types';
import type { ChatModelChoice } from '../../../shared/chat-types';
import { useCliCaps } from '../../stores/cli-caps-store';
import { sameModel, savedEffort, useCliDefaults } from '../../lib/cli-defaults';
import { ChipSelect, type ChipRow } from './chat-composer';
import { EffortChip, EffortGlyph, effortTitle } from './effort-dial';
import { modelLabel, type ModelInUse } from './tile-chat-items';

// The model and effort of the agent in a tile. What the chips show is never a guess of this app, in the order
// T3 Code's pickers follow (chosen, reported, default): what was picked here and is still on its way to the
// agent, then what the agent's last answer says it ran on, then what the CLI has saved as its own default, and
// last the level its model list marks as the default. With none of those the chip names no level at all.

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

/** `since` is the id of the agent's newest answer when the change went to it: a newer answer than that tells the truth again. */
interface Override { model?: string; effort?: string; picker?: boolean; since: string }
interface State { queue: string[]; override: Override | null }
const states = new Map<string, State>();
const EMPTY: State = { queue: [], override: null };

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

export function useTileModel({ cli, archive, cwd = '', local = true, inUse, idle, send, onError, showTerminal }: {
  cli: string;
  archive: string | null | undefined;
  /** The agent's folder, and whether it runs on this computer: its saved defaults are read here only then. */
  cwd?: string;
  local?: boolean;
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
  const defaults = useCliDefaults(supported && local ? cli : '', cwd, !!pickers);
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
  // After this CLI's own list was opened from here, what it saved is newer than its last answer.
  const savedFirst = !!override?.picker;
  const flagged = models.find(choice => choice.isDefault)?.id ?? (cli === 'claude' && models.some(choice => choice.id === 'default') ? 'default' : '');
  const model = override?.model ?? (savedFirst ? defaults?.model : undefined) ?? inUse?.model ?? defaults?.model ?? flagged;
  const chosenModel = useMemo(() => models.find(choice => choice.id === model) ?? models.find(choice => sameModel(choice.id, model)), [models, model]);
  const efforts = useMemo<ChatModelChoice['efforts']>(() => {
    if (chosenModel?.efforts.length) return chosenModel.efforts;
    const option = caps?.effort;
    const perModel = option?.perModel?.[model];
    const ids = perModel ?? [...(option?.choices ?? []), ...(option?.suggestions ?? [])];
    return [...new Set(ids.map(id => id.trim()).filter(Boolean))].map(id => ({ id, label: CHAT_EFFORT_LABEL[id]?.title ?? id }));
  }, [chosenModel, model, caps]);
  const saved = savedEffort(defaults, model) || (chosenModel && chosenModel.id !== model ? savedEffort(defaults, chosenModel.id) : '');
  const reported = inUse && (!model || sameModel(inUse.model, model) || inUse.model === model) ? inUse.effort : undefined;
  const effort = override?.effort ?? (savedFirst ? saved || undefined : undefined) ?? reported ?? saved;

  const pick = useCallback((kind: 'model' | 'effort', id: string) => {
    if (!commands || !SAFE.test(id)) return;
    // Only a level the agent is known to be on is skipped: one that is merely its saved default is still sent.
    const sure = kind === 'model' ? override?.model ?? inUse?.model : override?.effort ?? reported;
    if (sure === id) return;
    const text = kind === 'model' ? commands.model(id) : commands.effort(id);
    const resetsEffort = kind === 'model' && cli === 'codex';
    update(current => {
      const queue = current.queue.filter(queued => commandKind(queued) !== kind && !(resetsEffort && commandKind(queued) === 'effort'));
      const next: Override = { ...(current.override ?? { since: latestAnswered.current }), [kind]: id };
      delete next.picker;
      if (resetsEffort) {
        const fallback = models.find(choice => choice.id === id)?.efforts.find(level => level.isDefault)?.id;
        if (fallback) next.effort = fallback; else delete next.effort;
      }
      return { queue: [...queue, text], override: next };
    });
  }, [commands, override, inUse, reported, update, cli, models]);

  const openPicker = useCallback((kind: 'model' | 'effort') => {
    if (!pickers) return;
    const text = kind === 'model' ? pickers.model : pickers.effort;
    update(current => (current.queue.includes(text) ? current : { queue: [...current.queue, text], override: { picker: true, since: latestAnswered.current } }));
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
