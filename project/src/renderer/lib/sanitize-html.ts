import { marked } from 'marked';
import DOMPurify from 'dompurify';

export function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeUrl(raw: string | null | undefined): string {
  if (!raw) return '#';
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return escapeHtml(trimmed);
  }
  try {
    const u = new URL(trimmed, 'http://_/');
    const proto = u.protocol.toLowerCase();
    if (proto === 'http:' || proto === 'https:' || proto === 'mailto:') {
      return escapeHtml(trimmed);
    }
  } catch { }
  return '#';
}

export function sanitizeHtml(dirty: string): string {
  return DOMPurify.sanitize(dirty, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['target'],
    FORBID_TAGS: ['style'],
  });
}

const INERT_TAGS = [
  'a', 'abbr', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'input', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre',
  'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'summary', 'sup',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'var',
];
const INERT_ATTR = ['href', 'title', 'class', 'target', 'rel', 'colspan', 'rowspan', 'start', 'open', 'type', 'checked', 'disabled'];

function inertHtml(html: string): string {
  const clean = DOMPurify.sanitize(html, { ALLOWED_TAGS: INERT_TAGS, ALLOWED_ATTR: INERT_ATTR, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false });
  const template = document.createElement('template');
  template.innerHTML = clean;
  template.content.querySelectorAll('input:not([type="checkbox"])').forEach((input) => input.remove());
  return template.innerHTML;
}


marked.setOptions({
  gfm: true,
  breaks: true,
});

const renderer = new marked.Renderer();

renderer.table = function (token: import('marked').Tokens.Table) {
  const headerHtml = token.header.map((c) => `<th>${escapeHtml(c.text)}</th>`).join('');
  const bodyHtml = token.rows
    .map((row) => `<tr>${row.map((c) => `<td>${escapeHtml(c.text)}</td>`).join('')}</tr>`)
    .join('');
  return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`;
};

renderer.link = function ({ href, title, text }: { href: string; title?: string | null; text: string }) {
  const safeHref = safeUrl(href);
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<a href="${safeHref}"${titleAttr} class="md-link" target="_blank" rel="noopener noreferrer">${text}</a>`;
};

renderer.heading = function ({ text, depth }: { text: string; depth: number }) {
  const plain = text.replace(/<[^>]+>/g, '');
  const id = plain.toLowerCase().replace(/[^\w]+/g, '-');
  return `<h${depth} id="${escapeHtml(id)}" class="md-heading md-h${depth}">${text}</h${depth}>`;
};

renderer.image = function ({ href, title, text }: { href: string; title?: string | null; text: string }) {
  const safeHref = safeUrl(href);
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<img src="${safeHref}" alt="${escapeHtml(text)}"${titleAttr} class="md-image" loading="lazy" />`;
};

marked.use({ renderer });

export function renderMarkdown(md: string, options?: {localFiles?: boolean; inert?: boolean}): string {
  try {
    const local = (url: string) => !/^(?:https?:|mailto:|#|data:|javascript:)/i.test(url);
    const chatRenderer = Object.assign(new marked.Renderer(), renderer);
    if(options?.localFiles) {
      chatRenderer.image = token => local(token.href) ? '' : renderer.image.call(chatRenderer,token);
      chatRenderer.link = token => local(token.href) ? `<span>${token.text}</span>` : renderer.link.call(chatRenderer,token);
    }
    const raw = marked.parse(md ?? '', options?.localFiles ? {renderer:chatRenderer} : {}) as string;
    const safe = sanitizeHtml(raw);
    return options?.inert ? inertHtml(safe) : safe;
  } catch {
    return '<p>Error rendering markdown</p>';
  }
}
