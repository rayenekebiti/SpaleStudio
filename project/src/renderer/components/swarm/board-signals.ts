import { OPERATOR_LABEL } from '../../lib/swarm/types';
import type { SwarmMessage } from '../../lib/swarm/types';
import type { MailRoute } from './swarm-layout';


export type SignalTone = 'plain' | 'alarm' | 'finish';

export interface BoardSignal {
  key: string;
  from: string;
  tone: SignalTone;
  route: MailRoute;
  ms: number;
  caption: string | null;
}

export const SIGNAL_MAX_AGE_MS = 4000;
export const CAPTION_MS = 1500;

const CAPTION_WORDS = 7;

export const runMs = (routeLength: number): number => Math.round(460 + 36 * Math.sqrt(Math.max(0, routeLength)));

export function captionOf(text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  const opening = words.slice(0, CAPTION_WORDS).join(' ');
  return words.length > CAPTION_WORDS ? `${opening}…` : opening;
}

export const isNews = (m: Pick<SwarmMessage, 'timestamp'>, boardOpenedAt: number, now: number): boolean =>
  m.timestamp >= boardOpenedAt && now - m.timestamp <= SIGNAL_MAX_AGE_MS;

const TONE_OF: Partial<Record<SwarmMessage['type'], SignalTone>> = { escalation: 'alarm', worker_done: 'finish', swarm_complete: 'finish' };

const reachesEveryone = (to: SwarmMessage['toAgentLabel']): boolean => !to || to === '@all' || to === OPERATOR_LABEL;

export function audienceOf(from: string, to: SwarmMessage['toAgentLabel'], roster: Iterable<string>): string[] {
  return reachesEveryone(to) ? Array.from(roster).filter((label) => label !== from) : [to as string];
}

export function circleOf(label: string, messages: ReadonlyArray<Pick<SwarmMessage, 'fromAgentLabel' | 'toAgentLabel'>>, roster: readonly string[]): Set<string> {
  const heardFrom = messages.filter((m) => m.toAgentLabel === label && m.fromAgentLabel).map((m) => m.fromAgentLabel);
  const toldTo = messages.filter((m) => m.fromAgentLabel === label && m.toAgentLabel).flatMap((m) => audienceOf(label, m.toAgentLabel, roster));
  return new Set([label, ...heardFrom, ...toldTo]);
}

export function signalsOf(
  m: Pick<SwarmMessage, 'id' | 'fromAgentLabel' | 'toAgentLabel' | 'type'>,
  text: string,
  onBoard: Iterable<string>,
  routeTo: (from: string, to: string) => MailRoute | null,
): BoardSignal[] {
  const from = m.fromAgentLabel;
  const caption = reachesEveryone(m.toAgentLabel) ? null : captionOf(text);
  const signals: BoardSignal[] = [];
  for (const label of audienceOf(from, m.toAgentLabel, onBoard)) {
    const route = routeTo(from, label);
    if (route) signals.push({ key: `${m.id}:${label}`, from, tone: TONE_OF[m.type] ?? 'plain', route, ms: runMs(route.length), caption });
  }
  return signals;
}
