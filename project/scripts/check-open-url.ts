import { urlsToOpen } from '../src/renderer/lib/browser/url-intent';

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`ok   ${name}`);
  else { failures++; console.log(`FAIL ${name}`, detail ?? ''); }
}

check('a dev server line names its local address', urlsToOpen('  ➜  Local:   http://localhost:5173/').join() === 'http://localhost:5173/');
check('127.0.0.1 with a port counts', urlsToOpen('Server running at http://127.0.0.1:8080').join() === 'http://127.0.0.1:8080');
check('an "open … in your browser" line names its address', urlsToOpen('Open https://example.com/login?code=abc in your browser to continue.').join() === 'https://example.com/login?code=abc');
check('a trailing full stop is not part of the address', urlsToOpen('Visit http://localhost:3000.').join() === 'http://localhost:3000');
check('a plain mention of a remote address is not a request', urlsToOpen('See https://docs.example.com/guide for details').length === 0);
check('a line with no address opens nothing', urlsToOpen('Compiled successfully in 1.2s').length === 0);
check('the same address is listed once', urlsToOpen('http://localhost:5173 (open http://localhost:5173)').length === 1);

if (failures) { console.log(`\n${failures} open-url check(s) failed.`); process.exit(1); }
console.log('\nAll open-url checks passed.');
