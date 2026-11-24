import type { AgentFocusTarget } from '../swarm/agent-focus';
import type { PresenceMark } from '../../stores/presence-store';
import type { GitFileDiff } from '../../../shared/types';
import { samePath } from './ingest';
import { diffRange } from './cursor';

export function terminalOwnsFocus(mark: PresenceMark | undefined, target: AgentFocusTarget | null): boolean {
  if (!target) return false;
  if (!mark || mark.kind === 'folder' || mark.kind === 'gone') return true;
  if (samePath(mark.path, target.path) && target.writing && !target.column && !target.excerpt) return false;
  if (samePath(mark.path, target.path) && target.at > 0 && target.source === 'tool' && target.line
    && mark.source === 'watch' && !mark.anchor && !mark.edit && mark.at - target.at <= 2_000) return true;
  return target.at > mark.at;
}

export function locationOffset(text: string, line?: number, column?: number): number | null {
  if (!Number.isSafeInteger(line) || line! < 1) return null;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const row = Math.min(line! - 1, lines.length - 1);
  let offset = 0;
  for (let i = 0; i < row; i++) offset += lines[i].length + 1;
  const col = Number.isSafeInteger(column) && column! > 0 ? column! - 1 : 0;
  return offset + Math.min(col, lines[row].length);
}

export function toolLocationOffset(text: string, target: AgentFocusTarget): number | null {
  const normalized = text.replace(/\r\n?/g, '\n');
  const excerpt = target.excerpt;
  const match = excerpt ? normalized.indexOf(excerpt) : -1;
  if (match >= 0 && normalized.indexOf(excerpt!, match + 1) < 0) return match + excerpt!.length;
  if (target.writing && !target.column) return null;
  return locationOffset(text, target.line, target.column);
}

export function editorOffset(text: string, offset: number): number {
  return text.slice(0, Math.max(0, Math.min(text.length, offset))).replace(/\r\n?/g, '\n').length;
}

export function targetOnFile(target: AgentFocusTarget | null, file: string | null): boolean {
  return !!target && !!file && samePath(target.path, file);
}

export function gitDiffOffset(text: string, diff: GitFileDiff | null | undefined): number | null {
  if (!diff || diff.blocked || diff.redacted) return null;
  const rows = text.replace(/\r\n?/g, '\n').split('\n');
  const starts: number[] = [];
  let offset = 0;
  for (const row of rows) { starts.push(offset); offset += row.length + 1; }
  let result: number | null = null;
  for (const hunk of diff.hunks) {
    let removed: string[] = [], added: string[] = [];
    let firstRow = -1;
    const flush = () => {
      if (added.length) {
        const after = added.join('\n');
        const change = diffRange(removed.join('\n'), after);
        if (change) result = starts[firstRow] + change.to;
        else if (!removed.length) result = starts[firstRow] + after.length;
      }
      removed = []; added = []; firstRow = -1;
    };
    for (const line of hunk.lines) {
      if (line.type === 'context') { flush(); continue; }
      const content = line.content.replace(/\r$/, '');
      if (line.type === 'remove') { removed.push(content); continue; }
      const row = (line.newLineNumber ?? 0) - 1;
      if (!Number.isSafeInteger(row) || row < 0 || row >= rows.length || rows[row] !== content) return null;
      if (firstRow < 0) firstRow = row;
      if (row !== firstRow + added.length) return null;
      added.push(content);
    }
    flush();
  }
  return result === 0 ? null : result;
}

export function firstSaveOffset(text: string, target: AgentFocusTarget | null, diff?: GitFileDiff | null): number | null {
  if (target?.source === 'tool') {
    const pos = toolLocationOffset(text, target);
    if (pos !== null) return pos;
    const rows = text.replace(/\r\n?/g, '\n').split('\n');
    const row = (target.line ?? 0) - 1;
    if (rows.length > 1 && Number.isSafeInteger(row) && row >= 0 && row < rows.length) {
      const end = locationOffset(text, row + 1, rows[row].length + 1);
      if (end !== 0) return end;
    }
  }
  return gitDiffOffset(text, diff);
}
