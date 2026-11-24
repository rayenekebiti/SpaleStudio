import React from 'react';
import type { SwarmRole } from '../../lib/swarm/types';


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

type PixelMasters = Record<11 | 13 | 15, readonly string[]>;

function pixelPath(rows: readonly string[]): string {
  let d = '';
  rows.forEach((row, y) => {
    for (const run of row.matchAll(/#+/g)) d += `M${run.index ?? 0} ${y}h${run[0].length}v1h-${run[0].length}z`;
  });
  return d;
}

function pixelMark(masters: PixelMasters): React.FC<MarkProps> {
  const paths = { 11: pixelPath(masters[11]), 13: pixelPath(masters[13]), 15: pixelPath(masters[15]) };
  return ({ size = 14, className, title }) => {
    const box = Math.max(size, 11);
    const master = box < 13 ? 11 : box < 15 ? 13 : 15;
    const scale = Math.max(1, Math.floor(box / 15));
    const room = box / scale;
    const at = Math.floor((room - master) / 2);
    return (
      <svg
        viewBox={`0 0 ${room} ${room}`} width={box} height={box} fill="currentColor" shapeRendering="crispEdges"
        className={className} aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}
      >
        {title && <title>{title}</title>}
        <path transform={at > 0 ? `translate(${at} ${at})` : undefined} d={paths[master]} />
      </svg>
    );
  };
}

export const CoordinatorMark = pixelMark({
  11: [
    '#.........#',
    '###########',
    '.....#.....',
    '...#####...',
    '...#####...',
    '...#####...',
    '...#####...',
    '...#####...',
    '.....#.....',
    '###########',
    '#.........#',
  ],
  13: [
    '#...........#',
    '#...........#',
    '#############',
    '......#......',
    '....#####....',
    '....#####....',
    '....#####....',
    '....#####....',
    '....#####....',
    '......#......',
    '#############',
    '#...........#',
    '#...........#',
  ],
  15: [
    '#.............#',
    '#.............#',
    '###############',
    '.......#.......',
    '....#######....',
    '....#######....',
    '....#######....',
    '....#######....',
    '....#######....',
    '....#######....',
    '....#######....',
    '.......#.......',
    '###############',
    '#.............#',
    '#.............#',
  ],
});

export const BuilderMark = pixelMark({
  11: [
    '...........',
    '...#####...',
    '...#####...',
    '...#####...',
    '...........',
    '#####.#####',
    '#####.#####',
    '#####.#####',
    '...........',
    '###########',
    '...........',
  ],
  13: [
    '.............',
    '....#####....',
    '....#####....',
    '....#####....',
    '....#####....',
    '.............',
    '.#####.#####.',
    '.#####.#####.',
    '.#####.#####.',
    '.#####.#####.',
    '.............',
    '#############',
    '.............',
  ],
  15: [
    '...............',
    '...............',
    '....#######....',
    '....#######....',
    '....#######....',
    '....#######....',
    '...............',
    '#######.#######',
    '#######.#######',
    '#######.#######',
    '#######.#######',
    '...............',
    '###############',
    '...............',
    '...............',
  ],
});

export const ScoutMark = pixelMark({
  11: [
    '.......####',
    '.......####',
    '...########',
    '...#...####',
    '...#.......',
    '...#.......',
    '...#.......',
    '...#.......',
    '...#.......',
    '...#.......',
    '####.......',
  ],
  13: [
    '........#####',
    '........#####',
    '....#########',
    '....#...#####',
    '....#...#####',
    '....#........',
    '....#........',
    '....#........',
    '....#........',
    '....#........',
    '....#........',
    '....#........',
    '#####........',
  ],
  15: [
    '.........######',
    '.........######',
    '.........######',
    '.....##########',
    '.....#...######',
    '.....#...######',
    '.....#.........',
    '.....#.........',
    '.....#.........',
    '.....#.........',
    '.....#.........',
    '.....#.........',
    '.....#.........',
    '.....#.........',
    '######.........',
  ],
});

export const ReviewerMark = pixelMark({
  11: [
    '###########',
    '#....#....#',
    '#....#....#',
    '#..#####..#',
    '#..#####..#',
    '#..#####..#',
    '#..#####..#',
    '#..#####..#',
    '#.........#',
    '#.........#',
    '#.........#',
  ],
  13: [
    '#############',
    '#.....#.....#',
    '#.....#.....#',
    '#.....#.....#',
    '#...#####...#',
    '#...#####...#',
    '#...#####...#',
    '#...#####...#',
    '#...#####...#',
    '#...........#',
    '#...........#',
    '#...........#',
    '#...........#',
  ],
  15: [
    '###############',
    '#......#......#',
    '#......#......#',
    '#......#......#',
    '#...#######...#',
    '#...#######...#',
    '#...#######...#',
    '#...#######...#',
    '#...#######...#',
    '#...#######...#',
    '#...#######...#',
    '#.............#',
    '#.............#',
    '#.............#',
    '#.............#',
  ],
});

export const BoxMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" />
    <path d="M4 7.5 12 12l8-4.5" />
    <path d="M12 12v9" />
  </svg>
);

