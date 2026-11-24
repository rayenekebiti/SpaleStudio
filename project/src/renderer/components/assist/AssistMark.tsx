import React from 'react';

interface AssistMarkProps {
  size?: number;
  className?: string;
  title?: string;
}

export const AssistMark: React.FC<AssistMarkProps> = ({ size = 18, className, title }) => (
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
    <path d="M6.5 3.5h11a3.5 3.5 0 0 1 3.5 3.5v6.5a3.5 3.5 0 0 1-3.5 3.5H10l-4.2 3.6a.6.6 0 0 1-1-.46V17a3.5 3.5 0 0 1-2.3-3.5V7a3.5 3.5 0 0 1 3.5-3.5Z" />
    <path d="M10.1 7.9 7.4 10.3l2.7 2.4" />
    <path d="M13.9 7.9l2.7 2.4-2.7 2.4" />
  </svg>
);
