import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Brain, Cpu } from 'lucide-react';
import { CHAT_EFFORT_LABEL } from '../../../shared/chat-types';
import type { ChatModelChoice } from '../../../shared/chat-types';
import { useCliCaps } from '../../stores/cli-caps-store';
import { ChipSelect, type ChipRow } from './chat-composer';
import { modelLabel, type ModelInUse } from './tile-chat-items';

interface Commands { model: (id: string) => string; effort: (level: string) => string }

const COMMANDS: Record<string, Commands> = {
  claude: { model: id => `/model ${id}`, effort: level => `/effort ${level}` },
  codex: { model: id => `/model ${id}`, effort: level => `/model --reasoning=${level}` },
};
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;
const commandKind = (text: string): 'model' | 'effort' => (text.startsWith('/effort ') || text.includes('--reasoning=') ? 'effort' : 'model');

interface Override { model?: string; effort?: string; since: ModelInUse | null }
interface State { queue: string[]; override: Override | null }
const states = new Map<string, State>();
const EMPTY: State = { queue: [], override: null };

export function tileModelSupported(cli: string): boolean {
  return Object.prototype.hasOwnProperty.call(COMMANDS, cli);
}

export interface TileModel {
  supported: boolean;
  queued: boolean;
  model: string;
  effort: string;
  models: ChatModelChoice[];
  efforts: ChatModelChoice['efforts'];
  pick: (kind: 'model' | 'effort', id: string) => void;
}

export function useTileModel({ cli, archive, inUse, idle, send, onError }: {
  cli: string;
  archive: string | null | undefined;
  inUse: ModelInUse | null;
  idle: boolean;
  send: (text: string) => Promise<void>;
  onError: (message: string) => void;
}): TileModel {
  const commands = tileModelSupported(cli) ? COMMANDS[cli] : undefined;
  const caps = useCliCaps(commands ? cli : '');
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

  useEffect(() => {
    const override = state.override;
    if (!override || state.queue.length || !inUse) return;
    const before = override.since;
    const modelMoved = override.model !== undefined && inUse.model !== before?.model;
    const effortMoved = override.effort !== undefined && !!inUse.effort && inUse.effort !== before?.effort;
    if (!modelMoved && !effortMoved) return;
    update(current => {
      if (!current.override) return current;
      const rest: Override = { ...current.override };
      if (modelMoved) delete rest.model;
      if (effortMoved || (modelMoved && inUse.effort)) delete rest.effort;
      return { ...current, override: rest.model === undefined && rest.effort === undefined ? null : { ...rest, since: inUse } };
    });
  }, [inUse, state, update]);

  const sending = useRef(false);
  const latestSend = useRef(send);
  latestSend.current = send;
  const latestError = useRef(onError);
  latestError.current = onError;
  useEffect(() => {
    const text = state.queue[0];
    if (!text || !idle || sending.current) return;
    sending.current = true;
    void latestSend.current(text).then(
      () => {
        sending.current = false;
        update(current => ({ ...current, queue: current.queue[0] === text ? current.queue.slice(1) : current.queue }));
      },
      (error: unknown) => {
        sending.current = false;
        update(() => ({ queue: [], override: null }));
        latestError.current(`The model was not changed: ${error instanceof Error ? error.message : String(error)}`);
      },
    );
  }, [state.queue, idle, update]);

  const models = useMemo<ChatModelChoice[]>(() => {
    const listed = caps?.chat?.models ?? [];
    if (listed.length) return listed;
    const option = caps?.model;
    const ids = [...new Set([...(option?.choices ?? []), ...(option?.suggestions ?? [])].map(id => id.trim()).filter(Boolean))];
    return ids.map(id => ({ id, label: modelLabel(id), efforts: [] }));
  }, [caps]);

  const model = state.override?.model ?? inUse?.model ?? '';
  const effort = state.override?.effort ?? inUse?.effort ?? '';
  const efforts = useMemo<ChatModelChoice['efforts']>(() => {
    const chosen = models.find(choice => choice.id === model || sameFamily(choice.id, model));
    if (chosen?.efforts.length) return chosen.efforts;
    const option = caps?.effort;
    const perModel = option?.perModel?.[model];
    const ids = perModel ?? [...(option?.choices ?? []), ...(option?.suggestions ?? [])];
    return [...new Set(ids.map(id => id.trim()).filter(Boolean))].map(id => ({ id, label: CHAT_EFFORT_LABEL[id]?.title ?? id }));
  }, [models, model, caps]);
  const pick = useCallback((kind: 'model' | 'effort', id: string) => {
    if (!commands || !SAFE.test(id)) return;
    if (kind === 'model' ? id === model : id === effort) return;
    const text = kind === 'model' ? commands.model(id) : commands.effort(id);
    const resetsEffort = kind === 'model' && cli === 'codex';
    update(current => {
      const queue = current.queue.filter(queued => commandKind(queued) !== kind && !(resetsEffort && commandKind(queued) === 'effort'));
      const override: Override = { ...(current.override ?? {}), since: current.override?.since ?? inUse, [kind]: id };
      if (resetsEffort) {
        const fallback = models.find(choice => choice.id === id)?.efforts.find(level => level.isDefault)?.id;
        if (fallback) override.effort = fallback; else delete override.effort;
      }
      return { queue: [...queue, text], override };
    });
  }, [commands, model, effort, update, inUse, cli, models]);

  return { supported: !!commands, queued: state.queue.length > 0, model, effort, models, efforts, pick };
}

