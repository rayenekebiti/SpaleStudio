import type { SwarmTaskNote } from './types';
import { SYSTEM_LABEL } from './types';
import { joinPath, safeLabelName, sepOf, swarmDir } from './scope';
import { PAIR_MAX_PATCH_BYTES } from '../pair/types';
import * as fsx from './fs';

export const PAIR_REVIEW_MAX_ROUNDS = 2;

export const PAIR_REVIEW_STOP_ROUND = PAIR_REVIEW_MAX_ROUNDS + 1;

const ROUND_NOTE_RE = /^Review round (\d+)\b/;

export function countReviewRounds(notes: readonly SwarmTaskNote[] | null | undefined): number {
  if (!Array.isArray(notes)) return 0;
  let max = 0;
  for (const n of notes) {
    if (n.agentLabel !== SYSTEM_LABEL) continue;
    const m = ROUND_NOTE_RE.exec(n.text);
    if (!m) continue;
    const v = Number(m[1]);
    if (Number.isFinite(v) && v > max) max = v;
  }
  return max;
}

export function newestRoundNoteAt(notes: readonly SwarmTaskNote[] | null | undefined): number | null {
  if (!Array.isArray(notes)) return null;
  let at: number | null = null;
  for (const n of notes) {
    if (n.agentLabel !== SYSTEM_LABEL) continue;
    if (!ROUND_NOTE_RE.test(n.text)) continue;
    if (at === null || n.timestamp > at) at = n.timestamp;
  }
  return at;
}

export function reviewPatchRelPath(root: string, scopeId: string, taskId: string, round: number): string {
  const sep = sepOf(root);
  return ['.spalecontest', 'swarms', scopeId, 'review', `${safeLabelName(taskId)}-${round}.patch`].join(sep);
}

export function reviewPatchAbsPath(root: string, scopeId: string, taskId: string, round: number): string {
  return joinPath(swarmDir(root, scopeId), 'review', `${safeLabelName(taskId)}-${round}.patch`);
}

export function reviewRoundNoteText(round: number, patchRelPath: string): string {
  return `Review round ${round} of ${PAIR_REVIEW_MAX_ROUNDS} — patch: ${patchRelPath}`;
}

export function reviewRequestMailBody(input: {
  taskTitle: string;
  taskId: string;
  round: number;
  patchRelPath: string;
}): string {
  const { taskTitle, taskId, round, patchRelPath } = input;
  return [
    `**Review requested: ${taskTitle}** (round ${round} of ${PAIR_REVIEW_MAX_ROUNDS})`,
    `The round's full patch is written to ${patchRelPath} — read it from there and review only what changed, against the task's acceptance criteria.`,
    `Then move the task yourself: \`sp-swarm task update --id ${taskId} --status building --note "..."\` with your findings, or \`sp-swarm task update --id ${taskId} --status done --note "approved: ..."\`.`,
  ].join('\n');
}

export function reviewCapChatLine(taskTitle: string): string {
  return `"${taskTitle}" has been sent to review ${PAIR_REVIEW_STOP_ROUND} times without an approval, so SpaleStudio stopped relaying the round. Step in: settle the disagreement, then move the task yourself or message the pair.`;
}

export function pairTaskReviewLine(task: { status: string; notes: SwarmTaskNote[] }): string | null {
  if (task.status !== 'review') return null;
  const round = countReviewRounds(task.notes);
  return round >= 1 ? `round ${round} of ${PAIR_REVIEW_MAX_ROUNDS}` : null;
}

export interface WrittenReviewPatch {
  path: string;
  relPath: string;
  truncated: boolean;
}

export async function writePairReviewPatch(
  root: string,
  scopeId: string,
  taskId: string,
  round: number,
  diffText: string,
  alreadyTruncated: boolean,
): Promise<WrittenReviewPatch | null> {
  let text = diffText;
  let truncated = alreadyTruncated;
  if (text.length > PAIR_MAX_PATCH_BYTES) {
    text = `${text.slice(0, PAIR_MAX_PATCH_BYTES)}\n[cut at ${Math.round(PAIR_MAX_PATCH_BYTES / 1024)} KB — the working tree holds the rest]\n`;
    truncated = true;
  }
  const abs = reviewPatchAbsPath(root, scopeId, taskId, round);
  try {
    await fsx.mkdirAll(joinPath(swarmDir(root, scopeId), 'review'));
    await fsx.writeFile(abs, text);
    return { path: abs, relPath: reviewPatchRelPath(root, scopeId, taskId, round), truncated };
  } catch (e) {
    console.warn('[swarm] Could not write the pair review patch:', e);
    return null;
  }
}
