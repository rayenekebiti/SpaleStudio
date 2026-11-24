export type EntityKind = 'space' | 'swarm' | 'board';

export const ENTITY_LABEL: Record<EntityKind, string> = { space: 'Space', swarm: 'Swarm', board: 'Board' };

export function entityNameKey(name: string | null | undefined): string {
  return (name ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase().normalize('NFC');
}

export function cleanEntityName(name: string | null | undefined): string {
  return (name ?? '').normalize('NFC').trim();
}

export interface NamedEntity { id?: string | null; name: string }

export function entityNamedLike<T extends NamedEntity>(items: readonly T[], name: string, exceptId?: string | null): T | undefined {
  const wanted = entityNameKey(name);
  if (!wanted) return undefined;
  return items.find(item => (exceptId == null || item.id !== exceptId) && entityNameKey(item.name) === wanted);
}

export function freeEntityName(items: readonly NamedEntity[], wanted: string, exceptId?: string | null, fallback = 'Untitled'): string {
  const used = new Set(items.filter(item => exceptId == null || item.id !== exceptId).map(item => entityNameKey(item.name)));
  const clean = cleanEntityName(wanted) || fallback;
  if (!used.has(entityNameKey(clean))) return clean;
  const base = clean.replace(/\s+\d+$/u, '') || fallback;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!used.has(entityNameKey(candidate))) return candidate;
  }
}

export function duplicateEntityNameMessage(kind: EntityKind, name: string): string {
  return `A ${ENTITY_LABEL[kind]} named "${cleanEntityName(name)}" already exists.`;
}

export function entityNameError(kind: EntityKind, items: readonly NamedEntity[], name: string, exceptId?: string | null): string | null {
  if (exceptId != null) {
    const own = items.find(item => item.id === exceptId);
    if (own && entityNameKey(own.name) === entityNameKey(name)) return null;
  }
  return entityNamedLike(items, name, exceptId) ? duplicateEntityNameMessage(kind, name) : null;
}


export function entityOwnerKey(kind: EntityKind, id: string): string {
  return `${kind}:${id}`;
}

const OWNER_RE = /^(space|swarm|board):([A-Za-z0-9_.:-]{1,160})$/;

export function parseEntityOwnerKey(key: unknown): { kind: EntityKind; id: string } | null {
  if (typeof key !== 'string') return null;
  const m = OWNER_RE.exec(key);
  return m ? { kind: m[1] as EntityKind, id: m[2] } : null;
}

export function foreignHistoryMessage(kind: EntityKind): string {
  return `This saved ${ENTITY_LABEL[kind]} history belongs to something else, so it was not opened.`;
}
