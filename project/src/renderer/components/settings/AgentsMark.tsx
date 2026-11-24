import React from 'react';

interface AgentsMarkProps {
  size?: number;
  className?: string;
  title?: string;
}

export const AgentsMark: React.FC<AgentsMarkProps> = ({ size = 18, className, title }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.9}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
  >
    <path d="M8 4.5h9.5A2.5 2.5 0 0 1 20 7v8" />
    <rect x="3.5" y="8" width="13" height="12" rx="2.5" />
    <path d="M6.8 12.2 8.9 14l-2.1 1.8" />
    <path d="M10.8 16h2.6" />
  </svg>
);
