import { create } from 'zustand';
import { loadSwarmDraft, swarmDraftKey } from '../lib/swarm-wizard-drafts';
import type { ToolKind } from './open-workspaces-store';
import { SWARM_BUILDER_STEPS, SWARM_SETUP_STEPS, SWARM_STEP_LABEL, type SwarmBuilderStep } from '../lib/workspace-wizard-steps';

export interface SwarmStage { view:'chooser'|'wizard'; label:string; fromChooser?:boolean }
export const swarmStageKey = (projectId:string|null,workspaceId:string):string => JSON.stringify([projectId,workspaceId]);

interface StageStore {
  stages: Partial<Record<ToolKind, string>>;
  swarmStages: Record<string,SwarmStage>;
  setSwarmStage: (projectId:string|null,workspaceId:string,stage:SwarmStage|null) => void;
  setStage: (kind: ToolKind, label: string | null) => void;
}

export const useStageStore = create<StageStore>((set) => ({
  stages: {},
  swarmStages: {},
  setSwarmStage: (projectId,workspaceId,stage) => set(state => {
    const key = swarmStageKey(projectId,workspaceId);
    if (JSON.stringify(state.swarmStages[key] ?? null) === JSON.stringify(stage)) return state;
    const swarmStages = {...state.swarmStages};
    if (stage) swarmStages[key] = {...stage}; else delete swarmStages[key];
    const entries = Object.entries(swarmStages);
    return {swarmStages:Object.fromEntries(entries.slice(-512))};
  }),
  setStage: (kind, label) => set((s) => {
    if ((s.stages[kind] ?? null) === label) return s;
    const stages = { ...s.stages };
    if (label) stages[kind] = label; else delete stages[kind];
    return { stages };
  }),
}));

export function stepStage(label: string, index: number, total: number): string {
  return `${label} · ${index} of ${total}`;
}

export function resolveSwarmStage(projectId:string|null,workspaceId:string,hasSavedSwarms:boolean,hasRecord:boolean):SwarmStage|null {
  if (hasRecord) return null;
  const retained = useStageStore.getState().swarmStages[swarmStageKey(projectId,workspaceId)];
  if (retained) return retained;
  return readDraftStage(projectId,swarmDraftKey(workspaceId)) ?? (hasSavedSwarms
    ? {view:'chooser',label:stepStage('Start',1,SWARM_SETUP_STEPS.length)}
    : {view:'wizard',fromChooser:false,label:stepStage('Mission',1,SWARM_BUILDER_STEPS.length)});
}

function readDraftStage(projectId:string|null,key:string):SwarmStage|null {
  const draft = loadSwarmDraft<{step?:unknown;root?:unknown;folderSelected?:unknown;fromChooser?:unknown;parked?:unknown}>(key,1,projectId);
  if (draft && typeof draft === 'object' && draft.parked !== true) {
    const step:SwarmBuilderStep = draft.folderSelected === true && typeof draft.root === 'string' && draft.root.trim()
      && SWARM_BUILDER_STEPS.includes(draft.step as SwarmBuilderStep) ? draft.step as SwarmBuilderStep : 'mission';
    const fromChooser = draft.fromChooser === true;
    const offset = fromChooser ? 1 : 0;
    return {view:'wizard',fromChooser,label:stepStage(SWARM_STEP_LABEL[step],SWARM_BUILDER_STEPS.indexOf(step)+1+offset,SWARM_BUILDER_STEPS.length+offset)};
  }
  return null;
}

export const legacySwarmStageScope = (rowKey:string):string => `legacy-row:${rowKey}`;
export function resolveLegacySwarmStage(projectId:string|null,rowKey:string,hasRecord:boolean):SwarmStage|null {
  if (hasRecord) return null;
  return useStageStore.getState().swarmStages[swarmStageKey(projectId,legacySwarmStageScope(rowKey))]
    ?? readDraftStage(projectId,swarmDraftKey());
}
