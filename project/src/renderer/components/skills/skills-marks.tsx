import React from 'react';


export interface MarkProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
  title?: string;
}

const Frame: React.FC<MarkProps & { children: React.ReactNode }> = ({
  size = 16,
  strokeWidth = 1.6,
  className,
  title,
  children,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    role={title ? 'img' : undefined}
    aria-hidden={title ? undefined : true}
    focusable="false"
  >
    {title ? <title>{title}</title> : null}
    {children}
  </svg>
);


export const SkillsMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9Z" />
    <path d="M8.8 8.2v7.9" />
    <path d="M8.8 9.4h2.9" />
    <path d="M8.8 12.2h4.5" />
    <path d="M8.8 15h6.1" />
  </Frame>
);

export const BuiltInMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="6.4" y="6.4" width="11.2" height="11.2" rx="2.8" />
    <rect x="9.9" y="9.9" width="4.2" height="4.2" rx="1.3" />
    <path d="M9.6 3.5v2.9" />
    <path d="M14.4 3.5v2.9" />
    <path d="M9.6 17.6v2.9" />
    <path d="M14.4 17.6v2.9" />
    <path d="M3.5 9.6h2.9" />
    <path d="M3.5 14.4h2.9" />
    <path d="M17.6 9.6h2.9" />
    <path d="M17.6 14.4h2.9" />
  </Frame>
);

export const YourSkillsMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M12 3.4 16.5 12 12 20.6 7.5 12Z" />
    <path d="M12 8.4v6.4" />
    <circle cx="12" cy="11.9" r="1.05" />
  </Frame>
);

export const OnDiskMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <ellipse cx="12" cy="6.2" rx="7.2" ry="2.7" />
    <path d="M4.8 6.2v5.4c0 1.49 3.22 2.7 7.2 2.7s7.2-1.21 7.2-2.7V6.2" />
    <path d="M4.8 11.6v5.4c0 1.49 3.22 2.7 7.2 2.7s7.2-1.21 7.2-2.7v-5.4" />
  </Frame>
);

export const CatSecurityMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="3.5" y="7.5" width="8.7" height="9" rx="2" />
    <circle cx="7.85" cy="12" r="1.7" />
    <path d="M12.2 12h4.5" />
    <path d="M16.7 8.3h3.8v7.4h-3.8" />
  </Frame>
);

export const CatBuildingMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M3.6 20.4h16.8" />
    <rect x="5" y="12.2" width="6" height="5.8" rx="1.3" />
    <rect x="13" y="12.2" width="6" height="5.8" rx="1.3" />
    <rect x="9" y="4.6" width="6" height="5.8" rx="1.3" />
  </Frame>
);

export const CatResearchMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="3.6" y="4.3" width="13.2" height="4.4" rx="1.7" />
    <rect x="7.2" y="9.8" width="13.2" height="4.4" rx="1.7" />
    <rect x="3.6" y="15.3" width="13.2" height="4.4" rx="1.7" />
  </Frame>
);

export const CatGrowthMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M4.4 20.4h15.2" />
    <path d="M12 20.4V9.2" />
    <path d="M12 13c-3.1 0-4.7-1.8-4.7-5 3.1 0 4.7 1.8 4.7 5Z" />
    <path d="M12 10.6c2.8 0 4.3-1.6 4.3-4.5-2.8 0-4.3 1.6-4.3 4.5Z" />
  </Frame>
);

export const CatWorkflowMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <circle cx="6.3" cy="6.2" r="2.2" />
    <circle cx="6.3" cy="17.8" r="2.2" />
    <circle cx="17.7" cy="12" r="2.2" />
    <path d="M8.5 6.2h4.9a2.3 2.3 0 0 1 2.3 2.3v1.3" />
    <path d="M8.5 17.8h4.9a2.3 2.3 0 0 0 2.3-2.3v-1.3" />
  </Frame>
);

