import type { SwarmBranchOutcome } from '../../../shared/types';
import type { SwarmAgent, SwarmMerge, SwarmMergeState, SwarmRecord, SwarmRole } from './types';

export const INTEGRATION_BRANCH = 'spale/integration';
const WRITERS = new Set<SwarmRole>(['builder', 'custom']);
const READERS = new Set<SwarmRole>(['reviewer', 'verifier', 'scout']);
const KEPT_MERGES = 60;
const FILES_SHOWN = 8;
const OUTPUT_SHOWN = 1500;

export function writesOnOwnBranch(s: Pick<SwarmRecord, 'ownBranches'>, a: Pick<SwarmAgent, 'role' | 'wslPlanId'>): boolean {
  return !!s.ownBranches && WRITERS.has(a.role) && !a.wslPlanId;
}

export function usesBranches(s: Pick<SwarmRecord, 'ownBranches' | 'agents'>): boolean {
  return !!s.ownBranches || s.agents.some(a => !!a.branch);
}

export function mergesBranches(s: Pick<SwarmRecord, 'agents'>, a: Pick<SwarmAgent, 'role'>): boolean {
  if (a.role === 'coordinator') return true;
  return !s.agents.some(x => x.role === 'coordinator') && a.role === 'reviewer';
}

export function agentNamed(s: Pick<SwarmRecord, 'agents'>, name: string): SwarmAgent | undefined {
  const wanted = name.trim().replace(/^@/, '').toLowerCase();
  return s.agents.find(a => a.label.toLowerCase() === wanted) ?? s.agents.find(a => a.branch?.name.toLowerCase() === wanted);
}

export function keepMerge(list: readonly SwarmMerge[] | undefined, entry: SwarmMerge): SwarmMerge[] {
  return [...(list ?? []), entry].slice(-KEPT_MERGES);
}

export function lastMergeOf(s: Pick<SwarmRecord, 'merges'>, branch: string): SwarmMerge | undefined {
  return [...(s.merges ?? [])].reverse().find(m => m.branch === branch);
}

function fileList(files: readonly string[] | undefined): string {
  const list = files ?? [];
  if (!list.length) return '';
  const shown = list.slice(0, FILES_SHOWN).map(f => `\`${f}\``).join(', ');
  return list.length > FILES_SHOWN ? `${shown} and ${list.length - FILES_SHOWN} more` : shown;
}

function lastLines(output: string | undefined): string {
  const text = (output ?? '').trim();
  if (!text) return '';
  const cut = text.length > OUTPUT_SHOWN ? text.slice(-OUTPUT_SHOWN) : text;
  return `\n\nThe end of the checks' output:\n\`\`\`\n${cut.replace(/```/g, '`​``')}\n\`\`\``;
}

export function mergeState(out: SwarmBranchOutcome): SwarmMergeState {
  if (!out.ok) return 'error';
  const state = out.state;
  return state === 'merged' || state === 'nothing' || state === 'conflict' || state === 'checks_failed' || state === 'missing' ? state : 'error';
}

export function mergeReport(label: string, branch: string, out: SwarmBranchOutcome): { line: string; mail: string } {
  const sendBack = `Send it back to ${label}: it runs \`git merge ${INTEGRATION_BRANCH}\` in its copy, fixes it, commits and reports again. Then merge it again.`;
  switch (mergeState(out)) {
    case 'merged': {
      const files = fileList(out.files);
      const checks = out.checked ? 'and the checks passed' : 'with no checks run, because no check command is set in the Git tab';
      const line = `**${label}'s work is merged** into \`${INTEGRATION_BRANCH}\` ${checks}.${files ? ` Files: ${files}.` : ''}`;
      return { line, mail: `${line} The Operator takes the merged work over from the Swarm's Git tab; do not merge it into their branch yourself.` };
    }
    case 'nothing':
      return { line: `**${label}'s branch had nothing new to merge.** ${out.message ?? ''}`.trim(), mail: `**Nothing was merged from \`${branch}\`.** ${out.message ?? ''} Ask ${label} to commit its work in its copy, then merge again.`.trim() };
    case 'conflict': {
      const files = fileList(out.files);
      const line = `**${label}'s work was not merged: it conflicts with work merged before it**${files ? ` in ${files}` : ''}.`;
      return { line, mail: `${line} Nothing changed in \`${INTEGRATION_BRANCH}\`. ${sendBack}` };
    }
    case 'checks_failed': {
      const line = `**${label}'s work was not merged: ${out.timedOut ? 'the checks did not finish in 20 minutes' : 'the checks failed'}**, so the merge was taken out again.`;
      return { line, mail: `${line} ${sendBack}${lastLines(out.output)}` };
    }
    case 'missing':
      return { line: `**${label}'s branch \`${branch}\` is gone.**`, mail: `**\`${branch}\` does not exist any more**, so nothing was merged.` };
    default: {
      const why = out.message || out.error || 'the merge could not be run';
      return { line: `**${label}'s work could not be merged:** ${why}`, mail: `**\`${branch}\` could not be merged:** ${why}` };
    }
  }
}

