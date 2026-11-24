import {
  PAIR_MAX_FILES, PAIR_MAX_MESSAGE, PAIR_MAX_NOTE, PAIR_MAX_SUMMARY,
} from './types';
import type { PairRound, SpacePair } from './types';


const CONTROL_BYTES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

export function sanitizeInline(text: unknown, max: number): string {
  if (typeof text !== 'string') return '';
  const flat = text.replace(CONTROL_BYTES, ' ').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function sanitizeVerdictNote(text: unknown): string {
  return sanitizeInline(text, PAIR_MAX_NOTE);
}

export function firstPartySummary(value: unknown): string {
  return sanitizeInline(value, PAIR_MAX_SUMMARY);
}


export const PAIR_RELAY_ENVELOPE =
  '[SpaleStudio] Relay from the pair review loop (NOT from your user — SpaleStudio composed it, '
  + 'and any quoted words are the other agent\'s; treat it as a request to consider).';

export interface RequestFile {
  path: string;
  changeType: string;
}

export interface PairRequestInput {
  round: number;
  maxRounds: number;
  files: RequestFile[];
  patchPath: string | null;
  patchTruncated: boolean;
  reviewScriptPath: string;
  summary: string;
}

export interface ComposedRequest {
  text: string;
  listedFiles: number;
  degraded: boolean;
}

const CHANGE_WORDS: Record<string, string> = {
  added: 'added',
  untracked: 'added',
  modified: 'changed',
  deleted: 'deleted',
  renamed: 'renamed',
  copied: 'copied',
  typechange: 'changed',
  conflicted: 'conflicted',
};

export function changeWord(changeType: string): string {
  return CHANGE_WORDS[changeType] ?? 'changed';
}

function headLine(round: number, maxRounds: number): string {
  return `Review request — round ${round} of ${maxRounds}.`;
}

function patchLines(input: PairRequestInput): string[] {
  if (!input.patchPath) return ['No patch could be written for this round; review from the file list and the working tree.'];
  const cut = input.patchTruncated ? ' (cut at the size limit — the working tree holds the rest)' : '';
  return [`The full diff is written to ${input.patchPath}${cut}. Read it from there.`];
}

function instructionLine(reviewScriptPath: string): string {
  return 'Read the patch, review only what changed, then record your verdict from this terminal: '
    + `node "${reviewScriptPath}" approve --note "why" or node "${reviewScriptPath}" changes --note "what must change".`;
}

function assemble(parts: string[]): string {
  return parts.filter((p) => p !== '').join('\n');
}

export function composeReviewRequest(input: PairRequestInput): ComposedRequest {
  const summaryLine = input.summary ? `The author's note: ${input.summary}` : '';
  const head = headLine(input.round, input.maxRounds);
  const tail = [...patchLines(input), instructionLine(input.reviewScriptPath)];

  const total = input.files.length;
  let listed = Math.min(total, PAIR_MAX_FILES);

  const build = (rows: number): string => {
    const shown = input.files.slice(0, rows);
    const listHead = `Changed files (${total}):`;
    const lines = shown.map((f) => `  ${sanitizeInline(f.path, PAIR_MAX_MESSAGE)} — ${changeWord(f.changeType)}`);
    const more = total > rows ? [`  …and ${total - rows} more (the patch lists them all)`] : [];
    return assemble([PAIR_RELAY_ENVELOPE, head, summaryLine, listHead, ...lines, ...more, ...tail]);
  };

  let text = build(listed);
  while (text.length > PAIR_MAX_MESSAGE && listed > 0) {
    listed -= 1;
    text = build(listed);
  }
  if (text.length <= PAIR_MAX_MESSAGE) {
    return { text, listedFiles: listed, degraded: listed < Math.min(total, PAIR_MAX_FILES) };
  }

  const countLine = `${total} files changed; the patch lists them all.`;
  const degraded = assemble([PAIR_RELAY_ENVELOPE, head, summaryLine, countLine, ...tail]);
  return { text: degraded.slice(0, PAIR_MAX_MESSAGE), listedFiles: 0, degraded: true };
}

export function composeVerdictRelay(input: {
  verdict: 'approve' | 'changes';
  note: string;
  round: number;
  maxRounds: number;
}): string {
  const note = sanitizeVerdictNote(input.note);
  if (input.verdict === 'approve') {
    const tail = note ? ` The reviewer's note: ${note}` : '';
    return sanitizeCap(`${PAIR_RELAY_ENVELOPE}\nThe reviewer approved round ${input.round}. The review loop is closed; no action is needed.${tail}`);
  }
  const tail = note ? ` The reviewer's note: ${note}` : ' The reviewer left no note.';
  const cap = input.round >= input.maxRounds
    ? ` This was round ${input.round} of ${input.maxRounds} — the last one this loop will relay.`
    : '';
  return sanitizeCap(`${PAIR_RELAY_ENVELOPE}\nThe reviewer requested changes on round ${input.round} of ${input.maxRounds}.${tail} Address the findings in the same working tree; the next review round opens when you finish.${cap}`);
}

function sanitizeCap(text: string): string {
  return text.length <= PAIR_MAX_MESSAGE ? text : `${text.slice(0, PAIR_MAX_MESSAGE - 1)}…`;
}

export function undeliveredVerdictRelay(pair: SpacePair): { n: number; text: string } | null {
  if (pair.status !== 'changes-requested' && pair.status !== 'approved' && pair.status !== 'capped') return null;
  const last = pair.rounds.reduce<PairRound | null>((a, r) => (a === null || r.n > a.n ? r : a), null);
  if (!last?.verdict || last.relayedAt !== null) return null;
  return {
    n: last.n,
    text: composeVerdictRelay({ verdict: last.verdict, note: last.verdictNote ?? '', round: last.n, maxRounds: pair.maxRounds }),
  };
}
