import type { SpvTerminalConfig, WorkspaceData } from '../../shared/types';
import { entityOwnerKey, foreignHistoryMessage, type EntityKind } from '../../shared/entity-names';
import { withWorkspaceTerminalHistory } from './workspace-terminal-history';

type Jslog = (level: string, message: string) => unknown;

export function isolationLog(message: string): void {
  const line = message.replace(/[\r\n]+/g, ' ').slice(0, 600);
  try { console.warn('[isolation] ' + line); } catch { }
  const log = (globalThis as { spalestudio?: { jslog?: Jslog } }).spalestudio?.jslog;
  if (typeof log !== 'function') return;
  try { void Promise.resolve(log('isolation', line)).catch(() => {}); } catch { }
}

export interface OwnedRecord { id?: unknown; workspaceId?: unknown; projectId?: unknown; ownerKey?: unknown; entityKind?: unknown }

export function ownerMismatch(kind: EntityKind, id: string, record: OwnedRecord | null | undefined, idField: 'id' | 'workspaceId' | 'projectId' = 'id'): string | null {
  if (!id) return 'no id was asked for';
  if (!record || typeof record !== 'object') return 'the record is missing';
  const own = record[idField];
  if (typeof own !== 'string' || !own) return `the record has no ${idField}`;
  if (own !== id) return `the record belongs to ${kind}:${own}`;
  if (record.ownerKey != null && record.ownerKey !== entityOwnerKey(kind, id)) return `the record is owned by ${String(record.ownerKey)}`;
  if (record.entityKind != null && record.entityKind !== kind) return `the record is a ${String(record.entityKind)}`;
  return null;
}

export function refuseForeignHistory(kind: EntityKind, id: string, reason: string, where: string, notify?: (message: string) => void): void {
  isolationLog(`refused ${entityOwnerKey(kind, id)} at ${where}: ${reason}`);
  notify?.(foreignHistoryMessage(kind));
}

export function acceptOwnedRecord(kind: EntityKind, id: string, record: OwnedRecord | null | undefined, where: string,
  notify?: (message: string) => void, idField: 'id' | 'workspaceId' | 'projectId' = 'id'): boolean {
  const reason = ownerMismatch(kind, id, record, idField);
  if (!reason) return true;
  refuseForeignHistory(kind, id, reason, where, notify);
  return false;
}


export type HistoryClaim = (owner: string, keys: string[]) => Promise<{ ok: boolean; refused?: string[]; error?: string }>;

const claimApi = (): HistoryClaim | undefined =>
  (globalThis as { spalestudio?: { terminalHistoryClaim?: HistoryClaim } }).spalestudio?.terminalHistoryClaim;

export class HistoryOwnershipUnavailable extends Error {
  readonly code = 'HISTORY_OWNERSHIP_UNAVAILABLE';
}

export async function foreignHistoryKeys(owner: string, keys: readonly string[], claim: HistoryClaim | undefined = claimApi()): Promise<Set<string>> {
  const wanted = [...new Set(keys.filter(key => typeof key === 'string' && key.length > 0))];
  if (wanted.length === 0) return new Set();
  if (!claim) { isolationLog(`history ownership for ${owner} could not be checked: this shell has no claim call`); return new Set(); }
  let result: Awaited<ReturnType<HistoryClaim>>;
  try { result = await claim(owner, wanted); }
  catch (error) { isolationLog(`history ownership for ${owner} could not be checked: ${String(error)}`); throw new HistoryOwnershipUnavailable(String(error)); }
  if (!result?.ok) {
    isolationLog(`history ownership for ${owner} could not be checked: ${result?.error || 'no answer'}`);
    throw new HistoryOwnershipUnavailable(result?.error || 'no answer');
  }
  return new Set((result.refused ?? []).filter(key => wanted.includes(key)));
}

export function ownsHistory(kind: EntityKind, id: string | null | undefined): id is string {
  return !!id && !(kind === 'space' && (id.startsWith('live-') || id === 'default'));
}

export function withoutForeignHistory<T extends Partial<SpvTerminalConfig>>(config: T, newKey: () => string = () => crypto.randomUUID()): T {
  return { ...config, historyKey: newKey(), archiveId: undefined, conversationId: undefined, scrollback: undefined };
}

export const SPACE_UNCHECKED_MESSAGE = 'This Space was not opened because SpaleStudio could not check that its terminal history is its own. Try again in a moment.';
export const SPACE_RESTORE_UNCHECKED_MESSAGE = 'The terminals of this Space were not started because SpaleStudio could not check that their history is this Space’s own. Open the Space again in a moment.';

export async function ownedSpaceRecord<T extends WorkspaceData>(id: string, loaded: T, where: string,
  notify?: (message: string) => void, claim?: HistoryClaim, newKey?: () => string): Promise<{ data: T } | { refused: string }> {
  if (!acceptOwnedRecord('space', id, loaded, where, notify)) return { refused: 'owner' };
  const data = await withWorkspaceTerminalHistory(loaded);
  if (!data.terminalConfigs?.length) return { data };
  try {
    return { data: { ...data, terminalConfigs: await claimTerminalHistory('space', id, data.terminalConfigs, where, notify, claim, newKey) } };
  } catch (error) {
    if (!(error instanceof HistoryOwnershipUnavailable)) throw error;
    notify?.(SPACE_UNCHECKED_MESSAGE);
    return { refused: 'unchecked' };
  }
}

export async function claimTerminalHistory<T extends Partial<SpvTerminalConfig>>(kind: EntityKind, id: string, configs: readonly T[], where: string,
  notify?: (message: string) => void, claim?: HistoryClaim, newKey?: () => string): Promise<T[]> {
  if (!ownsHistory(kind, id)) return [...configs];
  const owner = entityOwnerKey(kind, id);
  const foreign = await foreignHistoryKeys(owner, configs.map(config => config.historyKey ?? ''), claim ?? claimApi());
  if (foreign.size === 0) return [...configs];
  isolationLog(`refused ${foreign.size} terminal history line(s) for ${owner} at ${where}: ${[...foreign].join(', ')}`);
  notify?.(`${foreign.size === 1 ? 'One terminal' : `${foreign.size} terminals`} in this ${kind === 'space' ? 'Space' : 'Swarm'} had history that belongs to something else. ${foreign.size === 1 ? 'It starts' : 'They start'} empty.`);
  return configs.map(config => config.historyKey && foreign.has(config.historyKey) ? withoutForeignHistory(config, newKey) : config);
}
