import React from 'react';
import type { NotifySource } from '../../lib/notify/types';


interface MarkProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
  title?: string;
}

const base = (size: number, strokeWidth: number, className?: string, title?: string) => ({
  viewBox: '0 0 24 24',
  width: size,
  height: size,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
  'aria-hidden': title ? undefined : true,
  role: title ? 'img' : undefined,
});

export const SwarmSourceMark: React.FC<MarkProps> = ({ size = 15, strokeWidth = 1.6, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <circle cx="12" cy="12" r="2.6" />
    <circle cx="12" cy="4.2" r="1.9" />
    <circle cx="18.8" cy="15.9" r="1.9" />
    <circle cx="5.2" cy="15.9" r="1.9" />
    <path d="M12 6.1 L12 9.4" />
    <path d="M14.3 13.4 L16.9 14.9" />
    <path d="M9.7 13.4 L7.1 14.9" />
  </svg>
);

export const SpaceSourceMark: React.FC<MarkProps> = ({ size = 15, strokeWidth = 1.6, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <rect x="3" y="4" width="18" height="16" rx="2.2" />
    <path d="M11 4 L11 20" />
    <path d="M11 12 L21 12" />
  </svg>
);

export const BoardSourceMark: React.FC<MarkProps> = ({ size = 15, strokeWidth = 1.6, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <rect x="3" y="4" width="5" height="10" rx="1.4" />
    <rect x="9.5" y="4" width="5" height="16" rx="1.4" />
    <rect x="16" y="4" width="5" height="7" rx="1.4" />
  </svg>
);

export const EmulatorSourceMark: React.FC<MarkProps> = ({ size = 15, strokeWidth = 1.6, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <rect x="6" y="2.5" width="12" height="19" rx="2.6" />
    <path d="M10.4 5.4 L13.6 5.4" />
    <circle cx="12" cy="18.3" r="0.9" fill="currentColor" stroke="none" />
  </svg>
);

export const SOURCE_MARK: Record<NotifySource, React.FC<MarkProps>> = {
  swarm: SwarmSourceMark,
  space: SpaceSourceMark,
  board: BoardSourceMark,
  emulator: EmulatorSourceMark,
};

export const SourceMark: React.FC<MarkProps & { source: NotifySource }> = ({ source, ...rest }) => {
  const M = SOURCE_MARK[source] ?? SwarmSourceMark;
  return <M {...rest} />;
};

export const DismissMark: React.FC<MarkProps> = ({ size = 13, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M6.4 6.4 L17.6 17.6" />
    <path d="M17.6 6.4 L6.4 17.6" />
  </svg>
);
