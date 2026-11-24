const closing = new Set<string>();
export function motionIsReduced(): boolean {
  return document.documentElement.hasAttribute('data-low-cpu')
    || (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
}

export async function animateWorkspaceClose(key: string, close: () => Promise<void>): Promise<void> {
  if (closing.has(key)) return;
  closing.add(key);
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-workspace]'))
    .find(el => el.dataset.sidebarWorkspace === key);
  const sidebar = row?.closest('.sidebar');
  let fade: Animation | undefined;
  let observer: MutationObserver | undefined;
  let deadline: number | undefined;
  let succeeded = false;
  const release = () => {
    observer?.disconnect();
    if (deadline !== undefined) window.clearTimeout(deadline);
    if (row?.isConnected) row.inert = false;
    fade?.cancel();
    closing.delete(key);
  };
  try {
    if (row && sidebar && !motionIsReduced() && typeof row.animate === 'function') {
      row.inert = true;
      fade = row.animate([
        { opacity: 1, transform: 'translateX(0)' },
        { opacity: 0, transform: 'translateX(-4px)' },
      ], { duration: 120, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
      await fade.finished.catch(() => {});
      const positions = new Map(Array.from(sidebar.querySelectorAll<HTMLElement>('.sb-entry, .sb-chats, .sb-chats-rail'))
        .filter(el => el !== row).map(el => [el, el.getBoundingClientRect().top]));
      observer = new MutationObserver(() => {
        if (row.isConnected) return;
        release();
        if (motionIsReduced()) return;
        const moves = Array.from(positions).filter(([el]) => el.isConnected)
          .map(([el, top]) => ({ el, dy: top - el.getBoundingClientRect().top }));
        for (const { el, dy } of moves) if (Math.abs(dy) > .5) {
          el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
            { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
        }
      });
      observer.observe(sidebar, { childList: true, subtree: true });
      deadline = window.setTimeout(release, 1000);
    }
    await close();
    succeeded = true;
  } finally {
    if (!succeeded || !fade) release();
  }
}
