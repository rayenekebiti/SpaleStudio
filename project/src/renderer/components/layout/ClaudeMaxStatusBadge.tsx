import React, { useEffect } from 'react';
import {
  useSpaleSettingsStore,
  ensureSpaleSettingsSubscriptions,
} from '../../stores/spale-settings-store';


interface ClaudeMaxStatusBadgeProps {
  variant?: 'compact' | 'full';
  className?: string;
}

const LABELS: Record<'connected' | 'not-detected' | 'error', string> = {
  connected: 'Claude Max',
  'not-detected': 'Disconnected',
  error: 'Claude error',
};

const LinkMark: React.FC<{ status: 'connected' | 'not-detected' | 'error' }> = ({ status }) => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    className="claude-max-badge-mark"
    aria-hidden="true"
  >
    {status === 'not-detected' ? (
      <>
        <circle cx="8" cy="8" r="2.4" />
        <path d="M3.6 5.2A5 5 0 0 0 3.6 10.8" strokeDasharray="1.6 2" />
        <path d="M12.4 5.2a5 5 0 0 1 0 5.6" strokeDasharray="1.6 2" />
      </>
    ) : (
      <>
        <circle cx="8" cy="8" r="2.4" fill="currentColor" stroke="none" />
        <path d="M3.9 5.4a4.6 4.6 0 0 0 0 5.2" />
        <path d="M12.1 5.4a4.6 4.6 0 0 1 0 5.2" />
        {status === 'error' && <path d="M3.5 12.5 12.5 3.5" strokeWidth="1.6" />}
      </>
    )}
  </svg>
);

export const ClaudeMaxStatusBadge: React.FC<ClaudeMaxStatusBadgeProps> = ({
  variant = 'compact',
  className,
}) => {
  const { status, message, version } = useSpaleSettingsStore((s) => s.claudeCodeStatus);
  const refresh = useSpaleSettingsStore((s) => s.refreshClaudeCodeStatus);

  useEffect(() => {
    ensureSpaleSettingsSubscriptions();
    void refresh();
  }, [refresh]);

  const label = LABELS[status];

  const title =
    status === 'connected'
      ? `Claude Max connected${version ? ` — ${version}` : ''} via the official Claude CLI`
      : status === 'error'
        ? message || 'Claude Code reported an error'
        : message || 'Claude Code CLI not detected — sign in with the official `claude` CLI';

  return (
    <div
      className={`claude-max-badge is-${status}${className ? ` ${className}` : ''}`}
      title={title}
      role="status"
      aria-label={`${label}: ${title}`}
    >
      <LinkMark status={status} />
      <span className="claude-max-badge-label">
        {variant === 'full' ? label : 'Claude'}
      </span>
    </div>
  );
};
