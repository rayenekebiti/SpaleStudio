import { createSessionSummary, resourceNumbers, STARTUP_FIELDS, whole } from './launch-metrics';
import { recordLocalMetric, technicalMetricsWanted, type LocalMetricRecord } from './local-technical-history';

declare const __SPALE_RELEASE__: string;
const RUN_KEY = 'spale.run-state.v1';
const marks = new Float64Array(4).fill(-1);
type Stage = 'boot' | 'loaded' | 'workspace' | 'project';
const STAGES: readonly Stage[] = ['boot', 'loaded', 'workspace', 'project'];
let startup: LocalMetricRecord | undefined;
let previous: { crashed: number; updated: number } | undefined;
const session = createSessionSummary();
let sessionWritten = false;

const release = (): string => { try { return typeof __SPALE_RELEASE__ === 'string' ? __SPALE_RELEASE__ : ''; } catch { return ''; } };
function readPrevious(): { crashed: number; updated: number } {
  if (previous) return previous;
  let crashed = 0, updated = 0;
  try {
    const raw = globalThis.localStorage?.getItem(RUN_KEY);
    const note = raw && raw.length < 256 ? JSON.parse(raw) as { v?: unknown; clean?: unknown } : null;
    if (note) { crashed = note.clean === true ? 0 : 1; updated = note.v !== release() ? 1 : 0; }
    globalThis.localStorage?.setItem(RUN_KEY, JSON.stringify({ v: release(), clean: false }));
  } catch { }
  return previous = { crashed, updated };
}

export function markStartup(stage: Stage, resources?: Parameters<typeof resourceNumbers>[0]): void {
  const i = STAGES.indexOf(stage);
  if (i < 0 || marks[i] >= 0) return;
  marks[i] = globalThis.performance?.now?.() ?? 0;
  if (stage === 'boot') readPrevious();
  if (stage === 'workspace' && technicalMetricsWanted()) {
    const p = readPrevious(), r = resourceNumbers(resources);
    const v = new Array<number>(STARTUP_FIELDS.length).fill(0);
    for (let s = 0; s < 4; s++) v[s] = marks[s] >= 0 ? whole(marks[s]) : 0;
    v[4] = p.crashed; v[5] = p.updated;
    v[6] = r.jsHeapMb; v[7] = r.treePrivateMb; v[8] = r.shellPrivateMb; v[9] = r.rendererPrivateMb; v[10] = r.ramAvailMb; v[11] = r.systemCpuPercent;
    startup = recordLocalMetric(1, v);
  }
  if (stage === 'project' && startup) startup.v[3] = whole(marks[3]);
}

export function noteSessionLaunch(record: readonly number[]): void { session.add(record); }

export function finishSession(): void {
  if (sessionWritten) return;
  sessionWritten = true;
  try { globalThis.localStorage?.setItem(RUN_KEY, JSON.stringify({ v: release(), clean: true })); } catch { }
  if (session.values[0] > 0 && technicalMetricsWanted()) recordLocalMetric(2, session.values);
}
export const sessionValues = (): readonly number[] => session.values;
