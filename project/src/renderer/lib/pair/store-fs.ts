import * as fsx from '../swarm/fs';
import { joinPath } from '../swarm/scope';
import { cmdWrapper, shWrapper } from '../swarm/scripts';
import { readyScript, reviewScript } from './scripts';
import { PAIR_MAX_AGENT_FILE_BYTES, PAIR_MAX_PATCH_BYTES } from './types';
import type { PairVerdict } from './types';

export interface PairPaths {
  spale: string;
  gitignore: string;
  pairDir: string;
  bin: string;
  ready: string;
  stateFile: string;
  roundDir: (n: number) => string;
  patchFile: (n: number) => string;
  verdictFile: (n: number) => string;
}

export function pairPaths(cwd: string, pairId: string): PairPaths {
  const spale = joinPath(cwd, '.spalecontest');
  const pairDir = joinPath(spale, 'pair', pairId);
  return {
    spale,
    gitignore: joinPath(spale, '.gitignore'),
    pairDir,
    bin: joinPath(pairDir, 'bin'),
    ready: joinPath(pairDir, 'ready'),
    stateFile: joinPath(pairDir, 'state.json'),
    roundDir: (n) => joinPath(pairDir, `round-${n}`),
    patchFile: (n) => joinPath(pairDir, `round-${n}`, 'diff.patch'),
    verdictFile: (n) => joinPath(pairDir, `round-${n}`, 'verdict.json'),
  };
}

export async function initPairStore(cwd: string, pairId: string): Promise<PairPaths> {
  const p = pairPaths(cwd, pairId);
  await fsx.mkdirAll(p.spale);
  if ((await fsx.readFile(p.gitignore)) === null) {
    await fsx.writeFile(p.gitignore, '*\n').catch(() => {});
  }
  await Promise.all([p.bin, p.ready].map((d) => fsx.mkdirAll(d)));
  await Promise.all([
    fsx.writeFile(joinPath(p.bin, 'sp-ready.cjs'), readyScript()),
    fsx.writeFile(joinPath(p.bin, 'sp-ready'), shWrapper('sp-ready')),
    fsx.writeFile(joinPath(p.bin, 'sp-ready.cmd'), cmdWrapper('sp-ready')),
    fsx.writeFile(joinPath(p.bin, 'sp-review.cjs'), reviewScript()),
    fsx.writeFile(joinPath(p.bin, 'sp-review'), shWrapper('sp-review')),
    fsx.writeFile(joinPath(p.bin, 'sp-review.cmd'), cmdWrapper('sp-review')),
  ]);
  await Promise.all([
    fsx.setExecutable(joinPath(p.bin, 'sp-ready')),
    fsx.setExecutable(joinPath(p.bin, 'sp-review')),
  ]);
  return p;
}

export async function writeRoundState(cwd: string, pairId: string, round: number): Promise<void> {
  const p = pairPaths(cwd, pairId);
  await fsx.writeFile(p.stateFile, `${JSON.stringify({ round })}\n`);
}

export interface WrittenPatch {
  path: string;
  truncated: boolean;
}

export async function writeRoundPatch(
  cwd: string,
  pairId: string,
  round: number,
  diffText: string,
  alreadyTruncated: boolean,
): Promise<WrittenPatch | null> {
  const p = pairPaths(cwd, pairId);
  let text = diffText;
  let truncated = alreadyTruncated;
  if (text.length > PAIR_MAX_PATCH_BYTES) {
    text = `${text.slice(0, PAIR_MAX_PATCH_BYTES)}\n[cut at ${Math.round(PAIR_MAX_PATCH_BYTES / 1024)} KB — the working tree holds the rest]\n`;
    truncated = true;
  }
  try {
    await fsx.mkdirAll(p.roundDir(round));
    await fsx.writeFile(p.patchFile(round), text);
    return { path: p.patchFile(round), truncated };
  } catch (e) {
    console.warn('[pair] Could not write the round patch:', e);
    return null;
  }
}

export interface VerdictFile {
  verdict: PairVerdict;
  note: string;
  timestamp: number;
}

export async function readVerdict(cwd: string, pairId: string, round: number): Promise<VerdictFile | null> {
  const p = pairPaths(cwd, pairId);
  const size = await fsx.fileSize(p.verdictFile(round));
  if (size !== null && size > PAIR_MAX_AGENT_FILE_BYTES) return null;
  const raw = await fsx.readJson<Record<string, unknown>>(p.verdictFile(round));
  if (!raw) return null;
  const verdict = raw.verdict;
  if (verdict !== 'approve' && verdict !== 'changes') return null;
  const ts = Number(raw.timestamp);
  return {
    verdict,
    note: typeof raw.note === 'string' ? raw.note : '',
    timestamp: Number.isFinite(ts) ? ts : Date.now(),
  };
}

export interface ReadySignal {
  summary: string;
  timestamp: number;
}

export async function consumeReadySignals(cwd: string, pairId: string): Promise<ReadySignal[]> {
  const p = pairPaths(cwd, pairId);
  const entries = (await fsx.listDir(p.ready)).filter((e) => !e.isDirectory && e.name.endsWith('.json'));
  const out: ReadySignal[] = [];
  for (const e of entries) {
    const full = joinPath(p.ready, e.name);
    if (e.size > PAIR_MAX_AGENT_FILE_BYTES) { await fsx.remove(full); continue; }
    const raw = await fsx.readJson<Record<string, unknown>>(full);
    if (!raw) continue;
    const ts = Number(raw.timestamp);
    out.push({
      summary: typeof raw.summary === 'string' ? raw.summary : '',
      timestamp: Number.isFinite(ts) ? ts : Date.now(),
    });
    await fsx.remove(full);
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}
