const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const helper = read('src-tauri/src/agent_bus.js').replace(/^#!.*\n/, '');
const env = { SPALE_BUS_URL: 'http://127.0.0.1:43210', SPALE_BUS_TOKEN: 'fixture-local-token', SPALE_AGENT_ID: 'tile.fixture-stamp' };
let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log('PASS ' + name); };
process.setMaxListeners(32);

function run(args, answers = []) {
  const calls = [], lines = [], waits = [];
  return new Promise((resolve, reject) => {
    const stopped = {};
    const context = {
      URL, Date,
      AbortSignal: { timeout: (ms) => { waits.push(ms); return AbortSignal.timeout(ms); } },
      setTimeout: (fn) => setImmediate(fn),
      process: { env, argv: ['node', 'helper', ...args], exit(code) { resolve({ code, calls, lines, waits }); } },
      console: { log: (x) => lines.push(String(x)), error: (x) => lines.push(String(x)) },
      fetch: async (url, options) => {
        calls.push({ url, body: options.body ? JSON.parse(options.body) : undefined, headers: options.headers });
        const next = answers.shift();
        if (next === undefined) throw Error('fixture-private-detail-must-not-leak');
        if (next instanceof Error) throw next;
        const [status, body] = Array.isArray(next) ? next : [200, next];
        return { status, text: async () => JSON.stringify(body) };
      },
    };
    context.Promise = Promise;
    process.once('unhandledRejection', (error) => { if (error !== stopped) reject(error); });
    try { vm.runInNewContext(helper, context); } catch (error) { if (error !== stopped) reject(error); }
  });
}

