type BudgetBridge = { swarmWakeBudget(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> };

function bridge(): BudgetBridge | undefined {
  const api = (typeof window !== 'undefined' ? (window as unknown as { spalestudio?: BudgetBridge }).spalestudio : undefined);
  return api && typeof api.swarmWakeBudget === 'function' ? api : undefined;
}

export function budgetKey(label: string): string {
  return label.trim().toLocaleLowerCase();
}

export interface BudgetThresholds { maxWakes: number; maxRespawns: number }
export interface BudgetDecision {
  allowed: boolean;
  phase?: string;
  token?: string;
  thresholds?: BudgetThresholds;
  code?: string;
  witness?: LifetimeWitness;
}
export interface LifetimeWitness { generation: number; intent: number }
export interface BudgetView {
  wake: number; respawn: number; canWake: boolean; canRespawnMail: boolean;
  witness?: LifetimeWitness;
}

type Phase = 'pending' | 'active' | 'stopped' | 'unknown';
interface Slot { generation: number; windowEpoch: number }
interface Lifecycle {
  intent: number;
  phase: Phase;
  scopeId: string;
  slot?: Slot;
  lastRevision: number;
  starting?: Promise<boolean>;
  resets: number;
  newInFlight?: { done: Promise<void>; resets: number };
}
interface Reservation { workspaceId: string; scopeId: string; generation: number; windowEpoch: number; intent: number }

const DENY: BudgetDecision = Object.freeze({ allowed: false, code: 'bridge_unavailable' });

export type ChargeReason = 'respawn-mail' | 'respawn-wake';

class WakeBudget {
  private lives = new Map<string, Lifecycle>();
  private reservations = new Map<string, Reservation>();
  private opChains = new Map<string, Promise<unknown>>();
  private dropChain = new Map<string, Promise<unknown>>();
  private seq = 0;

  private chain<T>(workspaceId: string, lifetime: number, fn: () => Promise<T>): Promise<T> {
    const key = `${workspaceId}|${lifetime}`;
    const prev = this.opChains.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.opChains.set(key, tail);
    void tail.then(() => { if (this.opChains.get(key) === tail) this.opChains.delete(key); });
    return run;
  }

  private trackDrop<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.dropChain.get(workspaceId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.dropChain.set(workspaceId, tail);
    void tail.then(() => { if (this.dropChain.get(workspaceId) === tail) this.dropChain.delete(workspaceId); });
    return run;
  }

  private runOrdered<T>(workspaceId: string, scopeId: string, onNoSlot: T, body: (slot: Slot, intent: number) => Promise<T>): Promise<T> {
    if (!this.lives.has(workspaceId)) void this.start(workspaceId, scopeId);
    const l = this.lives.get(workspaceId);
    if (!l || (l.phase !== 'active' && l.phase !== 'pending')) return Promise.resolve(onNoSlot);
    const intent = l.intent;
    const starting = l.phase === 'pending' ? l.starting : undefined;
    return this.chain(workspaceId, intent, async () => {
      if (starting) await starting;
      const slot = this.liveSlot(workspaceId, intent);
      return slot ? body(slot, intent) : onNoSlot;
    });
  }

  private liveSlot(workspaceId: string, intent: number): Slot | undefined {
    const l = this.lives.get(workspaceId);
    return l && l.intent === intent && l.phase === 'active' && l.slot ? l.slot : undefined;
  }

  lifetimeLive(workspaceId: string, witness: LifetimeWitness | undefined): boolean {
    if (!witness) return false;
    const l = this.lives.get(workspaceId);
    return !!l && l.phase === 'active' && !!l.slot && l.slot.generation === witness.generation && l.intent === witness.intent;
  }

  private reqId(): string {
    this.seq += 1;
    return `wb-${Date.now()}-${this.seq}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private async call(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const api = bridge();
    if (!api) return { ok: false, code: 'bridge_unavailable' };
    try {
      return (await api.swarmWakeBudget(op, payload)) ?? { ok: false, code: 'no_result' };
    } catch (error) {
      return { ok: false, code: 'bridge_error', detail: String(error) };
    }
  }

  private thresholds(r: Record<string, unknown>): BudgetThresholds | undefined {
    const t = r.thresholds as { maxWakes?: unknown; maxRespawns?: unknown } | undefined;
    if (t && typeof t.maxWakes === 'number' && typeof t.maxRespawns === 'number') return { maxWakes: t.maxWakes, maxRespawns: t.maxRespawns };
    return undefined;
  }

  private life(workspaceId: string): Lifecycle {
    let l = this.lives.get(workspaceId);
    if (!l) { l = { intent: 0, phase: 'stopped', scopeId: '', lastRevision: 0, resets: 0 }; this.lives.set(workspaceId, l); }
    return l;
  }

  private async reconcileOrphan(workspaceId: string, scopeId: string, generation: number, windowEpoch: number): Promise<void> {
    const before = this.lives.get(workspaceId)?.resets;
    const r = await this.call('Drop', { workspaceId, scopeId, generation, windowEpoch });
    const l = this.lives.get(workspaceId);
    if (l && l.phase !== 'active' && l.resets === before && typeof r.revision === 'number') l.lastRevision = r.revision;
  }

  async start(workspaceId: string, scopeId: string): Promise<boolean> {
    if (!bridge()) return false;
    const l = this.life(workspaceId);
    const myIntent = ++l.intent;
    l.phase = 'pending';
    l.scopeId = scopeId;
    const priorDrops = this.dropChain.get(workspaceId);
    const priorNew = l.newInFlight && l.newInFlight.resets === l.resets ? l.newInFlight.done : undefined;
    const run = async (): Promise<boolean> => {
      if (priorDrops) await priorDrops;
      if (priorNew) await priorNew;
      if (l.intent !== myIntent) return false;
      const expected = l.lastRevision;
      const epoch = await this.call('CurrentEpoch', {});
      if (epoch.ok !== true || typeof epoch.windowEpoch !== 'number') {
        if (l.intent === myIntent) l.phase = 'unknown';
        return false;
      }
      const windowEpoch = epoch.windowEpoch;
      if (l.intent !== myIntent) return false;
      let settled!: () => void;
      const inFlight = { done: new Promise<void>((resolve) => { settled = resolve; }), resets: l.resets };
      l.newInFlight = inFlight;
      let orphan: Promise<void> | undefined;
      try {
        const r = await this.call('New', { workspaceId, scopeId, windowEpoch, generation: expected, id: this.reqId() });
        if (l.intent !== myIntent) {
          if (r.ok === true && typeof r.generation === 'number') {
            const generation = r.generation;
            orphan = this.trackDrop(workspaceId, () => this.reconcileOrphan(workspaceId, scopeId, generation, windowEpoch));
          }
          return false;
        }
        if (r.ok === true && typeof r.generation === 'number') {
          l.phase = 'active';
          l.slot = { generation: r.generation, windowEpoch };
          l.lastRevision = r.generation;
          return true;
        }
        l.phase = 'unknown';
        return false;
      } finally {
        if (l.newInFlight === inFlight) l.newInFlight = undefined;
        if (orphan) void orphan.then(settled, settled); else settled();
      }
    };
    const p = run();
    l.starting = p;
    return p;
  }

  async drop(workspaceId: string, scopeId: string): Promise<void> {
    const l = this.lives.get(workspaceId);
    if (!l) return;
    l.intent += 1;
    const active = l.phase === 'active' ? l.slot : undefined;
    l.phase = 'stopped';
    l.slot = undefined;
    if (!active) return;
    const resets = l.resets;
    await this.trackDrop(workspaceId, async () => {
      const r = await this.call('Drop', { workspaceId, scopeId, generation: active.generation, windowEpoch: active.windowEpoch });
      if (typeof r.revision === 'number' && l.resets === resets) l.lastRevision = r.revision;
    });
  }

  forget(workspaceId: string): void {
    const l = this.lives.get(workspaceId);
    if (!l) return;
    l.intent += 1;
    l.resets += 1;
    l.phase = 'stopped';
    l.slot = undefined;
    l.lastRevision = 0;
  }

  async reserveWake(workspaceId: string, scopeId: string, label: string): Promise<BudgetDecision> {
    const id = this.reqId();
    return this.runOrdered<BudgetDecision>(workspaceId, scopeId, DENY, async (slot, myIntent) => {
      const r = await this.call('Reserve', { workspaceId, scopeId, generation: slot.generation, windowEpoch: slot.windowEpoch, id, label: budgetKey(label) });
      const witness: LifetimeWitness = { generation: slot.generation, intent: myIntent };
      if (this.lives.get(workspaceId)?.intent !== myIntent) {
        if (r.allowed === true) void this.call('Cancel', { workspaceId, scopeId, generation: slot.generation, windowEpoch: slot.windowEpoch, id });
        return { allowed: false, code: 'stale_lifetime', witness };
      }
      if (r.allowed === true) this.reservations.set(id, { workspaceId, scopeId, generation: slot.generation, windowEpoch: slot.windowEpoch, intent: myIntent });
      return { allowed: r.allowed === true, phase: r.phase as string | undefined, token: r.allowed === true ? id : undefined, thresholds: this.thresholds(r), code: r.ok === false ? (r.code as string) : undefined, witness };
    });
  }

  tokenLive(token: string | undefined): boolean {
    if (!token) return false;
    const res = this.reservations.get(token);
    if (!res) return false;
    const l = this.lives.get(res.workspaceId);
    return !!l && l.phase === 'active' && !!l.slot && l.slot.generation === res.generation && l.intent === res.intent;
  }

  async commit(token: string): Promise<void> {
    const res = this.reservations.get(token);
    if (!res) return;
    const r = await this.chain(res.workspaceId, res.intent, () => this.call('Commit', { workspaceId: res.workspaceId, scopeId: res.scopeId, generation: res.generation, windowEpoch: res.windowEpoch, id: token }));
    if (r.committed === true || (r.ok === true && r.code === undefined)) this.reservations.delete(token);
  }

  async cancel(token: string): Promise<void> {
    const res = this.reservations.get(token);
    if (!res) return;
    const r = await this.chain(res.workspaceId, res.intent, () => this.call('Cancel', { workspaceId: res.workspaceId, scopeId: res.scopeId, generation: res.generation, windowEpoch: res.windowEpoch, id: token }));
    if (r.refunded !== undefined || (r.ok === true && r.code === undefined)) this.reservations.delete(token);
  }

  async charge(workspaceId: string, scopeId: string, label: string, reason: ChargeReason): Promise<BudgetDecision> {
    return this.runOrdered<BudgetDecision>(workspaceId, scopeId, DENY, async (slot, intent) => {
      const witness: LifetimeWitness = { generation: slot.generation, intent };
      const r = await this.call('Charge', { workspaceId, scopeId, generation: slot.generation, windowEpoch: slot.windowEpoch, id: this.reqId(), reason, label: budgetKey(label) });
      return { allowed: r.allowed === true, thresholds: this.thresholds(r), code: r.ok === false ? (r.code as string) : undefined, witness };
    });
  }

  async progress(workspaceId: string, scopeId: string, label: string): Promise<void> {
    const l = this.lives.get(workspaceId);
    if (!l || (l.phase !== 'active' && l.phase !== 'pending')) return;
    const intent = l.intent;
    const starting = l.phase === 'pending' ? l.starting : undefined;
    await this.chain(workspaceId, intent, async () => {
      if (starting) await starting;
      const slot = this.liveSlot(workspaceId, intent);
      if (!slot) return;
      await this.call('Progress', { workspaceId, scopeId, generation: slot.generation, windowEpoch: slot.windowEpoch, label: budgetKey(label) });
    });
  }

  async view(workspaceId: string, scopeId: string, label: string): Promise<BudgetView> {
    const EMPTY: BudgetView = { wake: 0, respawn: 0, canWake: false, canRespawnMail: false };
    return this.runOrdered<BudgetView>(workspaceId, scopeId, EMPTY, async (slot, intent) => {
      const r = await this.call('Query', { workspaceId, scopeId, generation: slot.generation, label: budgetKey(label) });
      return {
        wake: typeof r.wake === 'number' ? r.wake : 0,
        respawn: typeof r.respawn === 'number' ? r.respawn : 0,
        canWake: r.canWake === true,
        canRespawnMail: r.canRespawnMail === true,
        witness: { generation: slot.generation, intent },
      };
    });
  }

  async snapshot(workspaceId: string, scopeId: string): Promise<{ thresholds?: BudgetThresholds; byLabel: Record<string, { wake: number; respawn: number; wakeSuppressed: boolean; respawnSuppressed: boolean }> }> {
    const l = this.lives.get(workspaceId);
    if (!l || l.phase !== 'active' || !l.slot) return { byLabel: {} };
    const r = await this.call('Snapshot', { workspaceId, scopeId, generation: l.slot.generation });
    return { thresholds: this.thresholds(r), byLabel: (r.byLabel as Record<string, { wake: number; respawn: number; wakeSuppressed: boolean; respawnSuppressed: boolean }>) ?? {} };
  }

  async suppressedText(workspaceId: string, scopeId: string, kind: 'wake' | 'respawn'): Promise<string | undefined> {
    const snap = await this.snapshot(workspaceId, scopeId);
    const t = snap.thresholds;
    if (!t) return undefined;
    return kind === 'respawn'
      ? `Studio stopped restarting it: ${t.maxRespawns} restarts, no progress`
      : `Studio stopped waking it: ${t.maxWakes} nudges, no progress`;
  }
}

export const wakeBudget = new WakeBudget();
