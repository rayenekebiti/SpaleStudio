import type { BudId, BudPermission, BudTell } from './buds';
import type { Cadence, Routine } from './cadence';
import type { CustomScheduleDraft } from './custom-schedule';


export interface FormValues {
  budId: BudId;
  kind: 'space' | 'swarm';
  swarmId: string;
  cli: string;
  cwd: string;
  name: string;
  prompt: string;
  namedByHand: boolean;
  briefByHand: boolean;
  model: string;
  effort: string;
  permissions: BudPermission | '';
  tell: BudTell | '';
  cadence: Cadence;
  custom: boolean;
  initialCustomDraft: CustomScheduleDraft;
  customDraft: CustomScheduleDraft;
}

export interface HeldDraft {
  routine: Routine | null;
  base: string;
  values: FormValues;
}

let held: HeldDraft | null = null;

export function heldDraft(): HeldDraft | null {
  return held;
}

export function holdDraft(draft: HeldDraft | null): void {
  held = draft;
}
