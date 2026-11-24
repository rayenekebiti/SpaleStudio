export function browserWebUrl(raw: string): string | null {
  if (raw.length > 8192 || /[\x00-\x1f\x7f]/.test(raw)) return null;
  try {
    const url = new URL(raw.trim());
    return ['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
