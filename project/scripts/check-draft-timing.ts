import { draftDelay, DRAFT_IDLE_MS, DRAFT_MAX_MS } from '../src/shared/draft-timing';

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { console.log(`  PASS  ${name}`); return; }
  failures++;
  console.log(`  FAIL  ${name}\n        expected ${e}\n        actual   ${a}`);
}

console.log('\ndraft timing — the ordinary case');
check('a fresh edit waits the idle delay', draftDelay(0), DRAFT_IDLE_MS);
check('still the idle delay early on', draftDelay(200), DRAFT_IDLE_MS);

console.log('\ndraft timing — the ceiling, which is the whole point');
check('near the ceiling, only the remainder is waited', draftDelay(DRAFT_MAX_MS - 100), 100);
check('at the ceiling, no wait at all', draftDelay(DRAFT_MAX_MS), 0);
check('past the ceiling, still no wait', draftDelay(DRAFT_MAX_MS + 5000), 0);
check('the wait never exceeds the idle delay', draftDelay(1), DRAFT_IDLE_MS);
check('the wait is never negative', draftDelay(999_999), 0);

console.log('\ndraft timing — a continuous typist always lands');
{
  let elapsed = 0;
  let wrote = false;
  for (let i = 0; i < 60; i++) {
    if (draftDelay(elapsed) <= 100) { wrote = true; break; }
    elapsed += 100;
  }
  check('somebody typing without pause still gets a write', wrote, true);
  check('...and within the ceiling', elapsed <= DRAFT_MAX_MS, true);
}

console.log('\ndraft timing — nonsense inputs fall back to the idle delay');
check('negative', draftDelay(-1), DRAFT_IDLE_MS);
check('NaN', draftDelay(Number.NaN), DRAFT_IDLE_MS);
check('Infinity', draftDelay(Number.POSITIVE_INFINITY), DRAFT_IDLE_MS);

console.log(failures === 0 ? '\nAll draft-timing checks passed.\n' : `\n${failures} draft-timing check(s) FAILED.\n`);
process.exit(failures === 0 ? 0 : 1);
