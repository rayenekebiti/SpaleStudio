const LOCAL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{2,5})?(?:\/[^\s'"<>)\]]*)?/gi;
const NAMED_RE = /(?:\bopen(?:ing)?\b|\bvisit\b|\bbrowser\b|\bpreview\b|\bnavigate to\b)[^\n]{0,60}?(https?:\/\/[^\s'"<>)\]]+)/i;

export function urlsToOpen(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(LOCAL_RE)) { const u = m[0].replace(/[.,;:]+$/, ''); if (!out.includes(u)) out.push(u); }
  const named = NAMED_RE.exec(line);
  if (named) { const u = named[1].replace(/[.,;:]+$/, ''); if (!out.includes(u)) out.push(u); }
  return out;
}
