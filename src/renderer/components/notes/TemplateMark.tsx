import React from 'react';


export type TemplateMarkId =
  | 'journal' | 'study' | 'plan' | 'project' | 'ideas' | 'todo' | 'notebook';

const PATHS: Record<TemplateMarkId, React.ReactNode> = {
  journal: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
      <path d="M4 9h16" />
      <path d="M8 3.5v3M16 3.5v3" />
      <rect x="7.5" y="12.5" width="3.5" height="3.5" rx="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  study: (
    <>
      <path d="M4.5 6.5a2 2 0 0 1 2-2H12v15H6.5a2 2 0 0 0-2 2z" />
      <path d="M19.5 6.5a2 2 0 0 0-2-2H12v15h5.5a2 2 0 0 1 2 2z" />
      <path d="M12 4.5v15" />
    </>
  ),
  plan: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 9h17" />
      <path d="M7.5 12.5v4M12 11.5v5M16.5 13.5v3" />
    </>
  ),
  project: (
    <>
      <path d="M3.5 20.5V10L12 4l8.5 6v10.5" />
      <path d="M3.5 20.5h17" />
      <path d="M9 20.5v-6h6v6" />
    </>
  ),
  ideas: (
    <>
      <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
      <path d="M12 4.2c4.4 0 7.8 3.5 7.8 7.8" />
      <path d="M12 19.8c-4.4 0-7.8-3.5-7.8-7.8" />
      <path d="M17.4 6.6 19.8 4.2M6.6 17.4 4.2 19.8" />
    </>
  ),
  notebook: (
    <>
      <path d="M6.5 4.5h11a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-11" />
      <path d="M6.5 4.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5" />
      <path d="M8.5 4.5v15" />
      <path d="M11.5 9.5h5M11.5 13.5h5" />
    </>
  ),
  todo: (
    <>
      <path d="M4 7.5 6 9.5 9.5 6" />
      <path d="M13 7.5h7" />
      <path d="M4.5 13.5h4M13 13.5h7" />
      <path d="M4.5 18.5h4M13 18.5h7" />
    </>
  ),
};

export interface TemplateMarkProps {
  mark: string;
  size?: number;
  className?: string;
}

export const TemplateMark: React.FC<TemplateMarkProps> = ({ mark, size = 15, className }) => {
  const path = PATHS[mark as TemplateMarkId];
  if (!path) return <span className={className} aria-hidden="true">{mark}</span>;

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {path}
    </svg>
  );
};
