import { SWARM_WIZARD_DRAFT_KEY, clearDraft, hasDraft, hasOpenDraft, loadDraft, saveDraft } from '../src/renderer/lib/wizard-drafts';

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
} as Storage;

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { console.log(`  PASS  ${name}`); return; }
  failures++;
  console.log(`  FAIL  ${name}\n        expected ${e}\n        actual   ${a}`);
}

interface Draft { step: string; slots: { role: string; model?: string; effort?: string }[]; expanded?: number | null; parked?: boolean }
const KEY = SWARM_WIZARD_DRAFT_KEY;
const draft: Draft = { step: 'agents', slots: [{ role: 'builder', model: 'opus', effort: 'high' }], expanded: 1 };

console.log('\nwizard drafts — the round trip');
store.clear();
saveDraft(KEY, 1, 'p1', draft);
check('what was saved comes back, choices and open card included', loadDraft<Draft>(KEY, 1, 'p1'), draft);
check('a draft counts as present', hasDraft(KEY, 1, 'p1'), true);
check('...and as open: the builder comes back on screen for it', hasOpenDraft(KEY, 1, 'p1'), true);

console.log('\nwizard drafts — what a draft never crosses');
check('another project sees nothing', loadDraft<Draft>(KEY, 1, 'p2'), null);
check('no project sees nothing either', loadDraft<Draft>(KEY, 1, null), null);
check('an older shape is dropped, not half-read', loadDraft<Draft>(KEY, 2, 'p1'), null);
const WEEK = 7 * 24 * 60 * 60 * 1000;
check('a draft a week old is not brought back', loadDraft<Draft>(KEY, 1, 'p1', Date.now() + WEEK + 1), null);
check('a draft under a week old is', loadDraft<Draft>(KEY, 1, 'p1', Date.now() + WEEK - 60_000) !== null, true);

console.log('\nwizard drafts — Cancel parks, it does not forget');
saveDraft(KEY, 1, 'p1', { ...draft, parked: true });
check('the choices are still there for the next "New swarm"', loadDraft<Draft>(KEY, 1, 'p1')?.slots, draft.slots);
check('the open card too', loadDraft<Draft>(KEY, 1, 'p1')?.expanded, 1);
check('a parked draft is present', hasDraft(KEY, 1, 'p1'), true);
check('...but not open: nothing reopens the builder by itself', hasOpenDraft(KEY, 1, 'p1'), false);
saveDraft(KEY, 1, 'p1', { ...draft, step: 'skills' });
check('the next write without the flag unparks it', hasOpenDraft(KEY, 1, 'p1'), true);

console.log('\nwizard drafts — Launch is the end');
clearDraft(KEY);
check('nothing left after a launch', hasDraft(KEY, 1, 'p1'), false);
check('...open or otherwise', hasOpenDraft(KEY, 1, 'p1'), false);

console.log('\nwizard drafts — storage that is off or corrupt');
store.set(KEY, '{not json');
check('garbage reads as no draft', loadDraft<Draft>(KEY, 1, 'p1'), null);
store.set(KEY, JSON.stringify({ v: 1, projectId: 'p1', savedAt: 'yesterday', value: draft }));
check('a record without a real timestamp reads as no draft', loadDraft<Draft>(KEY, 1, 'p1'), null);

console.log(failures === 0 ? '\nAll wizard-draft checks passed.\n' : `\n${failures} wizard-draft check(s) FAILED.\n`);
process.exit(failures === 0 ? 0 : 1);
