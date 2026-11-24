import { strict as assert } from 'node:assert';
import { editorOffset, firstSaveOffset, gitDiffOffset, locationOffset, toolLocationOffset, targetOnFile, terminalOwnsFocus } from '../src/renderer/lib/presence/follow-target';
import type { AgentFocusTarget } from '../src/renderer/lib/swarm/agent-focus';
import type { PresenceMark } from '../src/renderer/stores/presence-store';
import type { GitFileDiff, GitDiffHunk, GitDiffLine } from '../src/shared/types';

let checks = 0;
check('Cline one-line edits follow the changed phrase, not column one', () => {
  const text = 'earlier words '.repeat(100) + 'propulsion console found a leak in the hull' + ' later words'.repeat(100);
  const target: AgentFocusTarget = { path: 'test7.txt', at: 100, source: 'tool', writing: true, line: 1, excerpt: 'propulsion console found a leak' };
  assert.equal(toolLocationOffset(text, target), text.indexOf(target.excerpt!) + target.excerpt!.length);
  assert.equal(toolLocationOffset(text, { ...target, excerpt: undefined }), null);
  assert.equal(toolLocationOffset(text, { ...target, excerpt: 'later words' }), null);
});

check('save anchors and tool coordinates agree across Windows line breaks', () => {
  const text = 'one\r\ntwo\r\nthree';
  assert.equal(editorOffset(text, text.indexOf('three') + 2), locationOffset(text, 3, 3));
  assert.equal(editorOffset(text, text.length), text.replace(/\r\n/g, '\n').length);
});
function check(name: string, run: () => void): void {
  run();
  checks++;
  console.log(`ok   ${name}`);
}

check('one-based coordinates start at the requested character', () => {
  assert.equal(locationOffset('first\nsecond\nlast', 2, 3), 8);
  assert.equal(locationOffset('first\nsecond\nlast', 3), 13);
  assert.equal(locationOffset('', 1, 1), 0);
});

check('Windows and mixed line endings resolve in CodeMirror normalized text', () => {
  const text = 'first\r\nsecond\rlast\n';
  assert.equal(locationOffset(text, 2, 3), 8);
  assert.equal(locationOffset(text, 3, 2), 14);
  assert.equal(locationOffset(text, 4, 1), 18);
});

check('locations deep in a long file are not limited to the initial viewport', () => {
  const before = Array.from({ length: 1_199 }, (_, i) => `source line ${i + 1}`).join('\r\n');
  const text = `${before}\r\nTARGET character\r\nfinal line`;
  const normalized = text.replace(/\r\n/g, '\n');
  assert.equal(locationOffset(text, 1_200, 8), normalized.indexOf('character'));
  assert.equal(locationOffset(text, 1_201, 1), normalized.indexOf('final line'));
});

check('coordinates past a shortened document clamp to its last line and column', () => {
  assert.equal(locationOffset('first\nend', 5_000, 2), 7);
  assert.equal(locationOffset('first\nend', 5_000, 5_000), 9);
  assert.equal(locationOffset('first\nend', 1, 5_000), 5);
  assert.equal(locationOffset('first\n', 5_000, 5_000), 6);
  assert.equal(locationOffset('', 5_000, 5_000), 0);
});

check('Unicode uses editor UTF-16 offsets across lines and astral characters', () => {
  const text = '😀é\r\nA🚀B\r\nкрај';
  assert.equal(locationOffset(text, 2, 4), 7);
  assert.equal(locationOffset(text, 3, 2), 10);
  assert.equal(locationOffset(text, 2, 100), 8);
});

