export interface Ask { to: string; question: string }

export const ASK_DEPTH_MAX = 3;
export const ASKS_PER_PAIR = 4;
export const ASK_WINDOW_MS = 10 * 60_000;
export const QUESTION_MAX = 2000;
export const ANSWER_MAX = 6000;

const flat = (value: string): string => value.replace(/\s+/g, ' ').trim();
const WORD = /[\p{L}\p{N}_]/u;

export function asksIn(reply: string, team: readonly string[]): Ask[] {
  const names = [...team].sort((a, b) => b.length - a.length);
  const out: Ask[] = [];
  let fenced = false;
  for (const raw of reply.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const found = /^(?:[-*>]\s*)?\**ASK\s+@(.+)$/i.exec(line);
    if (!found) continue;
    const rest = found[1];
    const name = names.find((candidate) => rest.toLocaleLowerCase().startsWith(candidate.toLocaleLowerCase()) && !WORD.test(rest[candidate.length] ?? ''));
    if (!name) continue;
    const after = rest.slice(name.length).replace(/^\**\s*/, '');
    if (!/^[:,]/.test(after)) continue;
    const question = flat(after.slice(1)).replace(/^\*+\s*/, '').replace(/\*+$/, '').trim().slice(0, QUESTION_MAX);
    if (question.length >= 2) out.push({ to: name, question });
  }
  return out;
}

export interface Asked { from: string; to: string; at: number }

export function mayAsk(log: readonly Asked[], from: string, to: string, now: number): boolean {
  return log.filter((entry) => entry.from === from && entry.to === to && now - entry.at < ASK_WINDOW_MS).length < ASKS_PER_PAIR;
}

export function askText(from: string, question: string, ref: string): string {
  return `[Message from ${from}, your teammate. Answer it here: your answer is carried back to ${from}, not to your owner. Ref ${ref}]\n${question}`;
}

export function answerText(from: string, answer: string): string {
  const said = answer.trim().slice(0, ANSWER_MAX);
  return `[Answer from ${from}]\n${said || `(${from} gave no answer.)`}`;
}

export function withoutDirectives(text: string): string {
  let fenced = false;
  return text.split(/\r?\n/).filter((raw) => {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fenced = !fenced; return true; }
    return fenced || !/^(?:[-*>]\s*)?\**(REMEMBER:|ROUTINE:|STOP ROUTINE:|HELPER:|ASK\s+@)/i.test(line);
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}


export const HELPERS_MAX = 3;
export const TASK_MAX = 3000;
export interface Helper { id: string; botId: string; threadId: string; task: string; ref: string; state: 'running' | 'done' | 'failed'; at: number }

export function helpersIn(reply: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const raw of reply.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const found = /^(?:[-*>]\s*)?\**HELPER:\**\s*(.+)$/i.exec(line);
    const task = found ? flat(found[1]).replace(/^\*+\s*/, '').replace(/\*+$/, '').trim().slice(0, TASK_MAX) : '';
    if (task.length >= 8) out.push(task);
  }
  return out;
}

export function helperText(owner: string, task: string, ref: string): string {
  return `[You are a short-lived helper for ${owner}. Do this one task and answer with the result only: what you found, where, and what you could not find out. Read and run read-only commands; change nothing. You know nothing but what is written here. Ref ${ref}]\n${task}`;
}
export function helperResultText(task: string, result: string): string {
  const short = task.length > 90 ? `${task.slice(0, 89).trimEnd()}…` : task;
  return `[Helper result: ${short}]\n${result.trim().slice(0, ANSWER_MAX) || '(The helper gave no result.)'}`;
}
export function helperContext(): string {
  return `For a piece of work that stands on its own (a search through the code, a check, a comparison), you can write a line of its own: "HELPER: <the whole task>". A short-lived helper does it in your folder, read-only, and its result is carried back to you here. It knows nothing of this conversation, so write everything it needs. At most ${HELPERS_MAX} at a time; do not use one for something you can look up yourself in a moment.`;
}

export function teamContext(): string {
  return 'To ask a teammate something you need for your job, write a line of its own: "ASK @Name: <question>". The question is said to that teammate, and the answer is carried back to you here as a message. Ask only what you cannot find out yourself, and do not thank or chat: every question is a turn of work for them.';
}
