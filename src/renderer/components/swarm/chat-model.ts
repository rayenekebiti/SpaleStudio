import type { SwarmDelivery, SwarmMessage, SwarmMessageType, SwarmRole } from '../../lib/swarm/types';
import { OPERATOR_LABEL, SYSTEM_LABEL } from '../../lib/swarm/types';
import { parseYieldBody } from '../../lib/swarm/resource-scheduling';
import type { SubAgent } from '../../stores/subagent-store';


export type ChatAddress =
  | { kind: 'all' }
  | { kind: 'you' }
  | { kind: 'agent'; label: string };

export interface ChatAgent {
  id: string;
  label: string;
  role: SwarmRole;
  cli?: string;
}

export interface ChatSubEvent {
  id: string;
  at: number;
  parentAgentId: string;
  parentLabel: string;
  role: SwarmRole;
  subLabel: string;
  ended: boolean;
  ms?: number;
}

export type ChatBlock =
  | { kind: 'day'; key: string; at: number }
  | {
      kind: 'run';
      key: string;
      at: number;
      from: string;
      label: string;
      mine: boolean;
      role?: SwarmRole;
      cli?: string;
      to: ChatAddress;
      type: SwarmMessageType;
      messages: SwarmMessage[];
    }
  | { kind: 'sys'; key: string; at: number; msg: SwarmMessage; line: SystemLine }
  | { kind: 'subs'; key: string; at: number; parentAgentId: string; parentLabel: string; role: SwarmRole; events: ChatSubEvent[] };

export const RUN_GAP_MS = 5 * 60_000;

export const FOLD_LINES = 12;
export const FOLD_CHARS = 900;

export function isOperator(label: string): boolean {
  return label === OPERATOR_LABEL || label === 'Operator';
}

export function addressOf(m: SwarmMessage): ChatAddress {
  const to = m.toAgentLabel;
  if (!to || to === '@all' || to === m.fromAgentLabel) return { kind: 'all' };
  if (isOperator(to)) return { kind: 'you' };
  return { kind: 'agent', label: to };
}

export function sameAddress(a: ChatAddress, b: ChatAddress): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== 'agent' || b.kind !== 'agent' || a.label === b.label;
}

export type SystemMark = 'DONE' | 'BACK';

export interface SystemLine {
  mark?: SystemMark;
  agentLabel?: string;
  role?: SwarmRole;
  rest: string;
}

export function systemLine(m: SwarmMessage, agents: ChatAgent[]): SystemLine {
  const text = m.content.replace(/\r\n?/g, '\n').trim();
  const mark: SystemMark | undefined = m.type === 'worker_done' || m.type === 'swarm_complete'
    ? 'DONE'
    : /\bis back\b/i.test(text) ? 'BACK' : undefined;
  const named = [...agents].sort((a, b) => b.label.length - a.label.length).find((a) => text.startsWith(a.label));
  if (!named) return { mark, rest: text };
  return { mark, agentLabel: named.label, role: named.role, rest: text.slice(named.label.length).replace(/^[\s:·—-]+/, '') };
}

export function isSameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

