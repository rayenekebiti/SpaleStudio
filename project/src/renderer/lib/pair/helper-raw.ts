export function rawReadyScript(): string {
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const SCRIPT_DIR = __dirname;                 // <pairDir>/bin
const PAIR_DIR = path.dirname(SCRIPT_DIR);    // <cwd>/.spalecontest/pair/<pairId>
const READY_DIR = path.join(PAIR_DIR, 'ready');

const MAX_SUMMARY = 400;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const current = argv[i];
    if (!current.startsWith('--')) continue;
    const key = current.slice(2);
    const value = argv[i + 1];
    if (value && !value.startsWith('--')) {
      args[key] = value;
      i += 1;
    } else {
      args[key] = 'true';
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
let summary = typeof args.summary === 'string' && args.summary !== 'true' ? args.summary : '';
summary = summary.replace(/\\s+/g, ' ').trim();
if (summary.length > MAX_SUMMARY) summary = summary.slice(0, MAX_SUMMARY);

try {
  fs.mkdirSync(READY_DIR, { recursive: true });
  const payload = { summary: summary, timestamp: Date.now() };
  const name = 'ready-' + Date.now().toString() + '.json';
  fs.writeFileSync(path.join(READY_DIR, name), JSON.stringify(payload) + '\\n', 'utf8');
  console.log('Readiness recorded. SpaleStudio will open the review round.');
} catch (err) {
  console.error('sp-ready: could not record readiness: ' + err.message);
  process.exit(1);
}
`;
}

export function rawReviewScript(): string {
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const SCRIPT_DIR = __dirname;                 // <pairDir>/bin
const PAIR_DIR = path.dirname(SCRIPT_DIR);    // <cwd>/.spalecontest/pair/<pairId>
const STATE_FILE = path.join(PAIR_DIR, 'state.json');

const MAX_NOTE = 1200;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const current = argv[i];
    if (!current.startsWith('--')) continue;
    const key = current.slice(2);
    const value = argv[i + 1];
    if (value && !value.startsWith('--')) {
      args[key] = value;
      i += 1;
    } else {
      args[key] = 'true';
    }
  }
  return args;
}

function currentRound() {
  // The controller writes state.json when it opens a round; that is the truth.
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    const n = Number(parsed && parsed.round);
    if (Number.isInteger(n) && n >= 1) return n;
  } catch {}
  // Fallback: the highest round-<n> folder that exists.
  let best = 0;
  try {
    for (const name of fs.readdirSync(PAIR_DIR)) {
      const m = /^round-(\\d+)$/.exec(name);
      if (m) best = Math.max(best, parseInt(m[1], 10));
    }
  } catch {}
  return best >= 1 ? best : null;
}

const verdict = (process.argv[2] || '').toLowerCase();
if (verdict !== 'approve' && verdict !== 'changes') {
  console.error('Usage: sp-review approve|changes [--note "why"]');
  process.exit(1);
}

const args = parseArgs(process.argv.slice(3));
let note = typeof args.note === 'string' && args.note !== 'true' ? args.note : '';
note = note.replace(/\\s+/g, ' ').trim();
if (note.length > MAX_NOTE) note = note.slice(0, MAX_NOTE);

const round = currentRound();
if (round === null) {
  console.error('sp-review: no review round is open here.');
  process.exit(1);
}

const roundDir = path.join(PAIR_DIR, 'round-' + round);
try {
  fs.mkdirSync(roundDir, { recursive: true });
  const payload = { verdict: verdict, note: note, round: round, timestamp: Date.now() };
  fs.writeFileSync(path.join(roundDir, 'verdict.json'), JSON.stringify(payload) + '\\n', 'utf8');
  console.log('Verdict recorded: ' + verdict + (note ? ' — ' + note.slice(0, 80) : ''));
} catch (err) {
  console.error('sp-review: could not record the verdict: ' + err.message);
  process.exit(1);
}
`;
}
