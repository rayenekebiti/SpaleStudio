export const CHECK_KINDS = ['test', 'typecheck', 'lint', 'build', 'check'] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

export const EVIDENCE_ID_PATTERN = /^[0-9a-f]{32}$/;
export const EVIDENCE_TAG_RE = /\bEVIDENCE:\s*([0-9a-f]{32})\b/g;
export const FINALIZED_TAG_RE = /\bFINALIZED:\s*([0-9a-f]{32})\b/g;

export interface WorktreeSnapshot {
  root: string;
  head: string;
  clean: boolean;
  treeHash: string;
}

export interface EvidenceRecord {
  version: 1;
  recordType: 'check';
  id: string;
  kind: CheckKind;
  command: string[];
  createdAt: string;
  root: string;
  head: string;
  clean: boolean;
  treeHash: string;
  exitCode: number;
  worktreeChanged: boolean;
}

export interface CiEvidence {
  sha: string;
  checkRuns: Array<{ name: string; conclusion: string }>;
}

export interface FinalizedRecord {
  version: 1;
  recordType: 'final';
  id: string;
  createdAt: string;
  evidence: string[];
  ciRequired: boolean;
  ci: CiEvidence | null;
  root: string;
  head: string;
  clean: boolean;
  treeHash: string;
}

export function isValidEvidenceId(value: string): boolean {
  return EVIDENCE_ID_PATTERN.test(value);
}

export function extractEvidenceIds(text: string | undefined | null): string[] {
  if (!text) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(EVIDENCE_TAG_RE)) {
    const id = match[1];
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function extractFinalizedIds(text: string | undefined | null): string[] {
  if (!text) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(FINALIZED_TAG_RE)) {
    const id = match[1];
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function validateEvidenceAgainstSnapshot(
  records: readonly EvidenceRecord[],
  current: WorktreeSnapshot,
  requiredHead?: string,
): string | null {
  if (!records.length) return 'At least one passing evidence record is required.';
  for (const rec of records) {
    if (rec.version !== 1 || rec.recordType !== 'check') {
      return `Evidence ${rec.id} has an invalid envelope.`;
    }
    if (rec.worktreeChanged) {
      return `Evidence ${rec.id} modified the worktree while running.`;
    }
    if (rec.exitCode !== 0) {
      return `Evidence ${rec.id} recorded non-zero exit code ${rec.exitCode}.`;
    }
    if (rec.root !== current.root) {
      return `Evidence ${rec.id} belongs to a different worktree.`;
    }
    if (rec.treeHash !== current.treeHash) {
      return `Evidence ${rec.id} is stale: files changed after the check ran.`;
    }
    if (requiredHead && rec.head !== requiredHead) {
      return `Evidence ${rec.id} ran on ${rec.head}, not required HEAD ${requiredHead}.`;
    }
  }
  return null;
}

export function validateFinalAgainstSnapshot(
  finalRecord: FinalizedRecord,
  checks: readonly EvidenceRecord[],
  current: WorktreeSnapshot,
  requireCi = false,
): string | null {
  if (finalRecord.version !== 1 || finalRecord.recordType !== 'final') {
    return `Record ${finalRecord.id} is not a finalization record.`;
  }
  if (finalRecord.root !== current.root || finalRecord.treeHash !== current.treeHash) {
    return `Finalization ${finalRecord.id} is stale or belongs to another worktree.`;
  }
  const checkErr = validateEvidenceAgainstSnapshot(
    checks,
    current,
    requireCi ? current.head : undefined,
  );
  if (checkErr) return checkErr;
  if (requireCi) {
    if (!finalRecord.ciRequired || !finalRecord.ci) {
      return 'CI acceptance requires finalization with --require-ci.';
    }
    if (!current.clean || finalRecord.head !== current.head || finalRecord.ci.sha !== current.head) {
      return 'CI evidence is not bound to clean current HEAD.';
    }
  }
  return null;
}