export const BranchMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <circle cx="6.6" cy="5.6" r="2.4" />
    <path d="M6.6 8v4.8a3.6 3.6 0 0 0 3.6 3.6h4.2" />
    <circle cx="17.2" cy="16.4" r="2.4" />
    <circle cx="17.2" cy="16.4" r="0.8" fill="currentColor" stroke="none" />
  </svg>
);


export const CheckMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 2.2, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M4.4 12.6 L9.4 17.8 L19.6 6.6" />
  </svg>
);

export const AlertMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 1.8, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M12 4 L21.2 19.6 L2.8 19.6 Z" />
    <path d="M12 10 L12 14.2" />
    <circle cx="12" cy="16.9" r="0.95" fill="currentColor" stroke="none" />
  </svg>
);

export const MailMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <rect x="3" y="5.6" width="18" height="12.8" rx="2.4" />
    <path d="M4.2 7.6 L12 13.1 L19.8 7.6" />
  </svg>
);

export const GoalMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M6.2 20.6 L6.2 3.6" />
    <path d="M6.2 4.8 L17.8 4.8 L15.1 8.8 L17.8 12.8 L6.2 12.8 Z" />
  </svg>
);

export const TaskMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <rect x="3.6" y="4.4" width="16.8" height="15.2" rx="2.6" />
    <path d="M7.4 10.2 L9.4 12.2 L13.2 8.4" />
    <path d="M7.4 15.6 L16.6 15.6" />
  </svg>
);

export const ArrowMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 1.9, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M4 12 L19 12" />
    <path d="M13.4 6.6 L19 12 L13.4 17.4" />
  </svg>
);

export const RuleMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 2.2, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M4.6 12 L19.4 12" />
  </svg>
);

export const PersonMark: React.FC<MarkProps> = ({ size = 12, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <circle cx="12" cy="8.4" r="3.7" />
    <path d="M4.9 19.9 A7.3 7.3 0 0 1 19.1 19.9" />
  </svg>
);

export const SwarmMark: React.FC<MarkProps> = ({ size = 16, strokeWidth = 1.6, className, title }) => (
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

export const MemoryMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M9 5 H6.6 A1.6 1.6 0 0 0 5 6.6 V17.4 A1.6 1.6 0 0 0 6.6 19 H9" />
    <path d="M15 5 H17.4 A1.6 1.6 0 0 1 19 6.6 V17.4 A1.6 1.6 0 0 1 17.4 19 H15" />
    <circle cx="12" cy="12" r="2.4" />
  </svg>
);


export const CommitMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M2.8 12h5.4" />
    <circle cx="12" cy="12" r="3.6" />
    <path d="M15.8 12h5.4" />
  </svg>
);

export const LayersMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="m12 3.2 8.4 4.5-8.4 4.5-8.4-4.5z" />
    <path d="m4.4 12.6 7.6 4.1 7.6-4.1" />
    <path d="m4.4 16.8 7.6 4.1 7.6-4.1" />
  </svg>
);

export const NetworkMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <rect x="9" y="2.8" width="6" height="5" rx="1.4" />
    <rect x="2.6" y="16.2" width="6" height="5" rx="1.4" />
    <rect x="15.4" y="16.2" width="6" height="5" rx="1.4" />
    <path d="M12 7.8v3.6" />
    <path d="M5.6 16.2v-2.6h12.8v2.6" />
  </svg>
);

export const ContractMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M6 3.2h7.6L18.4 8v12.8H6z" />
    <path d="M13.4 3.4v4.4h4.4" />
    <path d="M8.8 16.4c1.4-2.6 2.5-2.4 3.2 0 .6 1.9 1.6 1.6 3.2-1" />
  </svg>
);

export const FlaskMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M9.8 3.2v6.4l-4.9 8.6a1.9 1.9 0 0 0 1.6 2.9h11a1.9 1.9 0 0 0 1.6-2.9l-4.9-8.6V3.2" />
    <path d="M8.4 3.2h7.2" />
    <path d="M7.4 14.6h9.2" />
  </svg>
);

export const MagnifierMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <circle cx="10.4" cy="10.4" r="6.2" />
    <path d="m15 15 5.2 5.2" />
    <path d="M7.8 9.4h5.2" />
    <path d="M7.8 12.2h3.2" />
  </svg>
);

export const DocMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M6 3.2h7.6L18.4 8v12.8H6z" />
    <path d="M13.4 3.4v4.4h4.4" />
    <path d="M8.8 12.4h6.4" />
    <path d="M8.8 16.2h4.4" />
  </svg>
);

export const ShieldMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M12 3 5.4 5.8v6.1c0 4.3 2.9 7.3 6.6 8.7 3.7-1.4 6.6-4.4 6.6-8.7V5.8z" />
    <path d="m9.2 12.1 2.1 2.2 3.9-4.2" />
  </svg>
);

