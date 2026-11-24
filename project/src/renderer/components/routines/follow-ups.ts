import { create } from 'zustand';

export interface FollowUpDraft {
  text: string;
  sending: boolean;
  error: string | null;
  lineId: string | null;
}

export const NO_FOLLOW_UP: FollowUpDraft = { text: '', sending: false, error: null, lineId: null };

export const useFollowUps = create<Record<string, FollowUpDraft>>(() => ({}));

export function setFollowUp(routineId: string, patch: Partial<FollowUpDraft>): void {
  useFollowUps.setState((all) => ({ [routineId]: { ...(all[routineId] ?? NO_FOLLOW_UP), ...patch } }));
}

export function settleFollowUp(routineId: string, patch: Partial<FollowUpDraft>): void {
  if (useFollowUps.getState()[routineId]) setFollowUp(routineId, patch);
}

export function dropFollowUp(routineId: string): void {
  useFollowUps.setState((all) => {
    const { [routineId]: _gone, ...rest } = all;
    return rest;
  }, true);
}
