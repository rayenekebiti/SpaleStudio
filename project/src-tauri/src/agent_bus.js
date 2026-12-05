#!/usr/bin/env node
//   node spale-bus.mjs secret file <reference>
//   node spale-bus.mjs secret done <reference>
const BUS_URL = process.env.SPALE_BUS_URL;
const TOKEN = process.env.SPALE_BUS_TOKEN;
const ME = process.env.SPALE_AGENT_ID;
if (!BUS_URL || !TOKEN || !ME) {
  console.error('Not running inside a SpaleStudio agent terminal.');
  process.exit(1);
}

let endpoint;
try { endpoint = new URL(BUS_URL); } catch {}
if (!endpoint || endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' ||
    !endpoint.port || endpoint.username || endpoint.password ||
    endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
  console.error('The local agent connection is unavailable.');
  process.exit(1);
}
const [verb, ...rest] = process.argv.slice(2);

const PATIENT_PATHS = ['/send', '/broadcast', '/secret/file', '/secret/done'];

async function call(path, method, body) {
  const res = await fetch(endpoint.origin + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(PATIENT_PATHS.includes(path) ? 30000 : 5000),
    headers: {
      'content-type': 'application/json',
      'x-spale-token': TOKEN,
      'x-spale-agent': ME,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try { return { status: res.status, body: JSON.parse(text) }; }
  catch { return { status: res.status, body: text }; }
}

const SECRET_WAIT_MS = 100000;
async function waitForSecret(first) {
  const started = Date.now();
  let last = first;
  while (last.body && last.body.status === 'pending' && Date.now() - started < SECRET_WAIT_MS) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const next = await call('/secret/status', 'POST', { requestId: last.body.requestId }).catch(() => null);
    if (next) last = next;
  }
  return last;
}
function secretFlag(args, name) {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] && !args[at + 1].startsWith('--') ? args[at + 1] : '';
}

const unavailable = () => {
  console.error('The local agent request failed. No permission was granted. Check Studio and retry.');
  process.exit(1);
};
const out = (r) => {
  if (r.status === 404 && r.body && r.body.error === 'not_found') {
    console.error('SpaleStudio does not see an agent running in this terminal. The bus answers agents only: run claude, codex or another agent CLI here and retry from inside it.');
    process.exit(1);
  }
  console.log(typeof r.body === 'string' ? r.body : JSON.stringify(r.body, null, 2));
  process.exit(r.status >= 400 ? 1 : 0);
};

if (verb === 'agents' || verb === 'list') {
  call('/agents', 'GET').then(out).catch(unavailable);
} else if (verb === 'workspace') {
  call('/agents', 'GET').then((r) => {
    if (r.status >= 400 || !r.body || typeof r.body !== 'object') return out(r);
    const mine = r.body.me && r.body.me.workspace;
    const here = (r.body.agents || []).filter((a) => mine && a.workspace && a.workspace.id === mine.id);
    out({ status: r.status, body: { workspace: mine || null, me: r.body.me, agents: here } });
  }).catch(unavailable);
} else if (verb === 'inbox') {
  call('/inbox?since=' + (Number(rest[0]) || 0), 'GET').then(out).catch(unavailable);
} else if (verb === 'send') {
  const to = rest[0];
  const text = rest.slice(1).join(' ');
  if (!to || !text) { console.error('Usage: send <id-or-name> <text...>'); process.exit(1); }
  call('/send', 'POST', { to, text }).then(out).catch(unavailable);
} else if (verb === 'secret') {
  const [operation, ...args] = rest;
  if (operation === 'request' && secretFlag(args, '--label') && secretFlag(args, '--reason')) {
    call('/secret/request', 'POST', { label: secretFlag(args, '--label'), reason: secretFlag(args, '--reason') })
      .then(waitForSecret).then(out).catch(unavailable);
  } else if (operation === 'wait' && args.length === 1) {
    call('/secret/status', 'POST', { requestId: args[0] }).then(waitForSecret).then(out).catch(unavailable);
  } else if (operation === 'file' && args.length === 1) {
    call('/secret/file', 'POST', { reference: args[0] }).then(out).catch(unavailable);
  } else if (operation === 'done' && args.length === 1) {
    call('/secret/done', 'POST', { reference: args[0] }).then(out).catch(unavailable);
  } else {
    console.error('Usage: secret request --label <what> --reason <why> | secret wait <request-id> | secret file <reference> | secret done <reference>');
    process.exit(1);
  }
} else if (verb === 'browser') {
  if (rest.length !== 1) { console.error('Usage: browser <http-or-https-url>'); process.exit(1); }
  call('/workspace', 'POST', { action: 'browser', url: rest[0] }).then(out).catch(unavailable);
} else if (verb === 'language') {
  if (rest.length > 1) { console.error('Usage: language [code]'); process.exit(1); }
  call('/language', 'POST', rest[0] ? { language: rest[0] } : {}).then(out).catch(unavailable);
} else if (verb === 'roles') {
  const [operation, target, role] = rest;
  if (operation === 'request' && rest.length === 3) call('/workspace', 'POST', { action: 'roles', operation, target, role }).then(out).catch(unavailable);
  else if (operation === 'status' && rest.length === 2) call('/workspace', 'POST', { action: 'roles', operation, id: target }).then(out).catch(unavailable);
  else { console.error('Usage: roles request <agent-id-or-name> <role> | roles status <request-id>. Only the Operator approves.'); process.exit(1); }
} else if (verb === 'branches') {
  const [operation, agent] = rest;
  if (operation !== 'merge' || rest.length !== 2 || !agent) { console.error('Usage: branches merge <agent-name>. SpaleStudio merges the branch of that agent into spale/integration and runs the checks.'); process.exit(1); }
  call('/workspace', 'POST', { action: 'branches', operation, agent }).then(out).catch(unavailable);
} else if (verb === 'permissions') {
  const [operation = 'list', key, value] = rest;
  if (!['list', 'request', 'status'].includes(operation)) { console.error('Only the Operator may approve permission changes. Usage: permissions list | request <key> <value> | status <request-id>'); process.exit(1); }
  call('/workspace', 'POST', { action: 'permissions', operation, key, value, id: key }).then(out).catch(unavailable);
} else if (verb === 'broadcast') {
  const text = rest.join(' ');
  if (!text) { console.error('Usage: broadcast <text...>'); process.exit(1); }
  call('/broadcast', 'POST', { text }).then(out).catch(unavailable);
} else {
  console.error('Usage: agents | workspace | inbox [since] | send <id-or-name> <text...> | broadcast <text...> | browser <http-or-https-url> | secret request --label <what> --reason <why> | language [code] | permissions list | permissions request <key> <value> | permissions status <request-id> | branches merge <agent-name>');
  process.exit(1);
}
