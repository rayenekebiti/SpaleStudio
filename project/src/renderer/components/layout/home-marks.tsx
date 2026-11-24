import React from 'react';


export type MarkKind =
  | 'code' | 'space' | 'swarm' | 'chat' | 'board' | 'memory' | 'emulator' | 'home'
  | 'skills' | 'dashboard' | 'routines' | 'plugins';

const BODY: Record<MarkKind, React.ReactNode> = {
  code: (
    <>
      <path d="M8.3 7.2 L3.6 12 L8.3 16.8" />
      <path d="M15.7 7.2 L20.4 12 L15.7 16.8" />
      <path d="M13.7 5.4 L10.3 18.6" strokeWidth={2.4} />
    </>
  ),
  space: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="3" />
      <path d="M6.8 9 L10 12 L6.8 15" />
      <rect x="13.4" y="8" width="5" height="8" rx="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  swarm: (
    <>
      <path d="M20.31 13.2 Q21 12 20.31 10.8 L17.19 5.41 Q16.5 4.21 15.11 4.21 L8.89 4.21 Q7.5 4.21 6.81 5.41 L3.69 10.8 Q3 12 3.69 13.2 L6.81 18.59 Q7.5 19.79 8.89 19.79 L15.11 19.79 Q16.5 19.79 17.19 18.59 Z" />
      <circle cx="12" cy="8.4" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="8.88" cy="13.8" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="15.12" cy="13.8" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  chat: (
    <>
      <path d="M5.1 3.9 L13.9 3.9 Q16.5 3.9 16.5 6.5 L16.5 11.7 Q16.5 14.3 13.9 14.3 L9.4 14.3 L5.9 17.4 L5.9 14.3 L5.1 14.3 Q2.5 14.3 2.5 11.7 L2.5 6.5 Q2.5 3.9 5.1 3.9 Z" />
      <path d="M18.6 9 Q21.5 9 21.5 11.9 L21.5 15.2 Q21.5 18.1 18.6 18.1 L18.1 18.1 L18.1 20.9 L14.9 18.1 L12.1 18.1 Q10.1 18.1 9.7 16.6 L13.9 16.6 Q18.8 16.6 18.8 11.7 L18.8 9 Z" fill="currentColor" stroke="none" />
    </>
  ),
  board: (
    <>
      <rect x="8.25" y="3.3" width="7.5" height="3.8" rx="1.5" transform="rotate(-12 12 5.2)" />
      <rect x="3" y="10.8" width="7.5" height="9.7" rx="1.9" />
      <rect x="13.5" y="14" width="7.5" height="6.5" rx="1.9" />
    </>
  ),
  memory: (
    <>
      <path d="M6.1 3.5 L17.9 3.5 Q20.5 3.5 20.5 6.1 L20.5 14.2 L14.2 20.5 L6.1 20.5 Q3.5 20.5 3.5 17.9 L3.5 6.1 Q3.5 3.5 6.1 3.5 Z" />
      <path d="M14.2 14.2 L20.5 14.2 L14.2 20.5 Z" fill="currentColor" stroke="none" />
    </>
  ),
  emulator: (
    <>
      <rect x="6" y="3" width="12" height="18" rx="3.2" />
      <path d="M10.4 6.4 L13.6 6.4" />
      <path d="M10.6 9.8 L15 12.9 L10.6 16 Z" fill="currentColor" stroke="none" />
    </>
  ),
  home: (
    <>
      <path d="M3 20.5 L3 11.5 L12 3.5 L21 11.5 L21 20.5 Z" />
      <circle cx="12" cy="15.4" r="1.9" fill="currentColor" stroke="none" />
    </>
  ),
  skills: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3.6" />
      <path d="M12 7.1 C12 9.81 14.19 12 16.9 12 C14.19 12 12 14.19 12 16.9 C12 14.19 9.81 12 7.1 12 C9.81 12 12 9.81 12 7.1 Z" fill="currentColor" stroke="none" />
    </>
  ),
  dashboard: (
    <>
      <rect x="3" y="3.5" width="8.5" height="6.5" rx="1.8" />
      <rect x="13.5" y="3.5" width="7.5" height="11" rx="1.8" />
      <rect x="3" y="12" width="8.5" height="8.5" rx="1.8" />
      <rect x="13.5" y="16.5" width="7.5" height="4" rx="1.8" fill="currentColor" stroke="none" />
    </>
  ),
  routines: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 12 L12 7.2" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
  plugins: (
    <>
      <rect x="8.5" y="2.9" width="1.9" height="4.6" rx="0.95" fill="currentColor" stroke="none" />
      <rect x="13.6" y="2.9" width="1.9" height="4.6" rx="0.95" fill="currentColor" stroke="none" />
      <path d="M5.8 7.5 L18.2 7.5 L18.2 11.6 Q18.2 15.6 14.2 15.6 L9.8 15.6 Q5.8 15.6 5.8 11.6 Z" />
      <path d="M12 15.6 L12 18.2 Q12 20.6 9.6 20.6 L7.4 20.6" />
    </>
  ),
};

export const KindMark: React.FC<{ kind: MarkKind; size?: number; className?: string }> = ({ kind, size = 19, className }) => (
  <svg
    viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}
  >
    {BODY[kind]}
  </svg>
);

export const Mark: Record<MarkKind, React.ReactNode> = {
  code: <KindMark kind="code" />,
  space: <KindMark kind="space" />,
  swarm: <KindMark kind="swarm" />,
  chat: <KindMark kind="chat" />,
  board: <KindMark kind="board" />,
  memory: <KindMark kind="memory" />,
  emulator: <KindMark kind="emulator" />,
  home: <KindMark kind="home" />,
  skills: <KindMark kind="skills" />,
  dashboard: <KindMark kind="dashboard" />,
  routines: <KindMark kind="routines" />,
  plugins: <KindMark kind="plugins" />,
};