check('a filename without a valid line never invents a cursor position', () => {
  for (const line of [undefined, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(locationOffset('some\ntext', line, 3), null, `invalid line ${line}`);
  }
});

check('a known line without a valid column starts at that line', () => {
  for (const column of [undefined, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(locationOffset('first\nsecond', 2, column), 6, `invalid column ${column}`);
  }
});

const mark: PresenceMark = {
  agentId: 'builder', path: 'D:\\project\\earlier.ts', at: 10_000,
  kind: 'edit', source: 'hook', fidelity: 'exact', confidence: 'certain',
  label: 'Builder', accent: 'blue', anchor: { from: 10, to: 20 },
};
const target: AgentFocusTarget = { path: 'D:\\project\\current.ts', at: 10_001, line: 42, column: 3, source: 'tool' };

check('a new read switches away from an older edit in another file', () => {
  assert.equal(terminalOwnsFocus(mark, target), true);
  assert.equal(targetOnFile(target, mark.path), false);
});

check('a new location in the same file also takes over from the previous edit', () => {
  assert.equal(terminalOwnsFocus(mark, { ...target, path: mark.path }), true);
});

check('a newer save wins over an older tool target; equal timestamps keep the save', () => {
  assert.equal(terminalOwnsFocus({ ...mark, at: target.at + 1 }, target), false);
  assert.equal(terminalOwnsFocus({ ...mark, at: target.at }, target), false);
});

check('un-timestamped scrollback can seed focus but cannot override a live save', () => {
  const seed = { ...target, at: 0 };
  assert.equal(terminalOwnsFocus(undefined, seed), true);
  assert.equal(terminalOwnsFocus(mark, seed), false);
});

check('a watcher confirming the current tool keeps its reported row but not a stale one', () => {
  const watch = { ...mark, path: target.path, source: 'watch' as const, anchor: undefined, at: target.at + 300 };
  assert.equal(terminalOwnsFocus(watch, target), true);
  assert.equal(terminalOwnsFocus({ ...watch, at: target.at + 3_000 }, target), false);
  assert.equal(terminalOwnsFocus({ ...watch, anchor: { from: 10, to: 20 } }, target), false);
});

check('folder and deleted-file marks cannot prevent following a known file', () => {
  assert.equal(terminalOwnsFocus({ ...mark, kind: 'folder', at: target.at + 1 }, target), true);
  assert.equal(terminalOwnsFocus({ ...mark, kind: 'gone', at: target.at + 1 }, target), true);
  assert.equal(terminalOwnsFocus(undefined, null), false);
  assert.equal(terminalOwnsFocus(mark, null), false);
});

check('a target belongs only to its open file, with normalized Windows paths', () => {
  assert.equal(targetOnFile(target, 'd:/PROJECT/current.ts'), true);
  assert.equal(targetOnFile(target, 'D:\\project\\current.ts.backup'), false);
  assert.equal(targetOnFile(target, 'D:\\other\\current.ts'), false);
  assert.equal(targetOnFile(target, null), false);
  assert.equal(targetOnFile(null, target.path), false);
});

const added = (newLineNumber: number, content: string): GitDiffLine => ({ type: 'add', newLineNumber, content });
const removed = (content: string): GitDiffLine => ({ type: 'remove', content });
const context = (newLineNumber: number, content: string): GitDiffLine => ({ type: 'context', newLineNumber, content });
const hunk = (...lines: GitDiffLine[]): GitDiffHunk => ({ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, lines });
const fileDiff = (...hunks: GitDiffHunk[]): GitFileDiff => ({ path: 'file.ts', additions: 1, deletions: 1, hunks });

check('the Git fallback lands at the last addition, before trailing context', () => {
  const text = 'first\nnew second\ncontext\nnew fourth\nlast';
  const diff = fileDiff(hunk(removed('second'), added(2, 'new second'), context(3, 'context')),
    hunk(removed('fourth'), added(4, 'new fourth'), context(5, 'last')));
  assert.equal(gitDiffOffset(text, diff), text.indexOf('new fourth') + 'new '.length);
  assert.equal(gitDiffOffset(text, fileDiff(hunk(added(2, 'new second'), context(3, 'context'), added(4, 'new fourth')))), text.indexOf('\nlast'));
});

check('Git replacement trimming locates a changed phrase inside a long single line', () => {
  const prefix = 'unchanged prefix '.repeat(100), suffix = ' unchanged suffix'.repeat(100);
  const before = prefix + 'old motor' + suffix;
  const after = prefix + 'new propulsion console' + suffix;
  const diff = fileDiff(hunk(removed(before), added(1, after)));
  assert.equal(gitDiffOffset(after, diff), prefix.length + 'new propulsion console'.length);
  assert.equal(firstSaveOffset(after, { path: 'file.ts', source: 'tool', at: 1, writing: true, line: 1 }, diff), prefix.length + 'new propulsion console'.length);
});

check('Git hunk offsets use UTF-16 and normalize Windows line endings once', () => {
  const text = '😀 first\r\nold prefix NEW suffix\r\nlast';
  const diff = fileDiff(hunk(context(1, '😀 first'), removed('old prefix OLD suffix\r'), added(2, 'old prefix NEW suffix\r'), context(3, 'last')));
  assert.equal(gitDiffOffset(text, diff), text.replace(/\r\n/g, '\n').indexOf('NEW') + 3);
  const multiline = 'start\r\nnew row\r\nlast changed row\r\nend';
  assert.equal(gitDiffOffset(multiline, fileDiff(hunk(added(2, 'new row'), added(3, 'last changed row')))), multiline.replace(/\r\n/g, '\n').indexOf('\nend'));
});

check('Git deletion-only, missing and unchanged diffs do not invent a location', () => {
  for (const diff of [null, undefined, fileDiff(), fileDiff(hunk(removed('gone'))), fileDiff(hunk(removed('same'), added(1, 'same')))]) {
    assert.equal(gitDiffOffset('same', diff), null);
  }
  assert.equal(gitDiffOffset('added', fileDiff(hunk(added(1, 'added')))), 5);
  assert.equal(gitDiffOffset('one\n\ntwo', fileDiff(hunk(added(2, '')))), 4);
  assert.equal(gitDiffOffset('', fileDiff(hunk(added(1, '')))), null);
});

check('stale or incomplete Git rows cannot place a caret in the wrong buffer', () => {
  const text = 'first\nsecond';
  assert.equal(gitDiffOffset(text, fileDiff(hunk(added(2, 'a different version')))), null);
  for (const row of [0, -1, 1.5, NaN, Infinity, 3]) assert.equal(gitDiffOffset(text, fileDiff(hunk(added(row, 'second')))), null);
  assert.equal(gitDiffOffset(text, fileDiff(hunk({ type: 'add', content: 'second' }))), null);
  assert.equal(gitDiffOffset(text, fileDiff(hunk(added(1, 'first')), hunk(added(2, 'stale')))), null);
  assert.equal(gitDiffOffset(text, fileDiff(hunk(added(2, 'second'), added(1, 'first')))), null);
});

check('withheld or redacted Git diffs supply no location', () => {
  const diff = fileDiff(hunk(added(1, 'text')));
  assert.equal(gitDiffOffset('text', { ...diff, blocked: true }), null);
  assert.equal(gitDiffOffset('text', { ...diff, redacted: true }), null);
});

check('a first save prefers a terminal excerpt or reported multiline row over Git', () => {
  const text = 'first\nterminal phrase\nGit addition';
  const diff = fileDiff(hunk(added(3, 'Git addition')));
  const terminal: AgentFocusTarget = { path: 'file.ts', at: 1, source: 'tool', writing: true, line: 2, excerpt: 'terminal phrase' };
  assert.equal(firstSaveOffset(text, terminal, diff), text.indexOf('\nGit'));
  assert.equal(firstSaveOffset(text, { ...terminal, excerpt: undefined }, diff), text.indexOf('\nGit'));
  assert.equal(firstSaveOffset(text, { ...terminal, excerpt: undefined, column: 4 }, diff), text.indexOf('terminal') + 3);
  assert.equal(firstSaveOffset(text, { ...terminal, source: 'mention' }, diff), text.length);
  assert.equal(firstSaveOffset(text, null, diff), text.length);
  assert.equal(firstSaveOffset(text, null), null);
});

console.log(`\nAll ${checks} focus-target checks passed.`);
