// Stands in for src/renderer/lib/browser/open-url.ts in the web page's build (see WEB_STAND_INS in
// vite.renderer.config.ts). In the app a link from an agent's answer opens in its own browser panel; in a browser it
// opens in a new tab, and only for web addresses.

export type BrowserTarget = 'app' | 'system';

export function openUrl(raw: string): void {
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  window.open(url.href, '_blank', 'noopener,noreferrer');
}
