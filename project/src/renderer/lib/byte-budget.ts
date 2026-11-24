export const stringBytes = (value: string): number => value.length * 2;
export function estimateBytes(value: unknown): number {
  const seen = new Set<object>();
  const walk = (v: unknown): number => {
    if (typeof v === 'string') return stringBytes(v);
    if (v === null || v === undefined) return 0;
    if (typeof v !== 'object') return 8;
    if (seen.has(v)) return 0;
    seen.add(v);
    if (Array.isArray(v)) return 24 + v.reduce<number>((n, x) => n + 8 + walk(x), 0);
    let total = 32;
    for (const [key, x] of Object.entries(v)) total += stringBytes(key) + walk(x) + 8;
    return total;
  };
  return walk(value);
}
export function boundedTail<T>(values: readonly T[], maxEntries: number, maxBytes: number, size: (value: T) => number = estimateBytes): T[] {
  const kept: T[] = [];
  let bytes = 0;
  for (let i = values.length - 1; i >= 0 && kept.length < maxEntries; i--) {
    const cost = Math.max(0, size(values[i]));
    if (cost > maxBytes) continue;
    if (bytes + cost > maxBytes) break;
    kept.push(values[i]); bytes += cost;
  }
  return kept.reverse();
}
export function boundedHead<T>(values: readonly T[], maxEntries: number, maxBytes: number): T[] {
  return boundedTail([...values].reverse(), maxEntries, maxBytes).reverse();
}

let budgets = { feedCacheBytes: 512 * 1024, debugCacheBytes: 4 * 1024 * 1024 };
const budgetListeners = new Set<() => void>();
export function rendererByteBudgets(): Readonly<typeof budgets> { return budgets; }
export function applyRendererByteBudgets(next: typeof budgets): void {
  if (next.feedCacheBytes === budgets.feedCacheBytes && next.debugCacheBytes === budgets.debugCacheBytes) return;
  budgets = { feedCacheBytes: Math.max(4096, next.feedCacheBytes), debugCacheBytes: Math.max(4096, next.debugCacheBytes) };
  for (const listener of budgetListeners) listener();
}
export function onRendererByteBudgetChange(listener: () => void): () => void {
  budgetListeners.add(listener); return () => { budgetListeners.delete(listener); };
}
