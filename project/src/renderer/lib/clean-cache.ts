export function cleanCacheEvictions<T extends { id: string; bytes: number; lastAccessed: number; pinned: boolean }>(
  resources: readonly T[], budgetBytes: number,
): string[] {
  let held = resources.reduce((sum, resource) => sum + resource.bytes, 0);
  const evicted: string[] = [];
  for (const resource of resources.filter(r => !r.pinned).sort((a, b) => a.lastAccessed - b.lastAccessed)) {
    if (held <= budgetBytes) break;
    evicted.push(resource.id); held -= resource.bytes;
  }
  return evicted;
}
