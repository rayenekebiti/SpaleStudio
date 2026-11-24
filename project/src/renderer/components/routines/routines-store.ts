import { create } from 'zustand';
import { plainFailure } from './agenda';
import type { Routine, RoutineCollection } from './cadence';
import type { RoutineDraft, RoutineResult, RoutineRunResult } from './routines-bridge';
import './routines-bridge';


export type RoutineNotice = { text: string; kind: 'error' | 'said'; fromList?: boolean } | null;

interface RoutinesState {
  collection: RoutineCollection | null;
  loading: boolean;
  unsupported: boolean;
  busy: boolean;
  notice: RoutineNotice;
  startingId: string | null;

  refresh: () => Promise<void>;
  create: (draft: RoutineDraft) => Promise<boolean>;
  update: (id: string, draft: RoutineDraft) => Promise<boolean>;
  setEnabled: (id: string, enabled: boolean) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  runNow: (id: string) => Promise<boolean>;
  clearNotice: () => void;
  adopt: (snapshot: RoutineCollection) => void;
}

function api(): Window['spalestudio'] | null {
  try {
    return window.spalestudio ?? null;
  } catch {
    return null;
  }
}

function sentenceOf(e: unknown, fallback: string): string {
  return plainFailure(e instanceof Error ? e.message : typeof e === 'string' ? e : '', fallback);
}

function looksUnsupported(e: unknown): boolean {
  const text = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  return /not available in this build/i.test(text);
}

const HAND_KEY = 'spale.routine-hand-requests';

const HAND_KEPT = 32;

function readHand(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(HAND_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeHand(ids: readonly string[]): void {
  try {
    window.localStorage.setItem(HAND_KEY, JSON.stringify(ids.slice(-HAND_KEPT)));
  } catch { }
}

const handRequests = {
  add(id: string): void { writeHand([...readHand(), id]); },
  delete(id: string): boolean {
    const ids = readHand();
    if (!ids.includes(id)) return false;
    writeHand(ids.filter((held) => held !== id));
    return true;
  },
};

export function takeHandRun(routine: Pick<Routine, 'lastRequestId'>): boolean {
  return !!routine.lastRequestId && handRequests.delete(routine.lastRequestId);
}

function newRequestId(): string {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export const useRoutinesStore = create<RoutinesState>((set, get) => {
  async function write(
    call: (revision: string) => Promise<RoutineResult | RoutineRunResult> | undefined,
    fallback: string,
  ): Promise<RoutineResult | RoutineRunResult | null> {
    const first = get().collection;
    if (!first) return null;
    set({ busy: true, notice: null });
    try {
      let res = await call(first.revision);
      if (!res) {
        set({ busy: false, unsupported: true });
        return null;
      }
      if (!res.ok && res.code === 'routine_conflict') {
        set({ collection: res.snapshot });
        const again = await call(res.snapshot.revision);
        if (again) res = again;
      }
      if (res.snapshot) set({ collection: res.snapshot });
      if (!res.ok) {
        set({ busy: false, notice: { text: res.message, kind: 'error' } });
        return res;
      }
      set({ busy: false });
      return res;
    } catch (e) {
      if (looksUnsupported(e)) {
        set({ busy: false, unsupported: true, notice: null });
        return null;
      }
      set({ busy: false, notice: { text: sentenceOf(e, fallback), kind: 'error' } });
      return null;
    }
  }

  return {
    collection: null,
    loading: false,
    unsupported: false,
    busy: false,
    notice: null,
    startingId: null,

    async refresh() {
      const list = api()?.routinesList;
      if (!list) {
        set({ unsupported: true, loading: false });
        return;
      }
      set({ loading: true });
      try {
        const res = await list();
        if (res?.snapshot) {
          const notice = get().notice?.fromList ? null : get().notice;
          set({ collection: res.snapshot, loading: false, unsupported: false, notice });
        } else {
          set({ loading: false, unsupported: true });
        }
      } catch (e) {
        if (looksUnsupported(e)) {
          set({ loading: false, unsupported: true, notice: null });
          return;
        }
        set({
          loading: false,
          notice: { text: sentenceOf(e, 'Spale Buds could not be opened. Nothing was changed.'), kind: 'error', fromList: true },
        });
      }
    },

    async create(draft) {
      const res = await write(
        (expectedRevision) => api()?.routinesCreate?.({ expectedRevision, draft }),
        'That Bud could not be saved.',
      );
      return !!res?.ok;
    },

    async update(id, draft) {
      const res = await write(
        (expectedRevision) => api()?.routinesUpdate?.({ expectedRevision, id, update: draft }),
        'That change could not be saved.',
      );
      return !!res?.ok;
    },

    async setEnabled(id, enabled) {
      const res = await write(
        (expectedRevision) => api()?.routinesSetEnabled?.({ expectedRevision, id, enabled }),
        enabled ? 'That Bud could not be resumed.' : 'That Bud could not be paused.',
      );
      return !!res?.ok;
    },

    async remove(id) {
      const res = await write(
        (expectedRevision) => api()?.routinesDelete?.({ expectedRevision, id }),
        'That Bud could not be deleted.',
      );
      return !!res?.ok;
    },

    async runNow(id) {
      const requestId = newRequestId();
      handRequests.add(requestId);
      set({ startingId: id });
      const res = (await write(
        (expectedRevision) => api()?.routinesRunNow?.({ expectedRevision, id, requestId }),
        'That Bud could not be started.',
      )) as RoutineRunResult | null;
      set({ startingId: null });
      if (!res?.started) handRequests.delete(requestId);
      if (!res?.ok) return false;
      if (res.replayed) {
        set({ notice: { text: 'That run had already been started. Nothing was started twice.', kind: 'said' } });
        return true;
      }
      if (!res.started) {
        set({ notice: { text: 'Nothing was started: the previous run has not finished.', kind: 'said' } });
        return false;
      }
      return true;
    },

    clearNotice() {
      set({ notice: null });
    },

    adopt(snapshot) {
      set({ collection: snapshot, unsupported: false });
    },
  };
});

export function routineList(): Routine[] {
  return useRoutinesStore.getState().collection?.routines ?? [];
}
