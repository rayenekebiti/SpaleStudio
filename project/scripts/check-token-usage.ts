import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshTokens, sumUsage, usageSides } from '../src/renderer/lib/swarm/usage';
import { limitEntries, type LimitAgent } from '../src/renderer/lib/swarm/limit-entries';
import { cachedNote, compactCount, swarmUsageTitle, usageLine, usageTitle } from '../src/renderer/components/swarm/swarm-ui';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`PASS ${name}`);
  else { failures++; console.error(`FAIL ${name}`, detail ?? ''); }
}

const claude = { input: 252, output: 189_558, cacheRead: 30_230_928, cacheWrite: 340_368, fresh: 530_178, total: 30_761_106, source: 'claude-transcript', at: 1 };
const codex = { input: 131_446, output: 23_861, cacheRead: 4_055_168, cacheWrite: 0, fresh: 155_307, total: 4_210_475, source: 'codex-rollout', at: 1 };
const coord = { input: 3000, output: 10_000, cacheRead: 600_000, cacheWrite: 0, total: 613_000, source: 'opencode-db', at: 1 };
const build = { input: 1500, output: 4500, cacheRead: 150_000, cacheWrite: 0, total: 156_000, source: 'opencode-db', at: 1 };
const review = { input: 2000, output: 3000, cacheRead: 200_000, cacheWrite: 1500, total: 206_500, source: 'opencode-db', at: 1 };

check('fresh = uncached input + output + cache writes (Claude)', freshTokens(claude) === claude.fresh, freshTokens(claude));
check('fresh leaves Codex cache reads out', freshTokens(codex) === codex.fresh, freshTokens(codex));
check('fresh is derived for usage saved before the field existed', freshTokens(coord) === 13_000, freshTokens(coord));
check('fresh plus cache reads is the processed total', [claude, codex, coord, build, review].every((u) => freshTokens(u) + u.cacheRead === u.total));
check('malformed counters count as nothing', freshTokens({ input: Number.NaN, output: -5, cacheWrite: Infinity, cacheRead: 9 }) === 0);
check('no usage is zero', freshTokens(undefined) === 0 && freshTokens(null) === 0);

check('an agent line shows fresh tokens and output', usageLine(claude) === `${compactCount(530_178)} tok · ${compactCount(189_558)} out`, usageLine(claude));
check('an agent line never shows the processed total', !usageLine(claude)!.includes(compactCount(claude.total)), usageLine(claude));
check('an OpenCode agent line reads 13k, not 613k', usageLine(coord) === '13k tok · 10k out', usageLine(coord));
check('nothing read yet draws no line', usageLine(undefined) === null && usageLine({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }) === null);
check('cache reads alone are not a spend', usageLine({ input: 0, output: 0, cacheRead: 5000, cacheWrite: 0 }) === null);
check('cache reads are a quiet aside', cachedNote(coord) === '+600k cached' && cachedNote(claude) === '+30.2M cached', [cachedNote(coord), cachedNote(claude)]);
check('no cache reads, no aside', cachedNote({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }) === null && cachedNote(undefined) === null);

const mission = sumUsage([coord, build, review, undefined]);
check('a mission sums to its fresh tokens', mission.fresh === 25_500 && mission.cacheRead === 950_000 && mission.output === 17_500, mission);
check('the mission figure is 26k, not 976k', compactCount(mission.fresh) === '26k' && compactCount(mission.fresh + mission.cacheRead) === '976k');
const title = usageTitle(mission, 'swarm');
check('the tooltip opens with the same fresh figure', title.startsWith(`${compactCount(25_500)} new tokens: ${compactCount(17_500)} generated, ${compactCount(8000)} new input and cache writes`), title);
check('the tooltip names the cache reads and the processed total', title.includes('950k re-read from cache') && title.includes('976k processed in all'), title);
check('the tooltip says where the numbers come from', title.includes("each CLI's own session log") && usageTitle(coord).includes("the CLI's own session log"));
check('no cache reads, no "not counted" line', !usageTitle({ input: 5, output: 5, cacheRead: 0, cacheWrite: 0 }).includes('Not counted'));

