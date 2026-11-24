import type { RunTask } from '../../shared/types';

export interface RunSource { path: string; target: Record<string, unknown> }
declare module '../../shared/types' {
  interface RunTask { sourceTarget?: RunSource }
}
export function captureRunSource(path: string, target: Record<string, unknown>): RunSource {
  return Object.freeze({path,target:Object.freeze(JSON.parse(JSON.stringify(target)))});
}
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)]));
  return value;
}
export const sameRunSource = (a: RunSource, b: RunSource) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
export async function runTaskRevision(task: RunTask, terminal?: {id:string;createdAt:number;cwd:string}): Promise<string> {
  const text=JSON.stringify(stable({task,terminal:terminal ? {id:terminal.id,createdAt:terminal.createdAt,cwd:terminal.cwd} : null}));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join('');
}
