export type SummaryKind = 'plain' | 'name' | 'cli' | 'count' | 'path';

export interface SummaryPart {
  text: string;
  kind: SummaryKind;
}

export interface SummaryBucket {
  label: string;
  count: number;
  remote?: string;
  plainRemote?: boolean;
}

export interface SummaryInput {
  count: number;
  name: string;
  folder: string;
  buckets: SummaryBucket[];
  mode?: 'create' | 'edit';
}

const WORDS = [
  'no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
  'seventeen', 'eighteen', 'nineteen', 'twenty',
];

export function numberWord(n: number): string {
  const safe = Math.max(0, Math.floor(n));
  return WORDS[safe] ?? String(safe);
}

export function shortCommand(command: string, max = 30): string {
  const text = command.trim().replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function joinParts(items: SummaryPart[][]): SummaryPart[] {
  if (items.length === 0) return [];
  if (items.length === 1) return items[0];
  if (items.length === 2) return [...items[0], { text: ' and ', kind: 'plain' }, ...items[1]];
  const out: SummaryPart[] = [];
  items.forEach((item, i) => {
    if (i > 0) out.push({ text: i === items.length - 1 ? ', and ' : ', ', kind: 'plain' });
    out.push(...item);
  });
  return out;
}

export function buildLaunchSummary(input: SummaryInput): SummaryPart[] {
  const total = Math.max(0, Math.floor(input.count));
  const name = input.name.trim();
  const folder = input.folder.trim();
  const buckets = input.buckets.filter((b) => b.count > 0);
  const taken = buckets.reduce((sum, b) => sum + b.count, 0);
  const empty = Math.max(0, total - taken);
  const edit = input.mode === 'edit';

  if (total === 0) return [{ text: 'No shells yet — pick a layout first.', kind: 'plain' }];

  const parts: SummaryPart[] = [];
  parts.push({ text: `${total} `, kind: 'count' });
  parts.push({ text: total === 1 ? 'shell' : 'shells', kind: 'count' });
  if (name) {
    parts.push({ text: ' in ', kind: 'plain' });
    parts.push({ text: name, kind: 'name' });
  }

  const clauses: SummaryPart[][] = buckets.map((b) => {
    if (b.remote && b.plainRemote) {
      const shells = b.count === 1 ? 'a plain shell on ' : `${numberWord(b.count)} plain shells on `;
      return [{ text: shells, kind: 'plain' }, { text: b.remote, kind: 'name' }];
    }
    const who: SummaryPart[] = [{ text: b.label, kind: 'cli' }];
    if (total === 1) return [{ text: 'running ', kind: 'plain' }, ...who];
    return [{ text: `${numberWord(b.count)} running `, kind: 'plain' }, ...who];
  });

  if (empty > 0) {
    if (buckets.length === 0) {
      clauses.push([
        {
          text: total === 1
            ? 'a plain terminal, no agent'
            : `${numberWord(total)} plain terminals, no agents`,
          kind: 'plain',
        },
      ]);
    } else {
      clauses.push([
        {
          text: empty === 1
            ? 'one left as a plain terminal'
            : `${numberWord(empty)} left as plain terminals`,
          kind: 'plain',
        },
      ]);
    }
  }

  if (clauses.length > 0) {
    parts.push({ text: total === 1 ? ', ' : ' — ', kind: 'plain' });
    parts.push(...joinParts(clauses));
  }
  parts.push({ text: '.', kind: 'plain' });

  const remote = Math.min(total, buckets.reduce((sum, b) => sum + (b.remote ? b.count : 0), 0));
  const here = total - remote;
  if (remote > 0) {
    if (here === 0) {
      const subject = total === 1 ? 'It' : total === 2 ? 'Both' : `All ${numberWord(total)}`;
      parts.push({ text: ` ${subject} ${edit ? (total === 1 ? 'is' : 'are') + ' connected' : (total === 1 ? 'connects' : 'connect')} over ssh.`, kind: 'plain' });
    } else if (folder) {
      parts.push({ text: ` The ${here === 1 ? 'one' : numberWord(here)} on this computer ${here === 1 ? (edit ? 'is open' : 'opens') : (edit ? 'are open' : 'open')} in `, kind: 'plain' });
      parts.push({ text: folder, kind: 'path' });
      parts.push({ text: `; the ${remote === 1 ? 'one' : numberWord(remote)} on other computers ${remote === 1 ? 'connects' : 'connect'} over ssh.`, kind: 'plain' });
    } else {
      parts.push({ text: ` The ${remote === 1 ? 'one' : numberWord(remote)} on other computers ${remote === 1 ? 'connects' : 'connect'} over ssh.`, kind: 'plain' });
    }
    return parts;
  }
  if (folder) {
    const subject = total === 1 ? 'It' : total === 2 ? 'Both' : `All ${numberWord(total)}`;
    const verb = edit ? (total === 1 ? 'is open in' : 'are open in') : (total === 1 ? 'opens in' : 'open in');
    parts.push({ text: ` ${subject} ${verb} `, kind: 'plain' });
    parts.push({ text: folder, kind: 'path' });
    parts.push({ text: '.', kind: 'plain' });
  }

  return parts;
}

export function summaryText(parts: SummaryPart[]): string {
  return parts.map((p) => p.text).join('');
}

export function castSentence(filled: number, total: number): string {
  const done = Math.max(0, Math.min(Math.floor(filled), Math.floor(total)));
  const all = Math.max(0, Math.floor(total));
  if (all === 0) return 'No shells yet.';
  if (done === 0) {
    return all === 1
      ? 'The one shell is a plain terminal. Give it an agent, or leave it.'
      : `None of the ${numberWord(all)} shells has an agent yet. Give them one, or leave them plain.`;
  }
  if (done >= all) {
    return all === 1 ? 'The one shell has an agent.' : `All ${numberWord(all)} shells have an agent.`;
  }
  const left = all - done;
  return `${done} of ${all} shells have an agent. ${
    left === 1 ? 'The other one stays a plain terminal.' : `The other ${numberWord(left)} stay plain terminals.`
  }`;
}
