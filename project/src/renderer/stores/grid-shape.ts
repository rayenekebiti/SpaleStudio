const GRID_ROWS: Record<number, number> = {
  1: 1, 2: 1, 3: 1, 4: 2, 5: 2, 6: 2, 7: 2, 8: 2, 9: 3, 10: 2, 11: 3, 12: 3,
};

export function gridShape(n: number, colsOverride?: number | null): { rows: number; cols: number } {
  if (colsOverride && colsOverride > 0 && n > 0) {
    const cols = Math.min(Math.floor(colsOverride), n);
    return { rows: Math.ceil(n / cols), cols };
  }
  const rows = Math.max(1, GRID_ROWS[n] ?? Math.floor(Math.sqrt(n)));
  return { rows, cols: Math.ceil(n / rows) };
}
