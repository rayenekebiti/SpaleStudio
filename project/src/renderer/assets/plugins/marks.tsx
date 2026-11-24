import React from 'react';
import type { PluginMarkKind } from '../../components/plugins/catalogue';


const BODY: Record<PluginMarkKind, React.ReactNode> = {
  tasks: (
    <>
      <path d="M4 6.6 L6.1 8.7 L9.4 5" />
      <path d="M12.4 7 L20 7" />
      <path d="M4 13 L9.4 13" />
      <path d="M12.4 13 L20 13" />
      <path d="M4 19 L9.4 19" />
      <path d="M12.4 19 L20 19" />
    </>
  ),
  monitor: (
    <>
      <path d="M3 15.4 L7.2 15.4 L9.6 9.2 L12.6 18.4 L15 13.4 L21 13.4" />
      <circle cx="12.6" cy="18.4" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
  notes: (
    <>
      <path d="M5.5 3.5 L14.5 3.5 L19 8 L19 20.5 L5.5 20.5 Z" />
      <path d="M14.2 3.7 L14.2 8.3 L18.8 8.3" />
      <path d="M8.6 12.4 L15.4 12.4" />
      <path d="M8.6 16.2 L13.2 16.2" />
    </>
  ),
  payments: (
    <>
      <rect x="2.8" y="5" width="18.4" height="14" rx="2.8" />
      <path d="M2.8 10 L21.2 10" />
      <rect x="6" y="13.6" width="5.2" height="2" rx="1" fill="currentColor" stroke="none" />
    </>
  ),
  repo: (
    <>
      <circle cx="7.2" cy="5.6" r="2.3" />
      <circle cx="7.2" cy="18.4" r="2.3" />
      <circle cx="16.8" cy="9.2" r="2.3" />
      <path d="M7.2 7.9 L7.2 16.1" />
      <path d="M16.8 11.5 Q16.8 15 12.6 15.6 L9.4 16.1" />
    </>
  ),
  docs: (
    <>
      <path d="M12 6.6 Q9.4 4.4 3.6 4.9 L3.6 17.7 Q9.4 17.2 12 19.4 Q14.6 17.2 20.4 17.7 L20.4 4.9 Q14.6 4.4 12 6.6 Z" />
      <path d="M12 6.6 L12 19.4" />
    </>
  ),
  browser: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.8" />
      <path d="M3 9.2 L21 9.2" />
      <circle cx="6.4" cy="6.9" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="9.2" cy="6.9" r="0.85" fill="currentColor" stroke="none" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="6.2" rx="7.6" ry="3" />
      <path d="M4.4 6.2 L4.4 17.8 Q4.4 20.8 12 20.8 Q19.6 20.8 19.6 17.8 L19.6 6.2" />
      <path d="M4.4 12 Q4.4 15 12 15 Q19.6 15 19.6 12" />
    </>
  ),
};

export const PluginMark: React.FC<{ kind: PluginMarkKind; size?: number; className?: string }> = ({
  kind, size = 20, className,
}) => (
  <svg
    viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}
  >
    {BODY[kind]}
  </svg>
);
