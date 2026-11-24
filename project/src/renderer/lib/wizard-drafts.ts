export interface WizardDraft<T> {
  v: number;
  projectId: string | null;
  savedAt: number;
  value: T;
}

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const SWARM_WIZARD_DRAFT_KEY = 'spale.draft.swarm-wizard';
export const SPACE_WIZARD_DRAFT_KEY = 'spale.draft.space-wizard';

export function loadDraft<T>(key: string, version: number, projectId: string | null, now = Date.now(), maxAgeMs = MAX_AGE_MS): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<WizardDraft<T>>;
    if (!d || d.v !== version || typeof d.savedAt !== 'number') return null;
    if (now - d.savedAt > maxAgeMs) return null;
    if ((d.projectId ?? null) !== projectId) return null;
    return d.value ?? null;
  } catch {
    return null;
  }
}

export function saveDraft<T>(key: string, version: number, projectId: string | null, value: T): boolean {
  try {
    const d: WizardDraft<T> = { v: version, projectId, savedAt: Date.now(), value };
    localStorage.setItem(key, JSON.stringify(d));
    return true;
  } catch { return false; }
}

export function clearDraft(key: string): void {
  try { localStorage.removeItem(key); } catch { }
}

export function hasDraft(key: string, version: number, projectId: string | null): boolean {
  return loadDraft<unknown>(key, version, projectId) !== null;
}

export function hasOpenDraft(key: string, version: number, projectId: string | null): boolean {
  const d = loadDraft<{ parked?: boolean }>(key, version, projectId);
  return d !== null && !d.parked;
}