export const DuplicateMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <rect x="3.2" y="3.2" width="11.2" height="11.2" rx="2.2" />
    <path d="M9.6 20.8h9a2.2 2.2 0 0 0 2.2-2.2v-9" />
    <path d="M9.6 20.8V17" />
    <path d="M20.8 9.6H17" />
  </svg>
);

export const AccessMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <circle cx="12" cy="4.4" r="2" />
    <path d="M4.6 8.8h14.8" />
    <path d="M12 8.8v5.6" />
    <path d="m12 14.2-3.2 6.4" />
    <path d="m12 14.2 3.2 6.4" />
  </svg>
);

export const CircleCheckMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <circle cx="12" cy="12" r="8.6" />
    <path d="m8.2 12.2 2.6 2.7 5-5.5" />
  </svg>
);

export const DatabaseMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <ellipse cx="12" cy="5.8" rx="7.2" ry="2.8" />
    <path d="M4.8 5.8v12.4c0 1.55 3.22 2.8 7.2 2.8s7.2-1.25 7.2-2.8V5.8" />
    <path d="M4.8 12c0 1.55 3.22 2.8 7.2 2.8s7.2-1.25 7.2-2.8" />
  </svg>
);

export const BracketsMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M8.8 3.8H5.2v16.4h3.6" />
    <path d="M15.2 3.8h3.6v16.4h-3.6" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export const GaugeMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="M3.6 17.6a8.4 8.4 0 1 1 16.8 0" />
    <path d="M20.4 17.6h-3" />
    <path d="M6.6 17.6h-3" />
    <path d="m12 17.2-3.4-5.6" />
    <circle cx="12" cy="17.6" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export const RootMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <circle cx="12" cy="4.6" r="2.2" />
    <path d="M12 6.8v3.4" />
    <path d="M12 10.2c0 2.8-4 2.4-4 5.4" />
    <path d="M12 10.2c0 2.8 4 2.4 4 5.4" />
    <circle cx="8" cy="17.8" r="2.2" />
    <circle cx="16" cy="17.8" r="2.2" />
    <circle cx="16" cy="17.8" r="0.9" fill="currentColor" stroke="none" />
  </svg>
);

export const PenMark: React.FC<MarkProps> = ({ size = 14, strokeWidth = 1.7, className, title }) => (
  <svg {...base(size, strokeWidth, className, title)}>
    {title && <title>{title}</title>}
    <path d="m4.2 19.8 1-3.8L15.4 5.8a1.9 1.9 0 0 1 2.7 0l1.1 1.1a1.9 1.9 0 0 1 0 2.7L9 19.8l-3.8 1z" />
    <path d="m14.2 7 2.8 2.8" />
  </svg>
);

export const SKILL_MARK: Record<string, React.FC<MarkProps>> = {
  commit: CommitMark,
  layers: LayersMark,
  network: NetworkMark,
  contract: ContractMark,
  flask: FlaskMark,
  magnifier: MagnifierMark,
  doc: DocMark,
  shield: ShieldMark,
  duplicate: DuplicateMark,
  access: AccessMark,
  'circle-check': CircleCheckMark,
  database: DatabaseMark,
  brackets: BracketsMark,
  gauge: GaugeMark,
  root: RootMark,
  pen: PenMark,
};

export const SkillMark: React.FC<MarkProps & { icon?: string }> = ({ icon, ...rest }) => {
  const M = (icon && SKILL_MARK[icon]) || PenMark;
  return <M {...rest} />;
};

export const ROLE_MARK: Record<SwarmRole, React.FC<MarkProps>> = {
  coordinator: CoordinatorMark,
  builder: BuilderMark,
  scout: ScoutMark,
  reviewer: ReviewerMark,
  verifier: CheckMark,
  custom: BoxMark,
};

export const RoleMark: React.FC<MarkProps & { role: SwarmRole }> = ({ role, ...rest }) => {
  const M = ROLE_MARK[role] ?? BoxMark;
  return <M {...rest} />;
};

export function roleColor(role: SwarmRole): string {
  switch (role) {
    case 'coordinator': return 'var(--role-coordinator, var(--accent))';
    case 'builder': return 'var(--role-builder, var(--info))';
    case 'scout': return 'var(--role-scout, var(--success))';
    case 'reviewer': return 'var(--role-reviewer, var(--warning))';
    case 'verifier': return 'var(--role-verifier, var(--role-scout, var(--success)))';
    default: return 'var(--text-tertiary)';
  }
}

export function roleRgb(role: SwarmRole): string {
  switch (role) {
    case 'coordinator': return 'var(--role-coordinator-rgb, var(--accent-rgb))';
    case 'builder': return 'var(--role-builder-rgb, var(--info-rgb, 96, 140, 200))';
    case 'scout': return 'var(--role-scout-rgb, var(--live-rgb, 87, 217, 176))';
    case 'reviewer': return 'var(--role-reviewer-rgb, var(--warn-rgb, 226, 170, 60))';
    default: return '140, 140, 140';
  }
}
