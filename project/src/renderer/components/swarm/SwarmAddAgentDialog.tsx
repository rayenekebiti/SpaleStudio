import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AgentSlotRow, supportsAutoApprove, supportsPlanMode, type Slot } from './AgentSlotRow';
import { useSwarmStyles } from './swarm-styles';
import { ROLE_LABEL, type SwarmRecord } from '../../lib/swarm/types';
import { addedAgentConfig } from '../../lib/swarm/prompts';
import { swarmController } from '../../lib/swarm/controller';
import { useResourceStore } from '../../stores/resource-store';
import { t } from '../../lib/i18n';
import { useOwnerDocument } from '../../lib/owner-document';

const text = t;

const styles = `
.swadd-veil { position:fixed; inset:0; z-index:var(--z-modal,1000); display:grid; place-items:center; background:color-mix(in srgb,var(--bg-primary) 80%,transparent); }
.swadd-card { box-sizing:border-box; width:min(720px,94vw); max-height:90vh; overflow:auto; padding:24px; border:1px solid var(--border-primary); border-radius:var(--radius-xl,16px); background:var(--bg-secondary); color:var(--text-primary); font-size:var(--text-md,14px); }
.swadd-card h2 { margin:0 0 18px; font-size:1.25em; }
.swadd-report { display:grid; gap:6px; margin-top:16px; }
.swadd-report select { font:inherit; padding:10px; border:1px solid var(--border-primary); border-radius:6px; background:var(--bg-primary); color:var(--text-primary); }
.swadd-actions { display:flex; gap:10px; justify-content:flex-end; margin-top:20px; }
.swadd-actions button { font:inherit; padding:10px 14px; border:1px solid var(--border-primary); border-radius:6px; color:var(--text-primary); background:var(--bg-primary); cursor:pointer; }
.swadd-actions button:disabled { opacity:.55; cursor:default; }
.swadd-card fieldset { margin:0; padding:0; border:0; min-width:0; }
.swadd-card :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
`;

export const SwarmAddAgentDialog: React.FC<{ swarm: SwarmRecord; onClose: () => void }> = ({ swarm, onClose }) => {
  const ownerDocument = useOwnerDocument();
  useSwarmStyles();
  const card = useRef<HTMLDivElement>(null);
  const adding = useRef(false);
  const [slot, setSlot] = useState<Slot>(() => ({ id: 'new-agent', role: 'builder', agentType: swarm.agents.find((a) => a.role === 'builder')?.agentType ?? 'claude', autoApprove: swarm.agents.some((a) => a.autoApprove) }));
  const [replyTo, setReplyTo] = useState(() => swarm.agents.find((a) => a.role === 'coordinator')?.label ?? swarm.agents[0]?.label ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const maximum = useResourceStore((s) => s.snapshot?.settings.maxLogicalAgents ?? 100);
  const full = swarm.agents.length >= maximum;
  useEffect(() => {
    const previous = ownerDocument.activeElement as HTMLElement | null;
    card.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  const update = (patch: Partial<Slot>) => setSlot((old) => {
    const next = { ...old, ...patch };
    if (patch.agentType) {
      next.autoApprove = next.autoApprove && supportsAutoApprove(next.agentType);
      if (!supportsPlanMode(next.agentType)) next.launchMode = 'normal';
    }
    return next;
  });
  const add = async () => {
    if (adding.current || full) return;
    const cfg = { ...slot, label: slot.label?.trim() || ROLE_LABEL[slot.role], replyTo };
    try { addedAgentConfig(cfg, swarm.agents); } catch (e) { setError((e as Error).message); return; }
    adding.current = true;
    setPending(true); setError('');
    try {
      const id = await swarmController.addAgent(swarm.workspaceId, cfg);
      if (id) onClose(); else setError(text('swarm.add.failed'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e || text('swarm.add.failed')));
    } finally { adding.current = false; setPending(false); }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!card.current?.contains(e.target as Node)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!pending) onClose(); }
    if (e.key !== 'Tab') return;
    const items = Array.from(card.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled)'));
    if (e.shiftKey && (e.target === items[0] || e.target === card.current)) { e.preventDefault(); items.at(-1)?.focus(); }
    else if (!e.shiftKey && (e.target === items.at(-1) || e.target === card.current)) { e.preventDefault(); items[0]?.focus(); }
  };
  return createPortal(<div className="swadd-veil"><style>{styles}</style>
    <div ref={card} className="swadd-card" role="dialog" aria-modal="true" aria-labelledby="swadd-title" tabIndex={-1} onKeyDown={onKey}>
      <h2 id="swadd-title">{text('swarm.add.title')}</h2>
      <fieldset disabled={pending}>
        <AgentSlotRow slot={slot} index={swarm.agents.length} expanded canRemove={false} showIdentity onToggle={() => {}} onRemove={() => {}} onUpdate={update} />
        <label className="swadd-report">{text('swarm.add.reportsTo')}
          <select value={replyTo} onChange={(e) => setReplyTo(e.target.value)} aria-label={text('swarm.add.reportsToAgent')}>
            {swarm.agents.map((a) => <option key={a.id} value={a.label}>{a.label}</option>)}
          </select>
        </label>
      </fieldset>
      {full && <p role="alert">{text('swarm.add.limit', { count: maximum })}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="swadd-actions">
        <button type="button" disabled={pending} onClick={onClose}>{text('common.cancel')}</button>
        <button type="button" disabled={pending || full} onClick={() => void add()}>{text(pending ? 'swarm.add.starting' : 'swarm.add.submit')}</button>
      </div>
    </div>
  </div>, ownerDocument.body);
};
