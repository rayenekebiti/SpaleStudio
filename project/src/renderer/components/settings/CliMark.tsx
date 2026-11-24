import React from 'react';

interface CliMarkProps {
  size?: number;
  className?: string;
  title?: string;
}

export const CliMark: React.FC<CliMarkProps> = ({ size = 13, className, title }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
  >
    <path d="M16.5 3.5H6A2.5 2.5 0 0 0 3.5 6v12A2.5 2.5 0 0 0 6 20.5h12a2.5 2.5 0 0 0 2.5-2.5V8" />
    <path d="M8 9.5 11 12l-3 2.5" />
    <path d="M13 14.5h3" />
    <circle cx="20" cy="4" r="2.6" fill="currentColor" stroke="none" />
  </svg>
);
