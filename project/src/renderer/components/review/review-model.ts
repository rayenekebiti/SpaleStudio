import type { PairRound, SpacePair } from '../../lib/pair/types';


export type VerdictWord = 'approved' | 'changes requested' | 'no verdict';

export type VerdictTone = 'success' | 'warning' | null;

export interface ReviewFileRow {
  path: string;
  word: string;
}

export interface ReviewRoundView {
  n: number;
  line: string;
  verdict: { word: VerdictWord; tone: VerdictTone } | null;
  verdictNote: string | null;
  files: ReviewFileRow[];
  moreFiles: number;
  patchPath: string | null;
  summary: string | null;
  mainResponse: string | null;
  noVerdict: boolean;
}

export interface ReviewModel {
  head: string;
  state: string;
  rounds: ReviewRoundView[];
}

export interface PairNames {
  main: string;
  reviewer: string;
}


export function clockOf(t: number): string {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function folderName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

export function roundLine(round: PairRound): string {
  const files = round.fileCount === 1 ? '1 file' : `${round.fileCount} files`;
  return `Round ${round.n} · ${clockOf(round.openedAt)} · ${files}`;
}

export function verdictOf(round: PairRound): ReviewRoundView['verdict'] {
  if (round.verdict === 'approve') return { word: 'approved', tone: 'success' };
  if (round.verdict === 'changes') return { word: 'changes requested', tone: 'warning' };
  if (round.noVerdict) return { word: 'no verdict', tone: null };
  return null;
}

export function headSentence(names: PairNames, cwd: string): string {
  const where = folderName(cwd);
  return where
    ? `${names.main} writes, ${names.reviewer} reads it back, in ${where}.`
    : `${names.main} writes, ${names.reviewer} reads it back.`;
}

export function stateSentence(pair: SpacePair, names: PairNames): string {
  const n = Math.max(1, pair.round);
  const sentence = ((): string => {
    switch (pair.status) {
      case 'idle':
        return 'The pair is not armed.';
      case 'working':
        return pair.round === 0
          ? `Waiting for ${names.main} to finish a first pass.`
          : `Waiting for ${names.main} to finish.`;
      case 'awaiting-review':
        return `The work is ready; the request is held until ${names.reviewer}'s terminal can take it.`;
      case 'reviewing':
        return `${names.reviewer} is reading round ${n}.`;
      case 'changes-requested':
        return `Changes requested — ${names.main} is on round ${n}'s findings.`;
      case 'approved':
        return `Approved in round ${n}. The loop is closed until you start another.`;
      case 'paused':
        return 'Paused — nothing is relayed until you resume.';
      case 'capped':
        return `Round ${pair.maxRounds} was the last this loop will relay; the pair stopped and is waiting for you.`;
      default:
        return '';
    }
  })();
  return sentence ? sentence.charAt(0).toUpperCase() + sentence.slice(1) : sentence;
}

export function absPath(cwd: string, rel: string): string {
  if (/^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(rel)) return rel;
  const sep = cwd.includes('\\') ? '\\' : '/';
  return `${cwd.replace(/[\\/]+$/, '')}${sep}${rel.replace(/[\\/]+/g, sep)}`;
}

export function armedBySentence(round: PairRound | undefined): string | null {
  if (!round?.readySource) return null;
  const by = round.readySource === 'hook'
    ? "the CLI's own Stop hook"
    : round.readySource === 'heuristic'
      ? 'the turn-end heuristic (this CLI reports no hooks)'
      : 'sp-ready';
  const via = round.deliveredVia === 'paste' ? '; the request went in by paste — the agent bus was off' : '';
  return `Round ${round.n} was armed by ${by}${via}.`;
}


export function buildRoundView(round: PairRound, next: PairRound | undefined): ReviewRoundView {
  const files = round.files.map((path, i) => ({
    path,
    word: round.changeWords?.[i] ?? 'changed',
  }));
  return {
    n: round.n,
    line: roundLine(round),
    verdict: verdictOf(round),
    verdictNote: round.verdictNote || null,
    files,
    moreFiles: Math.max(0, round.fileCount - files.length),
    patchPath: round.patchPath,
    summary: round.summary || null,
    mainResponse: next?.summary || null,
    noVerdict: round.noVerdict === true,
  };
}

export function buildReviewModel(pair: SpacePair, names: PairNames): ReviewModel {
  const ordered = [...pair.rounds].sort((a, b) => a.n - b.n);
  return {
    head: headSentence(names, pair.cwd),
    state: stateSentence(pair, names),
    rounds: ordered.map((r, i) => buildRoundView(r, ordered[i + 1])),
  };
}
