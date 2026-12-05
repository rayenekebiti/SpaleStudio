import React from 'react';


export type AgentMarkId =
  | 'prism' | 'core' | 'spark' | 'orbit' | 'stack' | 'mesh'
  | 'shield' | 'wave' | 'bolt' | 'lens' | 'root' | 'quill';

export const AGENT_MARKS: AgentMarkId[] = [
  'prism', 'core', 'spark', 'orbit', 'stack', 'mesh',
  'shield', 'wave', 'bolt', 'lens', 'root', 'quill',
];

export const DEFAULT_AGENT_MARK: AgentMarkId = 'prism';

export function isAgentMark(value: string | undefined | null): value is AgentMarkId {
  return !!value && (AGENT_MARKS as string[]).includes(value);
}

const PATHS: Record<AgentMarkId, React.ReactNode> = {
  prism: <><path d="M12 3 4 18h16L12 3Z" /><path d="M12 3v15" /></>,
  core: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /></>,
  spark: <><path d="M12 3v6M12 15v6M3 12h6M15 12h6" /><circle cx="12" cy="12" r="2.5" /></>,
  orbit: <><circle cx="12" cy="12" r="3" /><ellipse cx="12" cy="12" rx="9" ry="4.5" transform="rotate(-30 12 12)" /></>,
  stack: <><path d="M12 4 3 8.5 12 13l9-4.5L12 4Z" /><path d="M3 15.5 12 20l9-4.5" /></>,
  mesh: <><circle cx="6" cy="7" r="2" /><circle cx="18" cy="7" r="2" /><circle cx="12" cy="17" r="2" /><path d="M7.7 8.4 10.6 15M16.3 8.4 13.4 15M8 7h8" /></>,
  shield: <><path d="M12 3.5 5 6.5v5c0 4.2 2.9 7.6 7 9 4.1-1.4 7-4.8 7-9v-5l-7-3Z" /><path d="M9.5 12l1.8 1.8L15 10" /></>,
  wave: <><path d="M3 12c2.2-4 4.4-4 6.6 0s4.4 4 6.6 0 4.4-4 4.8-1.6" /><path d="M3 17c2.2-3 4.4-3 6.6 0" opacity=".55" /></>,
  bolt: <><path d="M13.5 3 6 13.5h5L10.5 21 18 10.5h-5L13.5 3Z" /></>,
  lens: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.2 15.2 21 21" /></>,
  root: <><path d="M12 21V9" /><circle cx="12" cy="6" r="2.6" /><path d="M12 13c0-2.4 2-4.2 5-4.4M12 16c0-2.4-2-4.2-5-4.4" /></>,
  quill: <><path d="M4 20c6-1 10-4.5 12.5-10.5L20 4l-6 3C8.5 9.5 5 13.5 4 20Z" /><path d="M8.5 15.5 13 11" /></>,
};

export const AgentMark: React.FC<{
  mark: string | undefined | null;
  size?: number;
  className?: string;
}> = ({ mark, size = 18, className }) => {
  if (!isAgentMark(mark)) {
    return (
      <span
        className={className}
        style={{ fontSize: size * 0.9, lineHeight: 1 }}
        aria-hidden
      >
        {mark || '\u{1F916}'}
      </span>
    );
  }

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {PATHS[mark]}
    </svg>
  );
};
