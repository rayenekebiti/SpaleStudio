#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
let previous;
try {
  if (args.length !== 3 || args[0] !== '--previous-notify') process.exit(0);
  previous = JSON.parse(args[1]);
  if (!Array.isArray(previous) || !previous.length || previous.length > 128
    || previous.some(value => typeof value !== 'string' || value.includes('\0')) || !previous[0]) process.exit(0);
} catch { process.exit(0); }
const payload = args[2];
let complete = false;
try {
  const event = JSON.parse(payload);
  const id = value => typeof value === 'string' && value.trim().length > 0
    && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
  complete = Buffer.byteLength(payload, 'utf8') <= 65536 && event?.type === 'agent-turn-complete'
    && id(event['thread-id']) && id(event['turn-id']);
} catch { }
const run = command => new Promise(resolve => {
  let child, timer;
  const done = () => { clearTimeout(timer); resolve(); };
  try {
    child = spawn(command[0], [...command.slice(1), payload], {shell:false, windowsHide:true, stdio:'ignore'});
    child.once('error', done); child.once('exit', done);
    timer = setTimeout(() => { try { child.kill(); } catch {} done(); }, 8000);
  } catch { done(); }
});
const hook = join(dirname(fileURLToPath(import.meta.url)), 'spalecontest-agent-hook.mjs');
await Promise.all([run(previous), ...(complete ? [run([process.execPath, hook, '--agent', 'codex', '--event', 'Stop'])] : [])]);
