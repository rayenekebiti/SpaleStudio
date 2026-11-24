function makeWakeBudgetStub(options = {}) {
  const maxWakes = options.maxWakes ?? 3, maxRespawns = options.maxRespawns ?? 2;
  const thresholds = { maxWakes, maxRespawns };
  const W = { generation: 1, intent: 1 };
  const wake = new Map(), respawn = new Map(), pending = new Map(), tokens = new Map(), calls = [];
  let seq = 0, denyAll = false;
  const K = (ws, label) => ws + '|' + String(label).trim().toLocaleLowerCase();
  const n = (m, k) => m.get(k) ?? 0;
  const note = (op, args) => { calls.push([op, ...args]); };
  return {
    calls,
    deny(on = true) { denyAll = on; },
    wakesOf: (ws, label) => n(wake, K(ws, label)),
    start: async (...a) => { note('start', a); return true; },
    drop: async (...a) => { note('drop', a); },
    forget: (...a) => { note('forget', a); },
    lifetimeLive: (_ws, w) => !!w && w.generation === W.generation && w.intent === W.intent,
    tokenLive: (t) => !!t && tokens.has(t),
    reserveWake: async (ws, scope, label) => {
      note('reserveWake', [ws, scope, label]); const k = K(ws, label);
      if (denyAll || n(wake, k) + n(pending, k) >= maxWakes) return { allowed: false, phase: 'denied', thresholds, witness: W };
      pending.set(k, n(pending, k) + 1); const token = 'stub-' + (++seq); tokens.set(token, k);
      return { allowed: true, phase: 'pending', token, thresholds, witness: W };
    },
    commit: async (t) => { note('commit', [t]); const k = tokens.get(t); if (!k) return; tokens.delete(t); pending.set(k, Math.max(0, n(pending, k) - 1)); wake.set(k, n(wake, k) + 1); },
    cancel: async (t) => { note('cancel', [t]); const k = tokens.get(t); if (!k) return; tokens.delete(t); pending.set(k, Math.max(0, n(pending, k) - 1)); },
    charge: async (ws, scope, label, reason) => {
      note('charge', [ws, scope, label, reason]); const k = K(ws, label), w = n(wake, k) + n(pending, k);
      if (denyAll) return { allowed: false, thresholds, witness: W };
      if (reason === 'respawn-mail') {
        if (n(respawn, k) >= maxRespawns || w >= maxWakes) return { allowed: false, thresholds, witness: W };
        respawn.set(k, n(respawn, k) + 1); wake.set(k, n(wake, k) + 1); return { allowed: true, thresholds, witness: W };
      }
      if (w >= maxWakes) return { allowed: false, thresholds, witness: W };
      wake.set(k, n(wake, k) + 1); return { allowed: true, thresholds, witness: W };
    },
    progress: async (ws, scope, label) => { note('progress', [ws, scope, label]); const k = K(ws, label); wake.set(k, 0); respawn.set(k, 0); },
    view: async (ws, scope, label) => {
      note('view', [ws, scope, label]); const k = K(ws, label), w = n(wake, k), r = n(respawn, k);
      return { wake: w, respawn: r, canWake: !denyAll && w < maxWakes, canRespawnMail: !denyAll && r < maxRespawns && w < maxWakes, witness: W };
    },
    snapshot: async () => ({ thresholds, byLabel: {} }),
    suppressedText: async (_ws, _scope, kind) => (kind === 'respawn' ? `Studio stopped restarting it: ${maxRespawns} restarts, no progress` : `Studio stopped waking it: ${maxWakes} nudges, no progress`),
  };
}

module.exports = { makeWakeBudgetStub };
