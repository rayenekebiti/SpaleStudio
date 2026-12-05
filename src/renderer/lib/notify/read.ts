export type ReadTrigger =
  | 'opened'
  | 'hovered'
  | 'dismissed';

export const HOVER_READ_DWELL_MS = 160;

export function readsOnTrigger(trigger: ReadTrigger, alreadyRead: boolean): boolean {
  if (alreadyRead) return false;
  return trigger === 'opened' || trigger === 'hovered';
}