const sameFamily = (alias: string, id: string) => /^claude-/.test(id) && id.startsWith(`claude-${alias}-`);

export const TileModelChips: React.FC<{ tile: TileModel; providerName: string; disabled: boolean }> = ({ tile, providerName, disabled }) => {
  if (!tile.supported) return null;
  const chosen = tile.models.find(choice => choice.id === tile.model) ?? tile.models.find(choice => sameFamily(choice.id, tile.model));
  const modelRows: ChipRow[] = tile.models.map(choice => ({ id: choice.id, title: choice.label, detail: choice.detail, badge: choice.isDefault ? 'Default' : undefined }));
  if (tile.model && !chosen) modelRows.unshift({ id: tile.model, title: modelLabel(tile.model), detail: tile.model !== modelLabel(tile.model) ? tile.model : undefined });
  const efforts = tile.efforts;
  const effortRows: ChipRow[] = efforts.map(level => ({ id: level.id, title: CHAT_EFFORT_LABEL[level.id]?.title ?? level.label, detail: level.detail ?? CHAT_EFFORT_LABEL[level.id]?.detail, badge: level.isDefault ? 'Default' : undefined }));
  return <>
    <ChipSelect label="Model" value={chosen?.id ?? tile.model} rows={modelRows} disabled={disabled || !modelRows.length} icon={<Cpu size={12} />}
      triggerLabel={tile.model ? (chosen && chosen.id === tile.model ? chosen.label : modelLabel(tile.model)) : 'Model'}
      panelTitle={`${providerName} models`} panelDetail={tile.queued ? 'Switches when the current turn ends.' : 'Switch mid-conversation; nothing is lost.'}
      help={!modelRows.length ? `${providerName} offers no model list here` : tile.queued ? 'Model (changes when the current turn ends)' : 'Model'}
      onSelect={id => tile.pick('model', id)} />
    {effortRows.length > 0 && <ChipSelect label="Reasoning effort" value={tile.effort} rows={effortRows} disabled={disabled} icon={<Brain size={12} />}
      triggerLabel={tile.effort ? (CHAT_EFFORT_LABEL[tile.effort]?.title ?? efforts.find(level => level.id === tile.effort)?.label ?? tile.effort) : 'Effort'}
      panelTitle="Reasoning effort" panelDetail="How long the model thinks before it answers." help="Reasoning effort"
      onSelect={id => tile.pick('effort', id)} />}
  </>;
};
