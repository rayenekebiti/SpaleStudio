import type { FileTreeNode } from '../../stores/file-explorer-store';


export type SortMode = 'name' | 'type' | 'modified' | 'size';

export const SORT_LABELS: Record<SortMode, string> = {
  name: 'Name', type: 'Type', modified: 'Last modified', size: 'Size',
};

export function sortNodes(nodes: FileTreeNode[], mode: SortMode): FileTreeNode[] {
  return [...nodes].sort((a, b) => {
    if (a.entry.isDirectory !== b.entry.isDirectory) return a.entry.isDirectory ? -1 : 1;
    switch (mode) {
      case 'type': return a.entry.extension.localeCompare(b.entry.extension) || a.entry.name.localeCompare(b.entry.name);
      case 'modified': return b.entry.modifiedAt - a.entry.modifiedAt;
      case 'size': return b.entry.size - a.entry.size;
      default: return a.entry.name.localeCompare(b.entry.name, undefined, { sensitivity: 'base' });
    }
  });
}


export type FlatRow =
  | { kind: 'node'; key: string; node: FileTreeNode; depth: number }
  | { kind: 'loading'; key: string; depth: number }
  | { kind: 'create'; key: string; depth: number }
  | { kind: 'more'; key: string; depth: number; dir: string; total: number; hidden: number };

export interface CreateTarget {
  dir: string;
  kind: 'file' | 'folder';
}

export const DIR_CAP = 50;

export const WINDOW_THRESHOLD = 200;

export const WINDOW_OVERSCAN = 20;

export interface FlattenOptions {
  sortMode: SortMode;
  creating: CreateTarget | null;
  showAll: ReadonlySet<string>;
  cap: number | null;
}

export function flattenTree(
  nodes: FileTreeNode[],
  dir: string,
  depth: number,
  opts: FlattenOptions,
  out: FlatRow[],
): void {
  const sorted = sortNodes(nodes, opts.sortMode);
  const capped = opts.cap !== null && sorted.length > opts.cap && !opts.showAll.has(dir);
  const shown = capped ? sorted.slice(0, opts.cap as number) : sorted;

  for (const node of shown) {
    out.push({ kind: 'node', key: node.entry.path, node, depth });
    if (!node.entry.isDirectory || !node.isExpanded) continue;
    if (opts.creating && opts.creating.dir === node.entry.path) {
      out.push({ kind: 'create', key: '__create__', depth: depth + 1 });
    }
    if (node.isLoading) {
      out.push({ kind: 'loading', key: `${node.entry.path}::loading`, depth: depth + 1 });
    } else if (node.children) {
      flattenTree(node.children, node.entry.path, depth + 1, opts, out);
    }
  }

  if (capped) {
    out.push({
      kind: 'more',
      key: `${dir}::more`,
      depth,
      dir,
      total: sorted.length,
      hidden: sorted.length - shown.length,
    });
  }
}

export function moreRowLabel(total: number, hidden: number): string {
  return `Show all ${total} items (${hidden} more)`;
}


export function filterTree(nodes: FileTreeNode[], q: string): FileTreeNode[] {
  const out: FileTreeNode[] = [];
  for (const node of nodes) {
    const kids = node.children ? filterTree(node.children, q) : null;
    if (kids && kids.length) {
      out.push({ ...node, children: kids, isExpanded: true, isLoading: false });
    } else if (node.entry.name.toLowerCase().includes(q)) {
      out.push({ ...node, isExpanded: false, isLoading: false });
    }
  }
  return out;
}


export function rowHeight(row: FlatRow, rowH: number): number {
  return row.kind === 'loading' ? rowH * 3 : rowH;
}

export interface RowWindow {
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
  total: number;
}

export function windowRows(
  rows: readonly FlatRow[],
  scrollTop: number,
  viewportHeight: number,
  rowH: number,
  overscan: number = WINDOW_OVERSCAN,
): RowWindow {
  const top = Math.max(0, scrollTop);
  const bottom = top + Math.max(0, viewportHeight);

  let y = 0;
  let start = -1;
  let end = rows.length;
  let padTop = 0;
  let padBottom = 0;

  for (let i = 0; i < rows.length; i++) {
    const h = rowHeight(rows[i], rowH);
    if (start === -1 && y + h > top) start = i;
    if (start !== -1 && y >= bottom) { end = i; break; }
    y += h;
  }
  if (start === -1) start = rows.length;

  start = Math.max(0, start - overscan);
  end = Math.min(rows.length, end + overscan);

  let total = 0;
  for (let i = 0; i < rows.length; i++) {
    const h = rowHeight(rows[i], rowH);
    if (i < start) padTop += h;
    else if (i >= end) padBottom += h;
    total += h;
  }
  return { start, end, padTop, padBottom, total };
}

export function rowOffset(rows: readonly FlatRow[], index: number, rowH: number): number {
  let y = 0;
  for (let i = 0; i < index && i < rows.length; i++) y += rowHeight(rows[i], rowH);
  return y;
}
