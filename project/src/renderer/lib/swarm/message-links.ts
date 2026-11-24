export type MessageLink =
  | { kind: 'url'; url: string }
  | { kind: 'path'; path: string; line?: number };

const FILE_EXT = /\.(?:tsx?|jsx?|mjs|cjs|json|md|css|scss|py|rs|toml|ya?ml|html|sh|ps1|bat|txt|lock|sql|png|jpe?g|webp|gif|bmp|svg|pdf)$/i;

export function isMessagePath(text: string): boolean {
  return /^[A-Za-z]:[\\/]|^[\\/]|^\.{1,2}[\\/]/.test(text)
    || FILE_EXT.test(text.replace(/:\d+(?::\d+)?$/, ''))
    || (text.match(/[\\/]/g)?.length ?? 0) >= 2;
}

function normalisePath(text: string): string | null {
  const value = text.replace(/\\/g, '/');
  const drive = /^[A-Za-z]:\//.test(value) ? value.slice(0, 2) : '';
  if (!drive && !value.startsWith('/')) return null;
  const parts: string[] = [];
  for (const part of value.slice(drive ? 3 : 1).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { parts.pop(); continue; }
    if (/[:*?"<>|\u0000-\u001f]/.test(part)) return null;
    parts.push(part);
  }
  return `${drive}/${parts.join('/')}`;
}

export function classifyMessageLink(raw: string, rootPath?: string): MessageLink | null {
  const text = raw.trim().replace(/^([`"'])(.*)\1$/, '$2');
  if (!text || text.length > 4096 || /[\u0000-\u001f]/.test(text)) return null;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      return url.hostname && !/\s/.test(text) ? { kind: 'url', url: url.href } : null;
    } catch { return null; }
  }
  if (/^[\\/]{2}/.test(text) || !isMessagePath(text)) return null;
  const suffix = /:(\d+)(?::\d+)?$/.exec(text);
  const line = suffix ? Number(suffix[1]) : undefined;
  if (line !== undefined && (!Number.isSafeInteger(line) || line < 1)) return null;
  const pathText = suffix ? text.slice(0, suffix.index) : text;
  const absolute = /^[A-Za-z]:[\\/]|^\//.test(pathText);
  if (!absolute && (!rootPath || /^[\\/]{2}/.test(rootPath))) return null;
  const path = normalisePath(absolute ? pathText : `${rootPath}/${pathText}`);
  return path ? { kind: 'path', path, ...(line ? { line } : {}) } : null;
}
