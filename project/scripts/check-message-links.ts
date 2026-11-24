#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { classifyMessageLink } from '../src/renderer/lib/swarm/message-links';
import { parseSpans, spansToText } from '../src/renderer/lib/swarm/message-markup';

const root = 'D:\\project';
const local = (text: string) => classifyMessageLink(text, root);
assert.deepEqual(local('C:\\Code\\main.ts:42'), { kind: 'path', path: 'C:/Code/main.ts', line: 42 });
assert.deepEqual(local('D:/My Project/main.ts:12:3'), { kind: 'path', path: 'D:/My Project/main.ts', line: 12 });
assert.deepEqual(local('src/components/App.tsx'), { kind: 'path', path: 'D:/project/src/components/App.tsx' });
assert.deepEqual(local('./src/../README.md'), { kind: 'path', path: 'D:/project/README.md' });
assert.deepEqual(local('../shared/config.json'), { kind: 'path', path: 'D:/shared/config.json' });
assert.deepEqual(local('`C:\\My Project\\App.tsx:2`'), { kind: 'path', path: 'C:/My Project/App.tsx', line: 2 });
assert.deepEqual(local('"D:/My Project/"'), { kind: 'path', path: 'D:/My Project' });
assert.deepEqual(local('https://example.com/a?q=x#h'), { kind: 'url', url: 'https://example.com/a?q=x#h' });
for (const text of ['and/or', 'yes/no', 'javascript:alert(1)', 'file:///C:/app.ts', 'C:app.ts', '\\\\server\\share\\file.ts', '//server/share/file.ts', '\\\\?\\C:\\file.ts', '\\\\.\\pipe\\foo', 'app.ts:0', 'foo.ts\nbar.ts', 'https://a.com/x y']) {
  assert.equal(local(text), null, `rejected ${text}`);
}
assert.equal(classifyMessageLink('app.ts'), null, 'relative links need a project root');
assert.equal(classifyMessageLink('app.ts', '\\\\server\\share'), null, 'UNC root is refused');
const spans = parseSpans('Read https://example.com/docs?q=x, then `D:\\My Project\\app.ts:12` and src/file.ts:7.');
assert(spans.some(s => s.kind === 'link' && s.url === 'https://example.com/docs?q=x'));
assert(spans.some(s => s.kind === 'path' && s.text === 'D:\\My Project\\app.ts:12'));
assert(spans.some(s => s.kind === 'path' && s.text === 'src/file.ts:7'));
assert(parseSpans('"D:/My Project/file.ts"').some(s => s.kind === 'path' && s.text === 'D:/My Project/file.ts'));
assert(parseSpans('https://example.com/a_(b).').some(s => s.kind === 'link' && s.url.endsWith('/a_(b)')));
assert(parseSpans('\\\\?\\C:\\file.ts').every(s => s.kind !== 'path' || local(s.text) === null), 'no partial device path becomes local');
assert.equal(spansToText(parseSpans('<script>alert(1)</script>')), '<script>alert(1)</script>');
assert(parseSpans('`npm run check`').some(s => s.kind === 'code'));
console.log('All message link checks passed (paths, roots, URL boundaries, UNC, prose and code).');