function ownCopyText(a: SwarmAgent, rootPath: string): string {
  const b = a.branch!;
  return `## Your own copy of the project

You work in your own copy at \`${b.path}\`, on the branch \`${b.name}\`, and your terminal starts there. The project folder \`${rootPath}\` belongs to the Operator: do not change files in it.
- The copy holds what was committed when it was made. Changes that were not committed then are not in it, and neither are files git does not track, such as installed dependencies or \`.env\`. Install what you need in the copy.
- Commit your work on \`${b.name}\` before you hand over: \`git add -A\` then \`git commit -m "<what changed>"\`. Work that is not committed cannot be merged.
- Name your branch and your copy's folder in your completion mail, so others can read the work.
- Leave every other branch alone and never merge into one: SpaleStudio does the merging. If you are told your branch conflicts or failed the checks, run \`git merge ${INTEGRATION_BRANCH}\` in your copy, fix it, commit, and report again.`;
}

function mergerText(): string {
  return `## Builders work on their own branches

Each Builder works in its own copy of the project, on its own branch (\`spale/<name>\`). You and the roles that only read stay in the project folder. Nothing a Builder writes reaches the project until it is merged.
- When a Builder's task is finished, and reviewed where there is review, merge it: \`sp-swarm merge --agent "<Builder>"\`. SpaleStudio merges the branch into \`${INTEGRATION_BRANCH}\` in a copy of its own, runs the project's checks, takes the merge out again if they fail, and mails you how it ended. You need not wait for it.
- If it conflicts or the checks fail, nothing was merged. Send it back to that Builder: it runs \`git merge ${INTEGRATION_BRANCH}\` in its copy, fixes it, commits and reports again. Then merge again.
- Branches do not make overlapping edits safe: tasks that touch the same files still go to one Builder or run in sequence.
- To read a Builder's work: \`git diff ${INTEGRATION_BRANCH}...spale/<name>\` in the project folder, or \`git diff HEAD...spale/<name>\` while nothing is merged yet.
- Never merge into the Operator's branch and never switch branches in the project folder. The Operator takes the merged work over from the Swarm's Git tab. Close the mission only once the work it depends on is merged.`;
}

function readerText(): string {
  return `## Builders work on their own branches

Each Builder works in its own copy on its own branch (\`spale/<name>\`), so its work is not in the project folder until it is merged. Read it in the copy's folder that its completion mail names, or with \`git diff HEAD...spale/<name>\` in the project folder (\`git diff ${INTEGRATION_BRANCH}...spale/<name>\` once anything is merged). Run checks in that copy. Do not change files in a Builder's copy and do not merge.`;
}

export function branchBrief(s: SwarmRecord, a: SwarmAgent): string {
  if (a.branch) return ownCopyText(a, s.rootPath);
  if (!usesBranches(s)) return '';
  if (mergesBranches(s, a)) return mergerText();
  if (READERS.has(a.role)) return readerText();
  return '';
}

export function sharedFolderLine(label: string, reason: string): string {
  return `**${label} works in the project folder, not on a branch of its own:** ${reason.replace(/\.$/, '')}. Let only one agent at a time change files there.`;
}
