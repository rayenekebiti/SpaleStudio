import type { Routine, RoutineCollection, Cadence, RoutineTarget } from './cadence';


export type RoutineFailure = 'routine_conflict' | 'not_found' | 'invalid';

export interface RoutineOk {
  ok: true;
  snapshot: RoutineCollection;
}

export interface RoutineRefused {
  ok: false;
  code: RoutineFailure;
  message: string;
  snapshot: RoutineCollection;
}

export type RoutineResult = RoutineOk | RoutineRefused;

export type RoutineRunResult = RoutineResult & {
  started?: boolean;
  replayed?: boolean;
  runId?: string;
};

export interface RoutineDue {
  routineId: string;
  runId: string;
  routine: Routine;
}

export interface RoutineDraft {
  name: string;
  prompt: string;
  cadence: Cadence;
  target: RoutineTarget;
  enabled?: boolean;
}

declare module '../../../shared/types' {
  interface IpcApi {
    routinesList?: () => Promise<RoutineResult>;
    routinesCreate?: (args: { expectedRevision: string; draft: RoutineDraft }) => Promise<RoutineResult>;
    routinesUpdate?: (args: { expectedRevision: string; id: string; update: RoutineDraft }) => Promise<RoutineResult>;
    routinesSetEnabled?: (args: { expectedRevision: string; id: string; enabled: boolean }) => Promise<RoutineResult>;
    routinesRunNow?: (args: { expectedRevision: string; id: string; requestId: string }) => Promise<RoutineRunResult>;
    routinesDelete?: (args: { expectedRevision: string; id: string }) => Promise<RoutineResult>;
    routineNoteResult?: (args: {
      id: string; runId: string; ok: boolean; error?: string; sessionId?: string;
    }) => Promise<RoutineResult>;
    onRoutineDue?: (cb: (due: RoutineDue) => void) => () => void;
  }
}
