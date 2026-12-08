// Telling, from the keys that go to an agent's terminal, whether its model or effort may be changing there. An
// agent's chat face uses it to know that what the CLI saves next is the change made in that terminal, and not
// one another agent's CLI happened to save meanwhile.

/** How long after such keys a change of what the CLI has saved is taken to be their doing. */
export const SETTING_KEYS_WINDOW_MS = 15_000;

/** When keys that may change a setting last went to a session's terminal. */
const typedAt = new Map<string, number>();
/** What stands on a terminal's line so far, as far as telling a command from a message needs. */
const typedLine = new Map<string, string>();
const PLAIN_CONTROL = '\r\n\t\b\u001b\u007f';

/**
 * Whether keys going to an agent's terminal may be changing its model or effort: a line that is a `/` command,
 * a key chord of the CLI's own, or anything typed while the list such a command opened is still being answered.
 * A message written to the agent is none of those.
 */
export function settingKeys(sessionId: string, data: string, now = Date.now()): boolean {
  const answering = now - (typedAt.get(sessionId) ?? -Infinity) < SETTING_KEYS_WINDOW_MS;
  let line = typedLine.get(sessionId) ?? '';
  let command = false;
  if (data.length === 1 && data.charCodeAt(0) < 0x20 && !PLAIN_CONTROL.includes(data)) {
    command = true;
  } else if (!data.startsWith('\u001b')) {
    for (const key of data) {
      if (key === '\r' || key === '\n') { if (line.trimStart().startsWith('/')) command = true; line = ''; }
      else if (key === '\u007f' || key === '\b') line = line.slice(0, -1);
      else if (key >= ' ' && line.length < 64) line += key;
    }
  }
  typedLine.set(sessionId, line);
  if (command || answering) typedAt.set(sessionId, now);
  return command || answering;
}

/** Whether a change of what the CLI has saved, seen at `changed`, follows such keys in that terminal closely enough to be theirs. */
export function followsSettingKeys(sessionId: string, changed: number): boolean {
  const typed = typedAt.get(sessionId);
  return typed !== undefined && changed >= typed && changed - typed <= SETTING_KEYS_WINDOW_MS;
}
