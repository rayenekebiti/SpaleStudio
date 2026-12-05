// Adapted from T3 Code (apps/web/src/components/chat/MarkdownCodeBlock.tsx),
// Copyright (c) 2026 T3 Tools Inc., MIT licence. See THIRD-PARTY-NOTICES.md.

const MAX_HIGHLIGHTED = 40 * 1024;
const COPIED_MS = 1600;

function headerButton(action: 'copy' | 'wrap', label: string, name: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.codeAction = action;
  button.textContent = label;
  button.setAttribute('aria-label', name);
  return button;
}

function highlight(code: HTMLElement, language: string): void {
  const text = code.textContent ?? '';
  if (!text || text.length > MAX_HIGHLIGHTED) return;
  void import('./chat-highlight').then(({ highlightCode }) => {
    if (!code.isConnected || code.textContent !== text) return;
    const html = highlightCode(text, language);
    if (html) code.innerHTML = html;
  }).catch(() => { });
}

export function enhanceCodeBlocks(root: HTMLElement | null, settled: boolean): void {
  if (!root) return;
  for (const pre of root.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    const language = /(?:^|\s)language-([\w+#.-]{1,32})/.exec(code?.className ?? '')?.[1]?.toLowerCase() ?? '';
    const colour = () => { if (settled && code && language && !code.dataset.coloured) { code.dataset.coloured = 'true'; highlight(code, language); } };
    if (pre.parentElement?.classList.contains('chat-code')) { colour(); continue; }
    const box = document.createElement('div');
    box.className = 'chat-code';
    const head = document.createElement('div');
    head.className = 'chat-code__head';
    const name = document.createElement('span');
    name.textContent = language || 'text';
    const actions = document.createElement('span');
    actions.className = 'chat-code__actions';
    actions.append(headerButton('wrap', 'Wrap', 'Wrap long lines'), headerButton('copy', 'Copy', 'Copy code'));
    head.append(name, actions);
    pre.replaceWith(box);
    box.append(head, pre);
    colour();
  }
}

export function runCodeAction(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const button = target.closest<HTMLButtonElement>('button[data-code-action]');
  const box = button?.closest<HTMLElement>('.chat-code');
  if (!button || !box) return false;
  if (button.dataset.codeAction === 'wrap') {
    const wrapped = box.dataset.wrap !== 'true';
    box.dataset.wrap = String(wrapped);
    button.setAttribute('aria-pressed', String(wrapped));
    return true;
  }
  void navigator.clipboard.writeText(box.querySelector('pre')?.textContent ?? '').then(() => {
    button.textContent = 'Copied';
    window.setTimeout(() => { button.textContent = 'Copy'; }, COPIED_MS);
  }).catch(() => { });
  return true;
}
