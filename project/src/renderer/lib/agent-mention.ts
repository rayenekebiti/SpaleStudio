export interface MentionTarget {
  id: string;
  name: string;
  cliId?: string;
}

export type MentionResolution =
  | { ok: true; target: MentionTarget; text: string }
  | { ok: false; reason: 'unknown' | 'ambiguous' | 'self' | 'empty'; name: string; candidates: MentionTarget[] };

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function parseMention(line: string): { name: string; text: string } | null {
  const match = /^\s*@([^\s@]+)\s+(\S.*)$/.exec(line);
  if (!match) return null;
  const name = match[1].replace(/[:,]+$/, '');
  const text = match[2].trim();
  if (!name || !text) return null;
  return { name, text };
}

function rawLengthFor(raw: string, count: number): number {
  let seen = 0;
  for (let i = 0; i < raw.length; i++) {
    if (normalize(raw[i])) seen++;
    if (seen === count) return i + 1;
  }
  return raw.length;
}

function matchNamed(
  line: string,
  agents: MentionTarget[],
): { matched: MentionTarget[]; text: string; name: string } | null {
  const at = /^\s*@(.*)$/.exec(line);
  if (!at) return null;
  const rest = at[1];
  const flat = normalize(rest);
  if (!flat) return null;

  let best = 0;
  let matched: MentionTarget[] = [];
  let label = '';

  for (const agent of agents) {
    for (const key of [agent.name, agent.cliId ?? '', agent.id]) {
      const flatKey = normalize(key);
      if (!flatKey || !flat.startsWith(flatKey)) continue;
      if (flatKey.length > best) {
        best = flatKey.length;
        matched = [agent];
        label = key;
      } else if (flatKey.length === best && !matched.includes(agent)) {
        matched.push(agent);
      }
    }
  }

  if (!best) return null;
  const text = rest.slice(rawLengthFor(rest, best)).replace(/^[\s:,]+/, '').trim();
  return { matched, text, name: label };
}

export function resolveMention(
  name: string,
  agents: MentionTarget[],
  selfId?: string,
): MentionTarget | { reason: 'unknown' | 'ambiguous' | 'self'; candidates: MentionTarget[] } {
  const wanted = normalize(name);
  if (!wanted) return { reason: 'unknown', candidates: [] };

  const self = agents.find((a) => a.id === selfId);
  if (self && (normalize(self.name) === wanted || normalize(self.cliId ?? '') === wanted)) {
    return { reason: 'self', candidates: [] };
  }

  const others = agents.filter((a) => a.id !== selfId);

  const byId = others.filter((a) => a.id === name);
  if (byId.length === 1) return byId[0];

  const exact = others.filter((a) => normalize(a.name) === wanted || normalize(a.cliId ?? '') === wanted);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return { reason: 'ambiguous', candidates: exact };

  const prefixed = others.filter(
    (a) => normalize(a.name).startsWith(wanted) || normalize(a.cliId ?? '').startsWith(wanted),
  );
  if (prefixed.length === 1) return prefixed[0];
  if (prefixed.length > 1) return { reason: 'ambiguous', candidates: prefixed };

  return { reason: 'unknown', candidates: others };
}

export function resolveMentionLine(
  line: string,
  agents: MentionTarget[],
  selfId?: string,
): MentionResolution | null {
  const named = matchNamed(line, agents);
  if (named && named.text) {
    const others = named.matched.filter((a) => a.id !== selfId);
    if (!others.length && named.matched.length) {
      return { ok: false, reason: 'self', name: named.name, candidates: [] };
    }
    if (others.length === 1) return { ok: true, target: others[0], text: named.text };
    if (others.length > 1) {
      return { ok: false, reason: 'ambiguous', name: named.name, candidates: others };
    }
  }

  const parsed = parseMention(line);
  if (!parsed) return null;

  const found = resolveMention(parsed.name, agents, selfId);
  if ('id' in found) return { ok: true, target: found, text: parsed.text };
  return { ok: false, reason: found.reason, name: parsed.name, candidates: found.candidates };
}

export function eraseKeys(line: string): string {
  return '\x7f'.repeat(line.length);
}
