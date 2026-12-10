import React from 'react';
import { Cpu, SquareTerminal } from 'lucide-react';
import { CHAT_EFFORT_LABEL } from '../../../shared/chat-types';
import type { ChatModelChoice } from '../../../shared/chat-types';
import { sameModel } from '../../lib/model-names';
import type { ComposerRow } from '../chat/chat-assist';
import { ChipSelect, type ChipRow } from './chat-composer';
import { EffortChip, EffortGlyph, effortTitle } from './effort-dial';
import { modelLabel } from './tile-chat-items';

// The model and effort chips of an agent's chat face, drawn from what `useTileModel` (tile-model.tsx) worked out.
// Kept apart from that hook so the web link's page draws the same chips from what the protocol says
// (`agent.chips`), without the stores the hook reads.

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

/**
 * The "/" rows of an agent's composer: `/model` and `/effort` open the chips instead of being typed, when the chips
 * have a list to pick from.
 */
export function tileSlashRows(rows: readonly ComposerRow[], supported: boolean, hasModels: boolean, hasEfforts: boolean): ComposerRow[] {
  if (!supported) return [...rows];
  return rows.map((row): ComposerRow => {
    if (row.name === 'model' && hasModels) return { id: 'model', name: 'model', title: '/model', detail: 'Switch the model for this agent' };
    if (row.name === 'effort' && hasEfforts) return { id: 'effort', name: 'effort', title: '/effort', detail: 'Change the reasoning effort' };
    return row;
  });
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
