import React, { useCallback, useState } from 'react';
import { X, ArrowRight } from 'lucide-react';
import { SpaleAppIcon } from '../common/SpaleLogo';
import { useSettingsStore } from '../../stores/settings-store';


interface Notice {
  id: string;
  title: string;
  body: string;
  action?: { label: string; run: () => void };
}

// A notice is shown once and never again after it is closed. "Workspaces, right here" was taken out: it kept
// coming back after it had been closed, and the person who closed it did not want to see it again.
const NOTICES: Notice[] = [];

const KEY = 'spale.sidebar.notice.dismissed';

function dismissedHere(): Set<string> {
  try {
    const raw = window.localStorage.getItem(KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set(NOTICES.map((n) => n.id));
  }
}

/** Closed in the webview's storage or in the settings file. The settings file is written to disk at once, so a
 *  notice closed just before the app was ended, or before an update, stays closed. */
function closedNotices(saved: readonly string[] | undefined): Set<string> {
  const all = dismissedHere();
  for (const id of saved ?? []) all.add(id);
  return all;
}

function remember(id: string): void {
  try {
    const all = dismissedHere();
    all.add(id);
    window.localStorage.setItem(KEY, JSON.stringify([...all]));
  } catch {
  }
  const { settings, updateSettings } = useSettingsStore.getState();
  const saved = settings.dismissedNotices ?? [];
  if (!saved.includes(id)) void updateSettings({ dismissedNotices: [...saved, id] }).catch(() => {});
}

export const SidebarNotice: React.FC<{ collapsed: boolean }> = ({ collapsed }) => {
  const loaded = useSettingsStore((s) => s.loaded);
  const saved = useSettingsStore((s) => s.settings.dismissedNotices);
  const [closedNow, setClosedNow] = useState<string | null>(null);
  const seen = closedNotices(saved);
  const notice = NOTICES.find((n) => n.id !== closedNow && !seen.has(n.id)) ?? null;

  const close = useCallback(() => {
    if (!notice) return;
    remember(notice.id);
    setClosedNow(notice.id);
  }, [notice]);

  const follow = useCallback(() => {
    if (!notice) return;
    remember(notice.id);
    setClosedNow(notice.id);
    notice.action?.run();
  }, [notice]);

  // Until the settings file is read it is not known whether the notice was closed, so nothing is shown.
  if (collapsed || !loaded || !notice) return null;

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
