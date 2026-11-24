import React from 'react';
import { useCliPreparationStore } from '../../stores/cli-preparation-store';
import { agentDisplayName } from '../../../shared/agent-clis';

export function CliPreparationNotice() {
  const active = useCliPreparationStore(state => state.active);
  const progress = Object.values(active).find(item => item.state === 'updating');
  if (!progress) return null;
  const percent = typeof progress.progress === 'number' && Number.isFinite(progress.progress)
    ? Math.max(0, Math.min(100, Math.floor(progress.progress))) : null;
  const label = progress.progressKind === 'bytes' ? 'download' : 'update steps';
  return <aside role="status" aria-live="polite" style={{ position: 'fixed', bottom: 36, left: 20,
    zIndex: 1200, maxWidth: 400, padding: '12px 16px', borderRadius: 8, pointerEvents: 'none',
    background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border-primary)', boxShadow: '0 4px 20px #0004' }}>
    <strong>Updating {agentDisplayName(progress.agent)}{progress.version ? ` to ${progress.version}` : ''}</strong>
    <div style={{ fontSize: 12, marginTop: 5 }}>{progress.message || 'Preparing the update...'}{percent !== null ? ` · ${percent}% ${label}` : ''}</div>
    <progress aria-label={`${agentDisplayName(progress.agent)} ${label}`} max={100} value={percent ?? undefined}
      style={{ display: 'block', width: '100%', height: 5, marginTop: 9, accentColor: 'var(--accent-primary)' }} />
  </aside>;
}
