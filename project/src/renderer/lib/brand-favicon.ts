import { MARK_THEMES } from '@shared/brand-mark.mjs';

export function setBrandFavicon(themeId: string): void {
  if (typeof document === 'undefined') return;
  const href = `./brand/${themeId in MARK_THEMES ? themeId : 'dark'}-32.png`;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.type = 'image/png';
  link.href = href;
}
