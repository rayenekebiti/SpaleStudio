import type { NotifyKind, NotifyTone } from './types';

export function storeType(kind: NotifyKind, promptKind?: 'permission' | 'choice'): string {
  switch (kind) {
    case 'needs-input': return promptKind === 'permission' ? 'permission-request' : 'notify-input';
    case 'error': return 'notify-error';
    case 'completed': return 'notify-done';
    case 'info': default: return 'notify-info';
  }
}


export function kindWord(type: string): string {
  switch (type) {
    case 'permission-request': return 'Permission';
    case 'notify-input': return 'Input needed';
    case 'storage-error': return 'Storage';
    case 'resource-pressure': return 'Resources';
    case 'notify-error': return 'Error';
    case 'notify-done': return 'Done';
    case 'notify-info': return 'Update';
    case 'build-complete':
    case 'build-success': return 'Build';
    case 'build-failed': return 'Build failed';
    case 'agent-complete': return 'Agent';
    case 'terminal-error': return 'Terminal';
    case 'security-warning': return 'Security';
    default: return '';
  }
}

export function kindOf(type: string): NotifyKind {
  switch (type) {
    case 'permission-request':
    case 'notify-input':
    case 'transfer-request':
    case 'security-warning':
      return 'needs-input';
    case 'storage-error':
    case 'notify-error':
    case 'build-failed':
    case 'terminal-error':
      return 'error';
    case 'notify-done':
    case 'build-complete':
    case 'build-success':
    case 'agent-complete':
    case 'transfer-complete':
      return 'completed';
    default:
      return 'info';
  }
}

export function kindClass(type: string): string {
  switch (type) {
    case 'permission-request': return 'kind-needs-input';
    case 'notify-input': return 'kind-needs-input';
    case 'storage-error':
    case 'notify-error':
    case 'build-failed':
    case 'terminal-error': return 'kind-error';
    case 'notify-done':
    case 'build-complete':
    case 'build-success': return 'kind-completed';
    case 'notify-info': return 'kind-info';
    case 'security-warning': return 'kind-needs-input';
    default: return 'kind-neutral';
  }
}

export function toneColor(tone: NotifyTone | undefined): string {
  switch (tone) {
    case 'coordinator': return 'var(--accent)';
    case 'builder': return 'var(--info)';
    case 'scout': return 'var(--success)';
    case 'reviewer': return 'var(--warning)';
    case 'verifier': return 'var(--role-verifier, var(--success))';
    case 'custom': return 'var(--text-tertiary)';
    default: return 'var(--text-primary)';
  }
}


export function timeAgo(ts: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - ts);
  if (diff < 10_000) return 'just now';
  if (diff < 60_000) return `${Math.round(diff / 1_000)}s ago`;
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
  return `${Math.round(diff / 86_400_000)}d ago`;
}
