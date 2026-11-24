
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const source = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'src/renderer/lib/application-diagnostics.ts');
const window = new EventTarget();
const reported = [], disposed = [];
let incident, checks = 0, observed = 0;
window.spalestudio = {
  onDiagnosticIncident: callback => { incident = callback; return () => { incident = undefined; }; },
};
const context = vm.createContext({ window, Error, __hot: { data: {}, dispose: callback => disposed.push(callback) } });
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} }; cache.set(file, module);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8').replaceAll('import.meta.hot', '__hot'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const require = id => {
    if (id === '../stores/diagnostic-report-store') return { reportDiagnostic: (...args) => reported.push(args) };
    assert(id.startsWith('.'), 'Unexpected external dependency: ' + id);
    const base = file === source ? path.join(root, 'src/renderer/lib') : path.dirname(file);
    return load(path.resolve(base, id + '.ts'));
  };
  vm.runInContext('(function(require,module,exports){' + code + '\n})', context, { filename: file })(require, module, module.exports);
  return module.exports;
}
const boundary = load(source);
window.addEventListener('error', () => { observed++; });
const message = 'ResizeObserver loop completed with undelivered notifications.';
const flush = () => new Promise(resolve => setImmediate(resolve));
function event(type, fields) {
  const value = new Event(type, { cancelable: true });
  for (const [key, field] of Object.entries(fields)) Object.defineProperty(value, key, { value: field });
  return value;
}
async function check(name, run) { await run(); checks++; console.log('PASS ' + name); }
async function sendError(fields, expected = true) {
  const reportsBefore = reported.length, seenBefore = observed;
  const input = event('error', { message, lineno: 0, colno: 0, ...fields });
  assert.equal(window.dispatchEvent(input), true, 'Other listeners/default browser behavior remain intact');
  await flush();
  assert.equal(reported.length, reportsBefore + Number(expected), 'Application report count');
  assert.equal(observed, seenBefore + 1, 'Independent error listener still runs');
  assert.equal(input.defaultPrevented, false, 'Notice is not globally suppressed');
  return input;
}
(async () => {
  await check('source-less browser delivery notice does not become an application error', () => sendError({ error: null }, false));
  await check('absent ErrorEvent.error is the same browser notice', () => sendError({}, false));
  await check('a real Error with the exact same message remains reportable', async () => {
    await sendError({ error: new Error(message) });
  });
  await check('same-message event with a source line remains reportable', () => sendError({ error: null, lineno: 17 }));
  await check('same-message event with a source column remains reportable', () => sendError({ error: null, colno: 9 }));
  await check('same-message event with unknown source coordinates remains reportable', () => sendError({ error: null, lineno: undefined, colno: undefined }));
  await check('unrelated source-less errors remain reportable', () => sendError({ error: null, message: 'Script error.' }));
  await check('near-match and older nonstandard wording remain reportable', async () => {
    await sendError({ error: null, message: message + ' Additional failure.' });
    await sendError({ error: null, message: 'ResizeObserver loop limit exceeded' });
  });
  await check('non-null error payloads are never classified as browser notices', () => sendError({ error: message }));
  await check('unhandled rejection with identical wording remains reportable', async () => {
    const before = reported.length, reason = new Error(message);
    const input = event('unhandledrejection', { reason }); window.dispatchEvent(input); await flush();
    assert.equal(reported.length, before + 1);
    assert.equal(reported.at(-1)[4].operation, 'unhandled-rejection'); assert.equal(input.defaultPrevented, false);
  });
  await check('explicit application capture and native incidents remain unchanged', async () => {
    const reportsBefore = reported.length;
    boundary.captureApplicationError(new Error(message), 'renderer', 'render'); await flush();
    assert.equal(reported.length, reportsBefore + 1); assert.equal(reported.at(-1)[4].operation, 'render');
    incident({ code: 'app-error', id: 'native-incident', details: { operation: 'process-exit' } }); await flush();
    assert.equal(reported.length, reportsBefore + 2); assert.equal(reported.at(-1)[3], 'native-incident');
  });
  await check('source coordinates survive a missing Error object without leaking its text', async () => {
    await sendError({error:null,message:'privateName is not defined',filename:'http://localhost/src/renderer/components/swarm/SwarmPanel.tsx',lineno:28,colno:4});
    assert.equal(reported.at(-1)[4].errorCode,'reference-missing');
    assert.equal(JSON.stringify(reported.at(-1)[4].stack),JSON.stringify([{module:'SwarmPanel',line:28,column:4,file:'SwarmPanel.tsx'}]));
    assert(!JSON.stringify(reported.at(-1)).includes('privateName'));
    assert(!JSON.stringify(reported.at(-1)).includes('localhost'));
  });
  await check('HMR disposal removes only the application listeners', async () => {
    const before = reported.length, seenBefore = observed;
    disposed.forEach(callback => callback()); assert.equal(incident, undefined);
    window.dispatchEvent(event('error', { error: new Error('after disposal') }));
    window.dispatchEvent(event('unhandledrejection', { reason: new Error('after disposal') })); await flush();
    assert.equal(reported.length, before); assert.equal(observed, seenBefore + 1);
  });
  console.log('Application diagnostic boundary: ' + checks + ' checks passed; no native actions.');
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