(async () => {
  const pending = { status: 'pending', requestId: 'r1' };
  const granted = { status: 'granted', requestId: 'r1', reference: 'spale-secret-fixture' };

  const asked = await run(['secret', 'request', '--label', 'Stripe test key', '--reason', 'Run the tests.'], [pending, pending, new Error('busy bus'), granted]);
  check('a request waits through a missed poll and prints only the answer', () => {
    assert.equal(asked.code, 0);
    assert.deepEqual(asked.calls.map((c) => new URL(c.url).pathname), ['/secret/request', '/secret/status', '/secret/status', '/secret/status']);
    assert.deepEqual(asked.calls[0].body, { label: 'Stripe test key', reason: 'Run the tests.' });
    assert.equal(asked.calls[0].headers['x-spale-agent'], env.SPALE_AGENT_ID);
    assert.equal(JSON.parse(asked.lines[0]).reference, granted.reference);
  });

  const refused = await run(['secret', 'request', '--label', 'Key', '--reason', 'Why'], [{ status: 'refused', requestId: 'r1', message: 'The owner refused.' }]);
  check('a refusal is a plain result and not a stall', () => {
    assert.equal(refused.code, 0);
    assert.equal(refused.calls.length, 1);
    assert.equal(JSON.parse(refused.lines[0]).status, 'refused');
  });

  const waited = await run(['secret', 'wait', 'r1'], [granted]);
  check('wait picks up an earlier request', () => {
    assert.equal(waited.code, 0);
    assert.deepEqual(waited.calls[0].body, { requestId: 'r1' });
  });

  const file = await run(['secret', 'file', 'spale-secret-fixture'], [{ status: 'delivered', file: 'C:\\private\\a.secret' }]);
  check('a reference becomes a file path, not a value', () => {
    assert.equal(file.code, 0);
    assert.equal(new URL(file.calls[0].url).pathname, '/secret/file');
    assert.deepEqual(file.calls[0].body, { reference: 'spale-secret-fixture' });
  });

  const patient = await run(['secret', 'done', 'spale-secret-fixture'], [{ status: 'deleted' }]);
  check('a redemption and its clean-up wait out a busy bus, and a status poll does not', () => {
    assert.deepEqual(file.waits, [30000]);
    assert.deepEqual(patient.waits, [30000]);
    assert.deepEqual(asked.waits.slice(0, 2), [5000, 5000]);
  });

  const lost = await run(['secret', 'file', 'spale-secret-fixture'], [new Error('The operation was aborted due to timeout')]);
  check('a redemption that got no answer fails plainly and says to retry', () => {
    assert.equal(lost.code, 1);
    assert.match(lost.lines.join(' '), /retry/);
  });

  const stranger = await run(['secret', 'file', 'spale-secret-other'], [[403, { status: 'unavailable', message: 'That is not available to this agent.' }]]);
  check('a stranger reference fails', () => assert.equal(stranger.code, 1));

  const done = await run(['secret', 'done', 'spale-secret-fixture'], [{ status: 'deleted' }]);
  check('done removes the delivery', () => assert.equal(new URL(done.calls[0].url).pathname, '/secret/done'));

  const held = await run(['secret', 'done', 'spale-secret-fixture'], [{ status: 'held', message: 'A program still has it open.' }]);
  check('done passes on that the file is still there', () => assert.equal(JSON.parse(held.lines[0]).status, 'held'));

  for (const args of [['secret'], ['secret', 'request', '--label', 'Key'], ['secret', 'request', '--label', '--reason', 'x'], ['secret', 'read', 'anthropicApiKey']]) {
    const wrong = await run(args);
    check('no call is made for: ' + args.join(' '), () => { assert.equal(wrong.code, 1); assert.equal(wrong.calls.length, 0); });
  }

  const native = read('src-tauri/src/agent_secrets.rs').split('#[cfg(test)]\nmod tests')[0];
  check('nothing in the native module logs or prints', () => {
    assert.doesNotMatch(native, /\b(logline|eprintln!|println!|dbg!|log::)/);
    assert.doesNotMatch(native, /telemetry|diagnostic_report|memory_write|board::/);
  });
  check('the held value cannot be formatted, copied or serialized', () => {
    assert.match(native, /\nstruct Hidden\(Vec<u8>\);/);
    assert.doesNotMatch(native.split('\nstruct Hidden')[0].split('\n').slice(-3).join('\n'), /derive/);
    assert.doesNotMatch(native, /impl[^\n]*(Debug|Display|Clone|Serialize)[^\n]*for Hidden/);
  });
  check('the file is created with its ACL by a native call, not by chmod', () => {
    assert.match(native, /CreateFileW/);
    assert.match(native, /D:P\(A;;FA;;;\{sid\}\)/);
    assert.match(native, /CREATE_NEW/);
    assert.match(native, /LOCALAPPDATA/);
    assert.doesNotMatch(native, /chmod|icacls/);
  });
  check('only the owner answer reads a stored value', () => {
    assert.equal((native.match(/secrets::value_of/g) || []).length, 1);
    const answer = native.slice(native.indexOf('pub fn answer('), native.indexOf('pub fn forget('));
    assert.match(answer, /secrets::value_of/);
    const main = read('src-tauri/src/main.rs');
    assert.match(main, /"agentSecretPending" \| "agentSecretAnswer" \| "agentSecretForget" => \{\n\s+if window\.label\(\) != "main"/);
    assert.equal((read('src-tauri/src/agentbus.rs').match(/value_of/g) || []).length, 0);
  });
  check('automation has no operation on the card', () => {
    const catalogue = JSON.parse(read('src/shared/automation-catalog.json'));
    assert.equal(catalogue.operations.filter((op) => /secret/i.test(op.name + (op.method || ''))).length, 0);
  });
  check('both MCP servers list the tool and the session variables are names', () => {
    assert.match(read('src-tauri/src/memmcp.rs'), /agent_secrets::mcp_tool\(\)/);
    assert.match(read('src-tauri/src/agent_bridge.rs'), /agent_secrets::mcp_tool\(\)/);
    assert.match(read('src-tauri/src/memcfg.rs'), /SESSION_VARIABLES: \[&str; 4\] = \["SPALE_BUS_URL", "SPALE_BUS_TOKEN", "SPALE_AGENT_ID", "SPALE_BUS_HELPER"\]/);
  });
  check('a wait on the owner leaves both MCP servers free', () => {
    for (const file of ['src-tauri/src/memmcp.rs', 'src-tauri/src/agent_bridge.rs']) {
      const server = read(file);
      assert.match(server, /agent_secrets::mcp_begin\(/);
      assert.match(server, /agent_secrets::mcp_cancelled\(req\)/);
      assert.match(server, /agent_secrets::mcp_send\(/);
      assert.doesNotMatch(server, /stdout\(\)\.lock\(\)/, 'a loop holding stdout would shut an answer out');
    }
  });
  check('a plain tile speaks for the folder its CLI runs in', () => {
    const term = read('src-tauri/src/term.rs');
    const running = term.slice(term.indexOf('fn running_agent('), term.indexOf('fn cli_folder('));
    assert.match(running, /and_then\(cli_folder\)\.unwrap_or_default\(\)/);
    assert.doesNotMatch(running, /"cwd": s\.cwd/);
  });
  check('the claim about stored keys stops where it stops', () => {
    assert.match(read('src/renderer/components/agent-secrets/AgentSecretCard.tsx'), /Any program on your account/);
  });
  check('agents are told once, in the shared guidance', () => {
    const lines = read('src/renderer/lib/swarm/prompts.ts').split('\n').filter((line) => line.includes('request_secret'));
    assert.equal(lines.length, 1);
    assert.match(read('src-tauri/src/chat_browser.rs'), /secret request --label/);
  });
  check('the card does not promise what a file cannot keep', () => {
    const card = read('src/renderer/components/agent-secrets/AgentSecretCard.tsx');
    assert.doesNotMatch(card, /only this agent/i);
    assert.doesNotMatch(card, /only your account can open/i);
    assert.match(card, /Goes once, as a private file, not through chat or the terminal\. Other programs on your account can read it until deleted\./);
    assert.match(card, /It stays in Studio until you forget it, long after the file is gone\. Any program on your account, an agent's shell too, could decrypt it\./);
  });
  check('the agent is never the first or the loudest voice on the card', () => {
    const card = read('src/renderer/components/agent-secrets/AgentSecretCard.tsx');
    const css = read('src/renderer/components/agent-secrets/agent-secret-card.css');
    const box = card.slice(card.indexOf('<section className="agent-secret-said"'), card.indexOf('</section>'));
    assert.ok(box.indexOf('agent-secret-mark') > -1 && box.indexOf('agent-secret-mark') < box.indexOf('{request.label}'));
    assert.match(box, /<dt>For<\/dt><dd className="agent-secret-words">\{request\.label\}<\/dd>/);
    assert.match(box, /<dt>Why<\/dt><dd className="agent-secret-words">\{request\.reason\}<\/dd>/);
    assert.doesNotMatch(css.match(/^\.agent-secret-words \{[^}]*\}/m)[0], /font-weight|color:/);
    assert.match(css, /^\.agent-secret-said \{[^}]*border:1px solid/m);
    assert.doesNotMatch(css.match(/^\.agent-secret-confirm \{[^}]*\}/m)[0], /border:/);
  });
  check('one press answers one card', () => {
    const card = read('src/renderer/components/agent-secrets/AgentSecretCard.tsx');
    assert.match(card, /if \(e\.repeat\) return;/);
    assert.match(card, /const close = \(\) => \{\s+if \(!armed\) return;/);
    assert.match(card, /className="agent-secret-close"[^>]*disabled=\{busy \|\| !armed\}/);
    assert.match(card, /key="refuse"[^>]*disabled=\{busy \|\| !armed\}/);
  });
  check('the value stays out of React', () => {
    const card = read('src/renderer/components/agent-secrets/AgentSecretCard.tsx');
    assert.doesNotMatch(card, /\bvalue=\{|defaultValue/);
    assert.match(card, /<input ref=\{field\} type="password"/);
  });
  check('the engine is left no way to show the value', () => {
    const css = read('src/renderer/components/agent-secrets/agent-secret-card.css');
    const card = read('src/renderer/components/agent-secrets/AgentSecretCard.tsx');
    assert.match(css, /^\.agent-secret-field input::-ms-reveal \{ display:none \}$/m);
    assert.match(card, /e\.altKey && e\.key === 'F8'\) e\.preventDefault\(\)/);
  });
  check('the clock keeps to itself, so a tick cannot redraw the form', () => {
    const card = read('src/renderer/components/agent-secrets/AgentSecretCard.tsx');
    const clock = card.slice(card.indexOf('function TimeLeft('), card.indexOf('function SecretForm('));
    const form = card.slice(card.indexOf('function SecretForm('), card.indexOf('export function AgentSecretCard'));
    assert.match(clock, /setInterval/);
    assert.doesNotMatch(form, /setInterval|Date\.now/);
    assert.match(form, /<TimeLeft until=\{request\.closesAt\} \/>/);
  });
  check('Postie asks, in its own colour', () => {
    const card = read('src/renderer/components/agent-secrets/AgentSecretCard.tsx');
    assert.match(card, /<BudPicture bud="postie" moving /);
    assert.match(card, /budById\('postie'\)\.tone/);
  });
  check('Give is the tone fill of the go button, and hover stays gentle', () => {
    const css = read('src/renderer/components/agent-secrets/agent-secret-card.css');
    const pane = read('src/renderer/components/routines/RoutinesPane.tsx');
    assert.match(pane, /\.rt-btn-go \{[^}]*color-mix\(in srgb, var\(--bud\) 36%, var\(--bg-raised\)\)/);
    assert.match(pane, /\.rt-btn-go:hover:not\(:disabled\) \{ background: color-mix\(in srgb, var\(--bud\) 28%, var\(--bg-raised\)\)/);
    assert.match(css, /\.agent-secret-give \{ background:color-mix\(in srgb,var\(--tone\) 36%,var\(--bg-raised\)\)/);
    assert.match(css, /\.agent-secret-give:hover:not\(:disabled\) \{ background:color-mix\(in srgb,var\(--tone\) 28%,var\(--bg-raised\)\) \}/);
    assert.match(css, /\.agent-secret-quiet, \.agent-secret-give \{[^}]*[\s;]color:var\(--text-primary\)/);
  });
  check('the product text has no em dash', () => {
    for (const file of ['src/renderer/components/agent-secrets/AgentSecretCard.tsx', 'src/renderer/lib/agent-secrets.ts']) {
      assert.doesNotMatch(read(file), /\u2014/);
    }
    assert.doesNotMatch(native.split('pub fn mcp_tool')[1] + native.split('const WAITING')[1].split('/// A secret in this')[0], /\u2014/);
  });
  check('text on the card does not take the accent colour', () => {
    const css = read('src/renderer/components/agent-secrets/agent-secret-card.css');
    assert.doesNotMatch(css, /(^|[\s;{])color:\s*var\(--(accent|text-accent)/m);
    assert.doesNotMatch(css, /--text-muted|--text-on-accent|var\(--accent/);
    const colours = [...css.matchAll(/(?:^|[\s;{])color:\s*([^;}]+?)\s*[;}]/gm)].map((m) => m[1]);
    assert.ok(colours.length > 0);
    for (const colour of colours) assert.match(colour, /^var\(--text-(primary|secondary|tertiary)\)$/);
  });
  console.log(`Agent secrets: ${checks} checks passed.`);
})().catch((error) => { console.error(error); process.exit(1); });
