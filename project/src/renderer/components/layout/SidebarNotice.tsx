import React, { useCallback, useState } from 'react';
import { X, ArrowRight } from 'lucide-react';
import { SpaleAppIcon } from '../common/SpaleLogo';


interface Notice {
  id: string;
  title: string;
  body: string;
  action?: { label: string; run: () => void };
}

const NOTICES: Notice[] = [
  {
    id: 'workspaces-in-the-sidebar-v1',
    title: 'Workspaces, right here',
    body: 'Your saved workspaces live in this list. Right-click one to set its folder, agents and layout.',
  },
];

const KEY = 'spale.sidebar.notice.dismissed';

function dismissed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set(NOTICES.map((n) => n.id));
  }
}

function remember(id: string): void {
  try {
    const all = dismissed();
    all.add(id);
    window.localStorage.setItem(KEY, JSON.stringify([...all]));
  } catch {
  }
}

export const SidebarNotice: React.FC<{ collapsed: boolean }> = ({ collapsed }) => {
  const [notice, setNotice] = useState<Notice | null>(() => {
    const seen = dismissed();
    return NOTICES.find((n) => !seen.has(n.id)) ?? null;
  });

  const close = useCallback(() => {
    setNotice((current) => {
      if (current) remember(current.id);
      return null;
    });
  }, []);

  const follow = useCallback(() => {
    setNotice((current) => {
      if (current) {
        remember(current.id);
        current.action?.run();
      }
      return null;
    });
  }, []);

  if (collapsed || !notice) return null;

  return (
    <div className="sb-notice" role="status" aria-label={notice.title}>
      <span className="sb-notice-mark" aria-hidden="true">
        <SpaleAppIcon size={32} />
      </span>
      <span className="sb-notice-title">{notice.title}</span>
      <button
        type="button"
        className="sb-notice-close"
        onClick={close}
        aria-label={`Dismiss: ${notice.title}`}
        title="Dismiss"
      >
        <X size={13} strokeWidth={2} />
      </button>
      <p className="sb-notice-body">{notice.body}</p>
      {notice.action && (
        <button type="button" className="sb-notice-go" onClick={follow}>
          {notice.action.label}
          <ArrowRight size={13} strokeWidth={2} />
        </button>
      )}
    </div>
  );
};
