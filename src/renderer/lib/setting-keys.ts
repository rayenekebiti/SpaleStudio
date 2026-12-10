// Telling, from the keys that go to an agent's terminal, whether its model or effort may be changing there. An
// agent's chat face uses it to know that what the CLI saves next is the change made in that terminal, and not
// one another agent's CLI happened to save meanwhile.

/** How long after such keys a change of what the CLI has saved is taken to be their doing. */
export const SETTING_KEYS_WINDOW_MS = 15_000;

/** When keys that may change a setting last went to a session's terminal. */
const typedAt = new Map<string, number>();
/** What stands on a terminal's line so far, as far as telling a command from a message needs. */
const typedLine = new Map<string, string>();
/** When keys that open a CLI's model list last went to each terminal: its `/model` command, or its key chord for it. */
const modelAt = new Map<string, number>();
const PLAIN_CONTROL = '\r\n\t\b\u001b\u007f';
/**
 * A key a CLI binds a setting to, as a terminal sends it after Escape: a function key with or without Shift,
 * Ctrl or Alt (OpenCode steps through its recent models with F2), Shift+Tab, or Alt with a letter or a digit
 * (Claude Code opens its model list with Alt+P). What a terminal sends by itself is none of these: arrows, Home
 * and End, the mouse, focus, a paste, and its answers to the CLI's questions. F3 with a modifier is left out
 * because a terminal's answer about where its cursor stands is spelled the same.
 */
const CHORD_AFTER_ESCAPE = /^\u001b(?:O[PQRS]|\[1;\d{1,2}[PQS]|\[(?:1[1-57-9]|2[0134])(?:;\d{1,2})?~|\[Z|[A-Za-z0-9])$/;

/**
 * Whether keys going to an agent's terminal may be changing its model or effort: a line that is a `/` command,
 * a key chord of the CLI's own, or anything typed while the list such a command opened is still being answered.
 * A message written to the agent is none of those. `cli` adds the keys that one CLI alone gives such a meaning:
 * in OpenCode a Tab steps to its next agent, which has a model of its own.
 */
export function settingKeys(sessionId: string, data: string, now = Date.now(), cli = ''): boolean {
  const answering = now - (typedAt.get(sessionId) ?? -Infinity) < SETTING_KEYS_WINDOW_MS;
  let line = typedLine.get(sessionId) ?? '';
  let command = false;
  if (data.length === 1 && data.charCodeAt(0) < 0x20 && !PLAIN_CONTROL.includes(data)) {
    command = true;
  } else if (CHORD_AFTER_ESCAPE.test(data) || (cli === 'opencode' && data === '\t')) {
    command = true;
    // Alt+P is Claude Code's own key for its model list.
    if (cli === 'claude' && (data === '\u001bp' || data === '\u001bP')) modelAt.set(sessionId, now);
  } else if (!data.startsWith('\u001b')) {
    for (const key of data) {
      if (key === '\r' || key === '\n') {
        if (line.trimStart().startsWith('/')) command = true;
        if (/^\/models?(?:\s|$)/.test(line.trimStart())) modelAt.set(sessionId, now);
        line = '';
      }
      else if (key === '\u007f' || key === '\b') line = line.slice(0, -1);
      else if (key >= ' ' && line.length < 64) line += key;
    }
  }
  typedLine.set(sessionId, line);
  if (command || answering) typedAt.set(sessionId, now);
  return command || answering;
}

/**
 * When the keys that change a model last went to that terminal. What a CLI wrote about its model before then (a
 * header it draws once, at its start) may no longer be true.
 */
export function modelKeysAt(sessionId: string): number {
  return modelAt.get(sessionId) ?? 0;
}

/** Whether a change of what the CLI has saved, seen at `changed`, follows such keys in that terminal closely enough to be theirs. */
export function followsSettingKeys(sessionId: string, changed: number): boolean {
  const typed = typedAt.get(sessionId);
  return typed !== undefined && changed >= typed && changed - typed <= SETTING_KEYS_WINDOW_MS;
}
