// A line typed in a terminal is kept as a command (the history, its counters) only when it was one. What a person
// types to a program reading a secret is not: ssh's and sudo's password, a key's passphrase, a one-time code, a
// token. A shell shows every key as it is typed; such a program shows nothing, or one mark for each key. So a
// line the terminal did not show where it was typed is never kept, whatever asked for it and in whatever language;
// and neither is a line typed after a question that asks for a secret in so many words, shown or not.

/** The part of xterm's terminal this needs. */
export interface TypedOn {
  buffer: { active: {
    baseY: number; cursorY: number; cursorX: number;
    getLine(y: number): { translateToString(trimRight?: boolean, start?: number, end?: number): string; isWrapped: boolean } | undefined;
  } };
}

/** Where the cursor stood when the person began typing a line. */
export interface LineStart { row: number; col: number }

export function cursorPlace(term: TypedOn): LineStart {
  const buffer = term.buffer.active;
  return { row: buffer.baseY + buffer.cursorY, col: buffer.cursorX };
}

/**
 * What the terminal shows from the place a line was begun to the end of that line (with the rows it wrapped
 * onto), and what stands before that place. It reads the same while the line is being typed and after its
 * Enter. Null when that row is gone.
 */
export function lineShown(term: TypedOn, start: LineStart): { before: string; shown: string } | null {
  const buffer = term.buffer.active;
  const line = start.row >= 0 ? buffer.getLine(start.row) : undefined;
  if (!line) return null;
  let before = line.translateToString(false, 0, start.col);
  for (let row = start.row, rows = 0; rows < 4 && row > 0 && buffer.getLine(row)?.isWrapped; rows++) {
    row--;
    before = (buffer.getLine(row)?.translateToString(false) ?? '') + before;
  }
  let shown = line.translateToString(false, start.col);
  for (let row = start.row + 1, rows = 0; rows < 12 && buffer.getLine(row)?.isWrapped; row++, rows++) {
    shown += buffer.getLine(row)?.translateToString(false) ?? '';
  }
  return { before, shown: shown.trimEnd() };
}

const SECRET = /(?:pass(?:word|phrase|code)|\bpin\b|verification code|one[- ]time|\botp\b|\btoken\b|\bsecret\b|api[ _-]?key|\b2fa\b|two[- ]factor|authenticat\w* code)[^\r\n]{0,120}[:?]$/i;

/** Whether what stands before a typed line asks for a secret in so many words. A shell's prompt ends otherwise. */
export function asksForSecret(before: string): boolean {
  const text = before.trimEnd();
  return text.length <= 800 && SECRET.test(text);
}

/**
 * What to do with a line typed at `start`:
 *  - `keep`: it is a command.
 *  - `drop`: what stands before it asks for a secret.
 *  - `unseen`: the terminal does not show it. Its echo may only be late (a slow ssh), so the caller looks once
 *    more a moment later and keeps it only if it has appeared by then.
 * `fullScreen` says a program that draws its own input is known to run there (an agent CLI): it parks the cursor
 * where it likes, so only the wording of a question counts.
 */
export function typedLineVerdict(term: TypedOn, typed: string, start: LineStart | null, fullScreen: boolean): 'keep' | 'drop' | 'unseen' {
  const text = typed.trim();
  if (!text) return 'drop';
  const seen = start ? lineShown(term, start) : null;
  const before = seen ? seen.before : lineShown(term, cursorPlace(term))?.before ?? '';
  if (asksForSecret(before)) return 'drop';
  if (fullScreen || !seen) return 'keep';
  return seen.shown.includes(text.slice(0, Math.min(3, text.length))) ? 'keep' : 'unseen';
}
