export interface UsageParts { input: number; output: number; cacheRead: number; cacheWrite: number }

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

export function freshTokens(u: Partial<UsageParts> | undefined | null): number {
  return u ? count(u.input) + count(u.output) + count(u.cacheWrite) : 0;
}

export function usageSides(u: Partial<UsageParts> | undefined | null): { input: number; output: number } {
  return u ? { input: count(u.input) + count(u.cacheWrite), output: count(u.output) } : { input: 0, output: 0 };
}

export function sumUsage(list: ReadonlyArray<Partial<UsageParts> | undefined | null>): UsageParts & { fresh: number } {
  const s = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, fresh: 0 };
  for (const u of list) {
    if (!u) continue;
    s.input += count(u.input); s.output += count(u.output);
    s.cacheRead += count(u.cacheRead); s.cacheWrite += count(u.cacheWrite);
  }
  s.fresh = freshTokens(s);
  return s;
}

import type { AgentSpeed } from '../../../shared/types';

export function speedLabel(speed: AgentSpeed): string { return `${Math.round(speed.tokensPerSec)} tok/s`; }

export function speedTitle(speed: AgentSpeed): string {
  const lines = speed.models.length > 1 ? speed.models.map(m => `${m.model}: ${Math.round(m.tokensPerSec)} tok/s (${m.samples} calls)`) : [];
  lines.push(`Median of ${speed.samples} ${speed.samples === 1 ? 'call' : 'calls'}${speed.models.length === 1 && speed.models[0].model ? ` on ${speed.models[0].model}` : ''}, last ${Math.round(speed.last)} tok/s`);
  lines.push(speed.exact ? 'Generation time only' : 'Includes the wait for the first token');
  return lines.join('\n');
}

export function swarmSpeed(list: ReadonlyArray<{ speed?: AgentSpeed } | undefined | null>): number | null {
  let calls = 0, sum = 0;
  for (const u of list) {
    if (!u?.speed) continue;
    calls += u.speed.samples;
    sum += u.speed.tokensPerSec * u.speed.samples;
  }
  return calls > 0 ? Math.round(sum / calls) : null;
}