export function subEventsFrom(agents: ChatAgent[], byParent: Record<string, SubAgent[]>): ChatSubEvent[] {
  const out: ChatSubEvent[] = [];
  for (const agent of agents) {
    for (const sub of byParent[agent.id] ?? []) {
      const base = { parentAgentId: agent.id, parentLabel: agent.label, role: agent.role, subLabel: sub.label };
      out.push({ ...base, id: `${sub.id}:start`, at: sub.startedAt, ended: false });
      if (sub.endedAt !== undefined) out.push({ ...base, id: `${sub.id}:end`, at: sub.endedAt, ended: true, ms: Math.max(0, sub.endedAt - sub.startedAt) });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

interface Item {
  at: number;
  order: number;
  msg?: SwarmMessage;
  sub?: ChatSubEvent;
}

export function isChatMessage(message: SwarmMessage): boolean {
  if (message.type === 'resource_yield') return false;
  if (message.type !== 'message' || isOperator(message.fromAgentLabel)
    || message.fromAgentLabel === SYSTEM_LABEL || parseYieldBody(message.content) === null) return true;
  const keys = Object.keys(JSON.parse(message.content) as Record<string, unknown>);
  return keys.length !== 3 || !keys.every(key => ['nonce', 'checkpoint', 'at'].includes(key));
}

export function buildChatBlocks(messages: SwarmMessage[], subs: ChatSubEvent[], agents: ChatAgent[]): ChatBlock[] {
  const roleOf = new Map(agents.map((a) => [a.label, a.role]));
  const cliOf = new Map(agents.map((a) => [a.label, a.cli]));
  const items: Item[] = [
    ...messages.filter(isChatMessage).map((m, i) => ({ at: m.timestamp, order: i, msg: m })),
    ...subs.map((s, i) => ({ at: s.at, order: messages.length + i, sub: s })),
  ].sort((a, b) => a.at - b.at || a.order - b.order);

  const out: ChatBlock[] = [];
  let day: number | null = null;
  let run: Extract<ChatBlock, { kind: 'run' }> | null = null;
  let subsBlock: Extract<ChatBlock, { kind: 'subs' }> | null = null;

  for (const item of items) {
    if (day === null || !isSameDay(day, item.at)) {
      day = item.at;
      run = null;
      subsBlock = null;
      out.push({ kind: 'day', key: `day-${new Date(item.at).toDateString()}`, at: item.at });
    }
    if (item.sub) {
      run = null;
      if (subsBlock && subsBlock.parentAgentId === item.sub.parentAgentId) {
        subsBlock.events.push(item.sub);
        continue;
      }
      subsBlock = { kind: 'subs', key: `subs-${item.sub.id}`, at: item.sub.at, parentAgentId: item.sub.parentAgentId, parentLabel: item.sub.parentLabel, role: item.sub.role, events: [item.sub] };
      out.push(subsBlock);
      continue;
    }
    const m = item.msg!;
    subsBlock = null;
    if (m.fromAgentLabel === SYSTEM_LABEL) {
      run = null;
      out.push({ kind: 'sys', key: `sys-${m.id}`, at: m.timestamp, msg: m, line: systemLine(m, agents) });
      continue;
    }
    const to = addressOf(m);
    const previous = run?.messages[run.messages.length - 1];
    const fits = run !== null
      && previous !== undefined
      && run.from === m.fromAgentLabel
      && run.type === m.type
      && m.type !== 'escalation'
      && !!previous.unverified === !!m.unverified
      && sameAddress(run.to, to)
      && m.timestamp - previous.timestamp <= RUN_GAP_MS;
    if (fits && run) {
      run.messages.push(m);
      continue;
    }
    const mine = isOperator(m.fromAgentLabel);
    run = {
      kind: 'run',
      key: `run-${m.id}`,
      at: m.timestamp,
      from: m.fromAgentLabel,
      label: mine ? 'You' : m.fromAgentLabel,
      mine,
      role: roleOf.get(m.fromAgentLabel),
      cli: cliOf.get(m.fromAgentLabel),
      to,
      type: m.type,
      messages: [m],
    };
    out.push(run);
  }
  return out;
}

export interface FoldedBody {
  head: string;
  folded: boolean;
  hiddenLines: number;
}

export function foldBody(text: string, maxLines: number = FOLD_LINES, maxChars: number = FOLD_CHARS): FoldedBody {
  const lines = text.split('\n');
  if (lines.length > maxLines) {
    return { head: lines.slice(0, maxLines).join('\n').trimEnd(), folded: true, hiddenLines: lines.length - maxLines };
  }
  if (text.length > maxChars) {
    const cut = text.slice(0, maxChars);
    const space = cut.lastIndexOf(' ');
    return { head: (space > maxChars * 0.6 ? cut.slice(0, space) : cut).trimEnd(), folded: true, hiddenLines: 0 };
  }
  return { head: text, folded: false, hiddenLines: 0 };
}

export function looksLikeCode(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2) return false;
  const codey = lines.filter((l) => /^\s{2,}\S/.test(l) || /[{};]\s*$/.test(l) || /=>|::|\w+\(\)/.test(l) || /^\s*[$>]\s+\S/.test(l) || /^\s*\S+\.(ts|tsx|js|jsx|json|md|css|py|rs|toml|yml|yaml)\b/.test(l)).length;
  return codey / lines.length >= 0.7;
}

export interface BodyPart {
  code: boolean;
  text: string;
}

export function bodyParts(text: string): BodyPart[] {
  const fence = /```[^\n]*\n?([\s\S]*?)```/g;
  const out: BodyPart[] = [];
  let at = 0;
  for (let m = fence.exec(text); m !== null; m = fence.exec(text)) {
    const before = text.slice(at, m.index);
    if (before.trim()) out.push({ code: false, text: before.replace(/\n+$/, '') });
    const body = (m[1] ?? '').replace(/\n+$/, '');
    if (body.trim()) out.push({ code: true, text: body });
    at = m.index + m[0].length;
  }
  if (out.length === 0) return [{ code: looksLikeCode(text), text }];
  const rest = text.slice(at);
  if (rest.trim()) out.push({ code: false, text: rest.replace(/^\n+/, '') });
  return out;
}

export function shortDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function dayLabel(at: number, now: number = Date.now()): string {
  if (isSameDay(at, now)) return 'Today';
  if (isSameDay(at, now - 86_400_000)) return 'Yesterday';
  const d = new Date(at);
  const opts: Intl.DateTimeFormatOptions = d.getFullYear() === new Date(now).getFullYear()
    ? { weekday: 'short', month: 'short', day: 'numeric' }
    : { year: 'numeric', month: 'short', day: 'numeric' };
  return d.toLocaleDateString([], opts);
}

export function canRetract(delivery: SwarmDelivery[] | undefined): boolean {
  return !!delivery?.length && delivery.every((d) => d.state === 'held' || d.state === 'inbox');
}

export function deliveryLine(delivery: SwarmDelivery[] | undefined): string | null {
  if (!delivery || delivery.length === 0) return null;
  const of = (state: SwarmDelivery['state']) => delivery.filter((d) => d.state === state).map((d) => d.label);
  const list = (labels: string[]) => labels.join(', ');
  const parts: string[] = [];
  const typed = of('typed');
  if (typed.length > 0) parts.push(`Delivered to ${list(typed)}`);
  for (const l of of('busy')) parts.push(`${l} is busy, will answer after its current step`);
  for (const l of of('held')) parts.push(`Held: ${l} is not ready to receive input`);
  const started = of('started');
  if (started.length > 0) parts.push(`${list(started)} starting for this`);
  const back = of('respawned');
  if (back.length > 0) parts.push(`${list(back)} coming back for this`);
  const inbox = of('inbox');
  if (inbox.length > 0) parts.push(`Sent to ${list(inbox)}'s inbox`);
  return parts.join(' · ');
}