check('in is uncached input plus cache writes, out is what was generated', JSON.stringify(usageSides(claude)) === JSON.stringify({ input: 340_620, output: 189_558 }), usageSides(claude));
check('in and out add up to the fresh figure', [claude, codex, coord, build, review].every((u) => { const sides = usageSides(u); return sides.input + sides.output === freshTokens(u); }));
check('cache reads are in neither half', usageSides({ input: 0, output: 0, cacheRead: 9_000_000, cacheWrite: 0 }).input === 0);
check('no usage has no halves', usageSides(undefined).input === 0 && usageSides(null).output === 0);
const game = [
  { agentType: 'claude', usage: { input: 130, output: 31_759, cacheRead: 5_335_454, cacheWrite: 87_283 } },
  { agentType: 'claude', usage: { input: 458, output: 563_699, cacheRead: 97_964_144, cacheWrite: 711_316 } },
  { agentType: 'claude', usage: { input: 226, output: 76_099, cacheRead: 24_621_022, cacheWrite: 330_608 } },
];
const gameSides = usageSides(sumUsage(game.map((a) => a.usage)));
check('the game swarm reads 1.1M in and 672k out, which is its 1.8M', compactCount(gameSides.input) === '1.1M' && compactCount(gameSides.output) === '672k' && gameSides.input + gameSides.output === 1_801_578, gameSides);
const gameTitle = swarmUsageTitle(game, 88);
check('the header tooltip says what each half is made of', gameTitle.split('\n')[0] === '1.1M in: 814 new input, 1.1M written to the cache' && gameTitle.split('\n')[1] === '672k out: generated, thinking included', gameTitle);
check('the header tooltip names the cache reads, the processed total and what the speed measures', gameTitle.includes('127.9M re-read from cache') && gameTitle.includes('129.7M processed in all') && gameTitle.includes('88 tok/s: generation speed') && gameTitle.endsWith("from each CLI's own session log"), gameTitle);
check('one CLI has no per-CLI line', !/Claude[^\n]*: \S+ in, /.test(gameTitle), gameTitle);
const mixedTitle = swarmUsageTitle([...game, { agentType: 'codex', usage: codex }, { agentType: 'gemini', usage: undefined }], null);
check('several CLIs each get their share, and one that spent nothing is not listed', /Claude[^\n]*: 1\.1M in, 672k out · Codex[^\n]*: 131k in, 24k out/.test(mixedTitle) && !/Gemini/.test(mixedTitle) && !mixedTitle.includes('tok/s'), mixedTitle);

const roster: LimitAgent[] = [
  { id: 'a', label: 'Coordinator 1', agentType: 'claude', busy: true, model: 'claude-opus-5-5' },
  { id: 'b', label: 'Builder 1', agentType: 'claude', busy: false, model: 'claude-opus-5-5' },
  { id: 'c', label: 'Builder 2', agentType: 'codex', busy: false },
  { id: 'd', label: 'Scout 1', agentType: 'opencode', busy: true, model: 'k3.1-pro' },
  { id: 'e', label: 'Reviewer 1', agentType: 'claude', busy: false },
  { id: 'f', label: 'Scout 2', agentType: 'opencode', busy: false, model: 'k3.1-pro' },
];
const scopes: Record<string, string> = { b: 'acct-work' };
const entries = limitEntries(roster, (agent) => scopes[agent.id] ?? 'own');
check('one entry per CLI and account, in the order the roster first names them', entries.map((e) => e.key).join('|') === 'claude:own|claude:acct-work|codex:own|opencode', entries.map((e) => e.key));
check('an entry names the agents that draw on it', entries[0].agents.join(',') === 'Coordinator 1,Reviewer 1' && entries[1].agents.join(',') === 'Builder 1' && entries[3].agents.join(',') === 'Scout 1,Scout 2');
check('an agent on another account is not read from the default', entries[1].account === 'acct-work' && entries[0].account === 'own');
check('a CLI whose plan cannot be read has no account and is never asked', entries[3].account === null && entries[3].models.join(',') === 'k3.1-pro');
check('an entry is busy while any of its agents works', entries[0].busy && !entries[1].busy && !entries[2].busy && entries[3].busy);
let asked = 0;
limitEntries(roster.filter((a) => a.agentType === 'opencode'), () => { asked++; return 'own'; });
check('the account is not looked up for a CLI with no readable limit', asked === 0);
check('an empty roster has no entries', limitEntries([], () => 'own').length === 0);

const root = join(__dirname, '..');
for (const file of [
  'src/renderer/components/swarm/SwarmView.tsx',
  'src/renderer/components/swarm/SwarmHeader.tsx',
  'src/renderer/components/swarm/SwarmUsage.tsx',
  'src/renderer/components/swarm/SwarmDock.tsx',
  'src/renderer/lib/swarm/memory-keeper.ts',
]) {
  const src = readFileSync(join(root, file), 'utf8');
  check(`${file} does not show the processed total`, !/usage\??\.total\b/.test(src) && !/tokensRead|tokensOut/.test(src));
}
const view = readFileSync(join(root, 'src/renderer/components/swarm/SwarmView.tsx'), 'utf8');
check('the mission card sums fresh tokens', /sumUsage\(swarm\.agents\.map/.test(view) && /freshTokens\(a\.usage\)/.test(view));
const header = readFileSync(join(root, 'src/renderer/components/swarm/SwarmHeader.tsx'), 'utf8');
const spent = readFileSync(join(root, 'src/renderer/components/swarm/SwarmUsage.tsx'), 'utf8');
check('the header shows the card\'s fresh figure as its two halves', /<SwarmTokens agents=\{swarm\.agents\}/.test(header) && /usageSides\(usage\)/.test(spent) && /swarmUsageTitle\(agents, spent\.speed\)/.test(spent) && /spent\.usage\.fresh <= 0/.test(spent));
check('the header reads each agent\'s own account for its plan limit', /<SwarmPlanLimits agents=\{swarm\.agents\}/.test(header) && /chosenAccount\(accounts, agent\.agentType, `swarm:\$\{agent\.id\}`\)/.test(spent) && /account=\{entry\.account\}/.test(spent));

if (failures > 0) { console.error(`\n${failures} token-usage check(s) failed.`); process.exit(1); }
console.log('\nAll token-usage checks passed.');
