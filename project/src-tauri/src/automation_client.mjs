#!/usr/bin/env node
import net from 'node:net';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_INPUT = 128 * 1024;
const MAX_OUTPUT = 4 * 1024 * 1024;
export function endpoint(env = process.env) {
  const pipe = env.SPALE_AUTOMATION_PIPE || '';
  const token = env.SPALE_AUTOMATION_TOKEN || '';
  if (!/^\\\\\.\\pipe\\spalestudio-automation-[a-f0-9]{64}$/.test(pipe) || !/^[a-f0-9]{64}$/.test(token)) {
    throw Error('Enable Agent Access in SpaleStudio Settings and supply its session environment. No connection is enabled by this helper.');
  }
  return { pipe, token };
}
export function connect(env = process.env) {
  const { pipe, token } = endpoint(env);
  const socket = net.createConnection(pipe);
  const pending = new Map(); let buffer = ''; let closed = false;
  const fail = () => { closed = true; for (const {reject} of pending.values()) reject(Error('Studio automation disconnected or revoked. Do not repeat an uncertain mutation with a new requestId.')); pending.clear(); };
  socket.setEncoding('utf8'); socket.on('error', fail); socket.on('close', fail);
  socket.on('data', chunk => {
    buffer += chunk;
    if (Buffer.byteLength(buffer) > MAX_OUTPUT) { socket.destroy(); return; }
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
      try { const value = JSON.parse(line); const entry = pending.get(String(value.id)); if (entry) { pending.delete(String(value.id)); entry.resolve(value); } }
      catch { socket.destroy(); }
    }
  });
  return {
    async send(request) {
      if (closed) throw Error('Studio automation disconnected.');
      const frame = JSON.stringify({token, request}) + '\n';
      if (Buffer.byteLength(frame) > MAX_INPUT) throw Error('Request exceeds 128 KiB.');
      if (!Object.hasOwn(request,'id')) { socket.write(frame); return null; }
      if (pending.has(String(request.id)) || pending.size >= 8) throw Error('Duplicate id or too many pending requests.');
      return new Promise((resolve,reject) => { pending.set(String(request.id),{resolve,reject}); socket.write(frame); });
    },
    close() { socket.destroy(); },
  };
}
export async function main(argv = process.argv.slice(2)) {
  const mode = argv[0] || 'help';
  if (mode === 'help') {
    process.stdout.write('SpaleStudio Agent Access\nSet SPALE_AUTOMATION_PIPE and SPALE_AUTOMATION_TOKEN from Settings > Agent Access.\nmcp: newline JSON-RPC on stdin/stdout\nlist: list granted operations\ncall <tool> <input.json>: submit exact JSON arguments including a stable requestId\nresult <requestId>: read a receipt (never re-executes)\nNo token is printed or saved. Stop in Studio revokes the session.\n'); return;
  }
  const link = connect();
  try {
    if (mode === 'mcp') {
      process.stdin.setEncoding('utf8'); let buffer = '';
      for await (const chunk of process.stdin) {
        buffer += chunk;
        if (Buffer.byteLength(buffer) > MAX_INPUT) throw Error('MCP input exceeds 128 KiB.');
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0,newline); buffer = buffer.slice(newline+1);
          if (!line.trim()) continue;
          let request;
          try { request = JSON.parse(line); } catch { process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n'); continue; }
          const response = await link.send(request);
          if (response) process.stdout.write(JSON.stringify(response)+'\n');
        }
      }
      return;
    }
    let request;
    if (mode === 'list') request = {jsonrpc:'2.0',id:1,method:'tools/list'};
    else if (mode === 'result' && argv[1]) request = {jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'automation_result',arguments:{requestId:argv[1]}}};
    else if (mode === 'call' && argv[1] && argv[2]) {
      if (fs.statSync(argv[2]).size > MAX_INPUT) throw Error('Input file exceeds 128 KiB.');
      const args = JSON.parse(fs.readFileSync(argv[2],'utf8').replace(/^\uFEFF/,''));
      request = {jsonrpc:'2.0',id:1,method:'tools/call',params:{name:argv[1],arguments:args}};
    } else throw Error('Unknown command. Run help.');
    const response = await link.send(request);
    process.stdout.write(JSON.stringify(response?.result?.structuredContent ?? response?.result ?? response?.error)+'\n');
    if (response?.error || response?.result?.isError) process.exitCode = 1;
  } finally { link.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