export const CatMemoryMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M3.5 5.4h5.6a3 3 0 0 1 2.9 3v11.2a2.5 2.5 0 0 0-2.5-2.5H3.5Z" />
    <path d="M20.5 5.4h-5.6a3 3 0 0 0-2.9 3v11.2a2.5 2.5 0 0 1 2.5-2.5h5.6Z" />
  </Frame>
);

export const CatQualityMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="2.9" y="8.6" width="18.2" height="6.8" rx="1.8" />
    <path d="M7 8.6v3.9" />
    <path d="M11 8.6v2.5" />
    <path d="M15 8.6v3.9" />
    <path d="M19 8.6v2.5" />
  </Frame>
);

export const CatOpsMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="3.6" y="4.4" width="16.8" height="6.2" rx="2" />
    <rect x="3.6" y="13.4" width="16.8" height="6.2" rx="2" />
    <circle cx="7.3" cy="7.5" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="7.3" cy="16.5" r="1.1" fill="currentColor" stroke="none" />
  </Frame>
);

export const CatAnalysisMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M3.9 4.2v16.2h16.5" />
    <path d="M6.6 16.9 10.1 11.6 13.3 14.7 19.4 6.7" />
    <circle cx="13.3" cy="14.7" r="1.2" fill="currentColor" stroke="none" />
  </Frame>
);

export const CatOtherMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M9 3.6h6l3.8 3.8v10.4a2.6 2.6 0 0 1-2.6 2.6H7.8a2.6 2.6 0 0 1-2.6-2.6V7.4Z" />
    <circle cx="12" cy="7.5" r="1.3" fill="currentColor" stroke="none" />
  </Frame>
);


export const SkillAuditMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="4.6" y="10.9" width="14.8" height="9.5" rx="2.6" />
    <path d="M8.5 10.9V8.3a3.6 3.6 0 0 1 6.4-2.24" />
    <circle cx="12" cy="15.6" r="1.15" fill="currentColor" stroke="none" />
  </Frame>
);

export const SkillCommitMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <circle cx="5.6" cy="17.7" r="2.1" />
    <circle cx="12" cy="17.7" r="2.1" />
    <path d="M7.7 17.7h2.2" />
    <path d="M14.1 17.7h1.8a2.4 2.4 0 0 0 2.4-2.4V8.6" />
    <path d="M16 10.9 18.3 8.5 20.6 10.9" />
  </Frame>
);

export const SkillReachMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M11.4 20.4H6.3a2.4 2.4 0 0 1-2.4-2.4V6a2.4 2.4 0 0 1 2.4-2.4h11.4A2.4 2.4 0 0 1 20.1 6v4.8" />
    <path d="M7.5 8h8.4" />
    <circle cx="15.3" cy="15.7" r="3.6" />
    <path d="M17.85 18.25 20.5 20.9" />
  </Frame>
);

export const SkillNotesMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="3.3" y="3.7" width="9.2" height="7.3" rx="2.1" />
    <path d="M6 7.35h3.8" />
    <rect x="11.5" y="13" width="9.2" height="7.3" rx="2.1" />
    <path d="M14.2 16.65h3.8" />
    <path d="M6.4 11v3.4a2.2 2.2 0 0 0 2.2 2.2h2.9" />
  </Frame>
);

export const SkillVaultMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M12 3.6 18.3 8.9 15.4 20.4H8.6L5.7 8.9Z" />
    <path d="M5.7 8.9 12 11.3 18.3 8.9" />
    <path d="M12 11.3v9.1" />
  </Frame>
);

export const SkillWireMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="3.2" y="4" width="8.2" height="6.4" rx="1.6" />
    <rect x="12.6" y="13.6" width="8.2" height="6.4" rx="1.6" />
    <path d="M5.5 6.4 6.9 7.2 5.5 8" />
    <path d="M14.9 16 16.3 16.8 14.9 17.6" />
    <path d="M11.4 7.2h3.1a2.2 2.2 0 0 1 2.2 2.2v4.2" />
  </Frame>
);


export const BackMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M19.4 12H4.9" />
    <path d="M11.3 5.4 4.7 12l6.6 6.6" />
  </Frame>
);

