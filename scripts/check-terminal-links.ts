import assert from 'node:assert/strict';
import { createTerminalLinkHandler } from '../src/renderer/lib/browser/terminal-links';

let selection = false;
const opened: string[] = [];
const activate = createTerminalLinkHandler({
  hasSelection: () => selection,
  open: url => opened.push(url),
});
function click(uri: string, button = 0, cancelled = false, altKey = false) {
  const event = {
    button, altKey, defaultPrevented: cancelled, stopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  activate(event as unknown as MouseEvent, uri);
  return event;
}

assert.equal(opened.length, 0, 'creating a handler never opens output');
const first = click('https://example.com/path?q=a%20b#section');
assert.deepEqual(opened, ['https://example.com/path?q=a%20b#section']);
assert.equal(first.defaultPrevented, true, 'consumes the link click before delayed prompt positioning');
assert.equal(first.stopped, false, 'mouseup reaches xterm document-level selection cleanup');
click('http://127.0.0.1:8792/login');
assert.equal(opened.at(-1), 'http://127.0.0.1:8792/login');

const before = opened.length;
click('https://example.com/right', 2);
click('https://example.com/middle', 1);
click('https://example.com/cancelled', 0, true);
click('https://example.com/alt-cursor-move', 0, false, true);
selection = true;
click('https://example.com/drag');
assert.equal(opened.length, before, 'non-primary clicks, consumed events and selection never navigate');
selection = false;
click('https://example.com/after-selection');
assert.equal(opened.length, before + 1, 'a later ordinary click still opens');

for (const invalid of [
  'javascript:alert(1)', 'data:text/html,test', 'file:///C:/private.txt',
  'mailto:person@example.com', 'spalestudio://run', 'https://user:secret@example.com',
  'https://example.com/\nnext', 'https://example.com/\u007f', '//example.com', 'not a URL',
  `https://example.com/${'x'.repeat(8192)}`,
]) {
  const count = opened.length;
  click(invalid);
  assert.equal(opened.length, count, `rejects unsafe or malformed hyperlink: ${invalid.slice(0, 70)}`);
}
click('  HTTPS://EXAMPLE.COM  ');
assert.equal(opened.at(-1), 'https://example.com/');
console.log('Terminal link activation checks passed (primary click, selection, event cancellation, HTTP(S) validation).');
