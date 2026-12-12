// Names of models, compared the way a CLI writes them. Kept apart from the stores so the web link's page can draw
// the same chips without them.

const bare = (id: string): string => id.trim().toLowerCase().replace(/\[1m\]$/, '');

/** Two names for one model: the same id, or a Claude alias and the full id of its family ("fable", "claude-fable-5-2"). */
export function sameModel(a: string, b: string): boolean {
  const x = bare(a), y = bare(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const family = (alias: string, id: string) => !alias.startsWith('claude-') && id.startsWith(`claude-${alias}-`);
  return family(x, y) || family(y, x);
}