export const ChevronMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M9.4 5.6 15.8 12l-6.4 6.4" />
  </Frame>
);

export const PlusMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M12 5.2v13.6" />
    <path d="M5.2 12h13.6" />
  </Frame>
);

export const CheckMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M4.8 12.6 9.5 17.3 19.3 6.9" />
  </Frame>
);

export const CopyMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="9" y="9" width="11.4" height="11.4" rx="2.6" />
    <path d="M14.2 6.5V5.7a2.2 2.2 0 0 0-2.2-2.2H5.8a2.3 2.3 0 0 0-2.3 2.3v6.2a2.2 2.2 0 0 0 2.2 2.2h0.8" />
  </Frame>
);

export const TerminalMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="2.9" y="4.5" width="18.2" height="15" rx="3" />
    <path d="M2.9 8.5h18.2" />
    <path d="M7.1 12.3 9.5 14.7 7.1 17.1" />
    <path d="M12.4 17.1h4.6" />
  </Frame>
);

export const EditMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M4.3 19.7v-4L14.9 5.1a2.3 2.3 0 0 1 3.2 0l0.8 0.8a2.3 2.3 0 0 1 0 3.2L8.3 19.7Z" />
    <path d="M13.4 6.6 17.4 10.6" />
  </Frame>
);

export const TrashMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M4.4 6.7h15.2" />
    <path d="M9.6 6.7V5.3a1.8 1.8 0 0 1 1.8-1.8h1.2a1.8 1.8 0 0 1 1.8 1.8v1.4" />
    <path d="M6.5 6.7 7.4 18.6a2 2 0 0 0 2 1.8h5.2a2 2 0 0 0 2-1.8l0.9-11.9" />
    <path d="M10.4 10.5v5.8" />
    <path d="M13.6 10.5v5.8" />
  </Frame>
);

export const LockMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <rect x="4.9" y="10.2" width="14.2" height="9.6" rx="2.7" />
    <path d="M8.5 10.2V7.7a3.5 3.5 0 0 1 7 0v2.5" />
  </Frame>
);

export const InstallMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <path d="M12 3.7v10.5" />
    <path d="M7.8 10 12 14.2 16.2 10" />
    <path d="M4.4 16.4v1.9a2 2 0 0 0 2 2h11.2a2 2 0 0 0 2-2v-1.9" />
  </Frame>
);

export const GripMark: React.FC<MarkProps> = (p) => (
  <Frame {...p}>
    <circle cx="9.3" cy="6.2" r="1.15" fill="currentColor" stroke="none" />
    <circle cx="14.7" cy="6.2" r="1.15" fill="currentColor" stroke="none" />
    <circle cx="9.3" cy="12" r="1.15" fill="currentColor" stroke="none" />
    <circle cx="14.7" cy="12" r="1.15" fill="currentColor" stroke="none" />
    <circle cx="9.3" cy="17.8" r="1.15" fill="currentColor" stroke="none" />
    <circle cx="14.7" cy="17.8" r="1.15" fill="currentColor" stroke="none" />
  </Frame>
);

export const CATEGORY_MARKS: Record<string, React.FC<MarkProps>> = {
  spaleskills: BuiltInMark,
  security: CatSecurityMark,
  building: CatBuildingMark,
  research: CatResearchMark,
  growth: CatGrowthMark,
  workflow: CatWorkflowMark,
  memory: CatMemoryMark,
  quality: CatQualityMark,
  ops: CatOpsMark,
  analysis: CatAnalysisMark,
  other: CatOtherMark,
  uncategorized: CatOtherMark,
};

export function categoryMark(category: string): React.FC<MarkProps> {
  return CATEGORY_MARKS[category.trim().toLowerCase()] ?? CatOtherMark;
}

export const BUILTIN_MARKS: Record<string, React.FC<MarkProps>> = {
  'spale-security': SkillAuditMark,
  'spale-seo': SkillReachMark,
  'spale-github': SkillCommitMark,
  'spale-obsidian': SkillVaultMark,
  'spalecontest-memory': SkillNotesMark,
};
