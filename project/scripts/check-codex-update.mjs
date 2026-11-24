import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { CodexUpdater, atomic, newer, CHECK_MS, prefetchNative, lookupNpmRelease, installNpmPackage, NPM_FRESH_ARGS } from '../src-tauri/src/codex_update.mjs';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'spale-codex-update-'));
let checks = 0;
async function check(name, test) { await test(); checks++; console.log('PASS ' + name); }
async function fixture() {
  const dir = path.join(root, String(++checks)), system = path.join(dir, 'custom user prefix', 'codex.exe');
  await fs.mkdir(path.dirname(system), { recursive: true }); await fs.writeFile(system, 'original');
  const npm = path.join(dir, 'npm-cli.js'); await fs.writeFile(npm, 'fixture');
  const cache = path.join(dir, 'updater'), home = path.join(dir, 'custom-codex-home'); await fs.mkdir(home);
  let latest = '0.155.1', now = 1_000_000, fail = false, mismatch = false, slow, probes = 0, installs = 0, fetches = 0;
  const run = async (_file, args) => {
    if (args.includes('install')) {
      installs++; if (fail) throw Error('download failed');
      const prefix = args[args.indexOf('--prefix') + 1], version = args.find(x => x.startsWith('@openai/codex@')).split('@').at(-1);
      assert(args.includes('--ignore-scripts')); assert(args.includes('--include=optional')); assert(args.includes('--registry=https://registry.npmjs.org'));
      for (const flag of NPM_FRESH_ARGS) assert(args.includes(flag)); assert(!args.includes('--prefer-offline'));
      assert(prefix.startsWith(cache + path.sep));
      const entry = path.join(prefix, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      await fs.mkdir(path.dirname(entry), { recursive: true }); await fs.writeFile(entry, version);
      await fs.writeFile(path.join(prefix, 'codex.cmd'), 'fixture');
      await fs.mkdir(path.join(prefix, 'bin'), { recursive: true }); await fs.writeFile(path.join(prefix, 'bin', 'codex'), version);
      return { stdout: '' };
    }
    probes++; if (slow) await slow;
    return { stdout: `codex-cli ${args.some(x => x.includes('versions')) && !mismatch ? latest : '0.155.0'}\n` };
  };
  const options = { root: cache, found: system, npm, codexHome: home, now: () => now, run, prefetch: async () => {}, verifyRelease: async () => {}, fetchLatest: async () => { fetches++; return latest; } };
  const make = () => new CodexUpdater(options);
  const state = async () => JSON.parse(await fs.readFile(path.join(cache, 'state.json'), 'utf8'));
  return { make, state, system, cache, home, options, get probes() {return probes;}, get installs(){return installs;}, get fetches(){return fetches;}, set latest(v){latest=v;}, set now(v){now=v;}, set fail(v){fail=v;}, set mismatch(v){mismatch=v;}, set slow(v){slow=v;} };
}
await check('versions compare numerically and reject package arguments', () => {
  assert(newer('0.155.1','0.99.8')); assert(!newer('0.155.0','0.155.1')); assert(!newer('1.2.3 --evil','1.0.0'));
});
await check('npm availability is fresh, exact, and provider independent', async () => {
  for (const packageName of ['@openai/codex', '@anthropic-ai/claude-code', 'opencode-ai', '@google/gemini-cli']) {
    const manifest = await lookupNpmRelease(packageName, '7.8.9', async (url, options) => {
      assert.equal(url, `https://registry.npmjs.org/${encodeURIComponent(packageName)}/7.8.9`);
      assert.equal(options.cache, 'no-store'); assert.equal(options.headers['Cache-Control'], 'no-cache');
      assert.equal(options.redirect, 'error'); assert(options.signal);
      return new Response(JSON.stringify({ name: packageName, version: '7.8.9' }));
    });
    assert.equal(manifest.version, '7.8.9');
    await assert.rejects(lookupNpmRelease(packageName, '7.8.9', async () => new Response('{}', { status: 404 })), /not published on npm yet/);
    await assert.rejects(lookupNpmRelease(packageName, '7.8.9', async () => new Response(JSON.stringify({ name: packageName, version: '7.8.8' }))), /mismatched/);
  }
  await assert.rejects(lookupNpmRelease('@openai/codex', '1.2.3;run', () => { throw Error('must not request'); }), /Invalid/);
});
await check('stale metadata retries once with a new cache and never substitutes a version', async () => {
  for (const packageName of ['@openai/codex', 'opencode-ai', '@google/gemini-cli']) {
    const calls = [], prefix = path.join(root, 'unpublished-prefix');
    await installNpmPackage({ packageName, target: '7.8.9', prefix, npm: 'npm-cli.js', cache: 'existing-cache', run: async (_file, args) => {
      calls.push(args);
      assert(args.includes(`${packageName}@7.8.9`));
      for (const flag of NPM_FRESH_ARGS) assert(args.includes(flag));
      if (calls.length === 1) throw Object.assign(Error('npm failed'), { stderr: 'npm error code ETARGET No matching version found' });
    } });
    assert.equal(calls.length, 2); assert.equal(calls[0].at(-1), 'existing-cache');
    assert.equal(calls[1].at(-1), path.join(prefix, '.npm-retry-cache'));
    assert.deepEqual(calls[0].slice(0, -1), calls[1].slice(0, -1));
  }
  let attempts = 0;
  await assert.rejects(installNpmPackage({ packageName: 'opencode-ai', target: '7.8.9', prefix: root, npm: 'npm', cache: root, run: async () => {
    attempts++; throw Error('ETARGET');
  } }), /after a fresh lookup/);
  assert.equal(attempts, 2);
});
await check('an unpublished hint fails before archive download or install and backs off', async () => {
  const f = await fixture(); await f.make().refresh(); let checks = 0;
  f.options.verifyRelease = async target => { checks++; assert.equal(target, '0.155.1'); throw Error('Exact release is not published on npm yet'); };
  f.options.prefetch = async () => { throw Error('must not download a native archive'); };
  assert.match((await f.make().prepare()).warning, /not published/);
  assert.equal((await f.make().prepare()).path, f.system);
  assert.equal(checks, 1); assert.equal(f.installs, 0); assert.equal((await f.state()).managed, undefined);
  assert.equal(await fs.readFile(f.system, 'utf8'), 'original');
});
await check('old stale-cache failures recover immediately with the fixed policy', async () => {
  const f = await fixture(); await f.make().refresh(); const state = await f.state();
  state.failure = { target: '0.155.1', reason: 'npm error ETARGET No matching version found', retryAt: 9_000_000 };
  await fs.writeFile(path.join(f.cache, 'state.json'), JSON.stringify(state));
  assert((await f.make().prepare()).updated); assert.equal(f.installs, 1); assert.equal((await f.state()).failure, undefined);
});
await check('ordinary launches use local cached evidence without network or npm', async () => {
  const f=await fixture(); assert.equal((await f.make().prepare()).path,f.system); await f.make().prepare();
  assert.equal(f.fetches,0); assert.equal(f.installs,0); assert.equal(f.probes,1);
});
await check('discovery is persisted and is not repeated at every app restart', async () => {
  const f=await fixture(); await f.make().refresh(); await f.make().refresh(); assert.equal(f.fetches,1);
  f.now=1_000_000+CHECK_MS+1; await f.make().refresh(); assert.equal(f.fetches,2);
});
await check('a known update installs once in an isolated prefix and verifies before launching', async () => {
  const f=await fixture(); await f.make().refresh(); const first=await f.make().prepare(); const next=await f.make().prepare();
  assert(first.updated); assert.equal(next.path,first.path); assert.equal(next.updated,false); assert.equal(f.installs,1);
  assert.equal(await fs.readFile(f.system,'utf8'),'original'); assert.equal((await f.state()).managed.version,'0.155.1');
});
await check('parallel launches share the completed update instead of racing npm', async () => {
  const f=await fixture(); await f.make().refresh(); const both=await Promise.all([f.make().prepare(),f.make().prepare()]);
  assert.equal(f.installs,1); assert.equal(both[0].path,both[1].path);
});
await check('offline discovery never blocks a launch or replaces the usable CLI', async () => {
  const f=await fixture(); let release; const wait=new Promise(r=>release=r); f.options.fetchLatest=async()=>{await wait;throw Error('offline')};
  const discovery=f.make().refresh(); await new Promise(r=>setTimeout(r,30));
  const result=await Promise.race([f.make().prepare(),new Promise((_,rej)=>setTimeout(()=>rej(Error('launch waited for network')),1000))]);
  assert.equal(result.path,f.system); release(); await discovery;
});
await check('failed downloads preserve the old install and back off repeated launch attempts', async () => {
  const f=await fixture(); await f.make().refresh(); f.fail=true;
  const first = await f.make().prepare(), next = await f.make().prepare();
  assert.equal(first.path, f.system); assert.equal(first.version, '0.155.0'); assert.equal(first.updated, false);
  assert.match(first.warning, /Continuing with verified Codex 0.155.0/); assert.deepEqual(next, first); assert.equal(f.installs,1);
  assert.equal(await fs.readFile(f.system,'utf8'),'original'); assert.equal((await f.state()).managed,undefined);
  assert.equal((await f.state()).failure.reason, 'download failed');
  assert.match((await f.make().prepare()).warning, /download failed/);
  const progress = JSON.parse(await fs.readFile(path.join(f.cache, 'progress.json'), 'utf8'));
  assert.equal(progress.installed, true); assert.equal(progress.state, 'ready'); assert.equal(progress.version, '0.155.0');
});
await check('a partial or wrong-version package never becomes the launch target', async () => {
  const f=await fixture(); await f.make().refresh(); f.mismatch=true;
  const result = await f.make().prepare(); assert.equal(result.path, f.system); assert.match(result.warning, /expected 0.155.1/); assert.equal((await f.state()).managed,undefined);
});
await check('a failed optional update keeps the verified private launcher usable for Chat', async () => {
  const f = await fixture(); await f.make().refresh(); const installed = await f.make().prepare();
  f.latest = '0.155.2'; f.now = 1_000_000 + CHECK_MS + 1; await f.make().refresh(); f.fail = true;
  const prepared = await f.make().prepare();
  assert.equal(prepared.path, installed.path); assert.equal(prepared.version, '0.155.1'); assert.equal(prepared.updated, false);
  assert.match(prepared.warning, /Continuing with verified Codex 0.155.1/);
  assert.equal((await f.make().prepare()).path, installed.path); assert.equal(f.installs, 2);
  assert.equal((await f.state()).managed.version, '0.155.1');
});
await check('a failed repair never claims a broken CLI is a usable fallback', async () => {
  const f = await fixture(); await f.make().refresh(); f.fail = true; const run = f.options.run;
  f.options.run = (file, args, ...rest) => { if (file === f.system) throw Error('broken launcher'); return run(file, args, ...rest); };
  await assert.rejects(f.make().prepare(), error => error.errorCode === 'installation-broken' && !error.installed);
  await assert.rejects(f.make().prepare(), error => error.errorCode === 'update-pending' && !error.installed);
  assert.equal(f.installs, 1);
});
await check('CODEX_HOME version signals trigger updates without a startup network check', async () => {
  const f=await fixture(); await fs.writeFile(path.join(f.home,'version.json'),JSON.stringify({latest_version:'0.155.1'}));
  assert((await f.make().prepare()).updated); assert.equal(f.fetches,0);
});
await check('unsafe cache version strings cannot become commands or installation paths', async () => {
  const f=await fixture(); await fs.writeFile(path.join(f.home,'version.json'),JSON.stringify({latest_version:'1.2.3; bad'}));
  assert.equal((await f.make().prepare()).path,f.system); assert.equal(f.installs,0);
});
await check('a partial global npm install recovers into a verified private copy', async () => {
  const f=await fixture(); await f.make().refresh(); const original=f.options.run;
  f.options.run=async (file,args,...rest)=> {if(file===f.system) throw Error('Missing optional dependency');return original(file,args,...rest);};
  const prepared=await f.make().prepare(); assert(prepared.updated); assert.equal(prepared.version,'0.155.1');
  assert.equal((await f.make().prepare()).path,prepared.path); assert.equal(f.installs,1);
});
await check('a damaged managed copy is replaced in a new directory, never in place', async () => {
  const f=await fixture(); await f.make().refresh(); const first=await f.make().prepare();
  const original=f.options.run; await fs.appendFile(first.path,'damaged');
  f.options.run=async(file,args,...rest)=>{ if (args.some(a=>a.startsWith(path.dirname(first.path)))) throw Error('damaged native package'); return original(file,args,...rest); };
  const second=await f.make().prepare(); assert(second.updated); assert.notEqual(second.path,first.path);
  assert.equal(f.installs,2); assert.equal(await fs.readFile(first.path,'utf8'),'fixturedamaged');
});
await check('a crashed helper lock is recovered on the next explicit launch', async () => {
  const f=await fixture(); await fs.mkdir(f.cache,{recursive:true}); await fs.writeFile(path.join(f.cache,'update.lock'),JSON.stringify({pid:2147483646}));
  assert.equal((await f.make().prepare()).path,f.system);
});
async function npmShape(f, declared = '0.155.0') {
  const prefix = path.dirname(f.system), shim = path.join(prefix, 'codex.cmd');
  const pkg = path.join(prefix, 'node_modules', '@openai', 'codex');
  const entry = path.join(pkg, 'bin', 'codex.js');
  const triple = process.platform === 'win32' ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`
    : process.platform === 'darwin' ? `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`
    : `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-musl`;
  const platform = path.join(pkg, 'node_modules', '@openai', `codex-${process.platform}-${process.arch}`);
  const binary = path.join(platform, 'vendor', triple, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  await fs.mkdir(path.dirname(entry), { recursive: true });
  await fs.mkdir(path.dirname(binary), { recursive: true });
  await fs.writeFile(shim, 'fixture'); await fs.writeFile(entry, 'fixture wrapper');
  await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: '@openai/codex', version: declared }));
  await fs.writeFile(path.join(platform, 'package.json'), JSON.stringify({ version: declared }));
  await fs.writeFile(binary, 'native fixture');
  f.options.found = shim;
  const original = f.options.run;
  f.options.run = async (file, args, ...rest) => {
    if (args.includes(entry)) {
      try { await fs.access(binary); } catch { throw Error('Missing optional dependency'); }
    }
    return original(file, args, ...rest);
  };
  return { shim, entry, binary };
}
await check('native binary deletion invalidates cached success without manifest changes', async () => {
  const f = await fixture(); f.latest = '0.155.0'; const npm = await npmShape(f);
  const first = await f.make().prepare(); assert.equal(first.path, npm.shim);
  await f.make().prepare(); assert.equal(f.probes, 1);
  await fs.unlink(npm.binary);
  const repaired = await f.make().prepare();
  assert(repaired.updated); assert.notEqual(repaired.path, npm.shim);
  assert.equal(repaired.version, '0.155.0'); assert.equal(f.installs, 1); assert.equal(f.fetches, 0);
});
await check('a broken first npm install repairs from its declared version without discovery', async () => {
  const f = await fixture(); const npm = await npmShape(f, '0.155.1');
  await fs.unlink(npm.binary);
  const repaired = await f.make().prepare();
  assert(repaired.updated); assert.equal(repaired.version, '0.155.1');
  assert.equal(f.fetches, 0); assert.equal(f.installs, 1);
  assert.equal(await fs.readFile(npm.shim, 'utf8'), 'fixture');
});
await check('a broken install without any version evidence discovers once for repair', async () => {
  const f = await fixture(), original = f.options.run;
  f.options.run = async (file, args, ...rest) => { if (file === f.system) throw Error('broken launcher'); return original(file, args, ...rest); };
  const repaired = await f.make().prepare(); assert(repaired.updated);
  assert.equal(f.fetches, 1); assert.equal(f.installs, 1);
  assert.equal((await f.make().prepare()).path, repaired.path);
  assert.equal(f.fetches, 1); assert.equal(f.installs, 1);
});
await check('offline first-install repair backs off without repeating network requests', async () => {
  const f = await fixture(); let fetches = 0;
  f.options.run = async () => { throw Error('broken launcher'); };
  f.options.fetchLatest = async () => { fetches++; throw Error('offline'); };
  await assert.rejects(f.make().prepare(), /repair version could not be discovered/);
  await assert.rejects(f.make().prepare(), /waiting for update discovery/);
  assert.equal(fetches, 1); assert.equal(f.installs, 0);
  assert.equal(await fs.readFile(f.system, 'utf8'), 'original');
});

await check('progress follows real preparation phases and reaches ready only after verification', async () => {
  const f = await fixture(); await f.make().refresh();
  const seen = [], updater = f.make(), report = updater.report.bind(updater);
  updater.report = async value => { await report(value); seen.push({ ...updater.progress }); };
  await updater.prepare();
  assert.deepEqual(seen.map(value => value.phase), ['checking', 'checking', 'checking', 'installing', 'verifying', 'ready']);
  assert(seen.slice(0, -1).every(value => value.progress === null));
  assert.equal(seen.at(-1).progress, 100); assert.equal(seen.at(-1).installed, true);
  assert.equal(seen.at(-1).version, '0.155.1');
});

await check('a timed-out install records its cause and keeps a verified CLI classified as installed', async () => {
  const f = await fixture(); await f.make().refresh(); const original = f.options.run;
  f.options.run = async (file, args, ...rest) => {
    if (args.includes('install')) throw Object.assign(Error('command killed'), { killed: true });
    return original(file, args, ...rest);
  };
  const result = await f.make().prepare(); assert.equal(result.path, f.system); assert.match(result.warning, /timed out/);
  assert.match((await f.state()).failure.reason, /timed out/);
  assert.equal(await fs.readFile(f.system, 'utf8'), 'original');
});

async function downloadFixture({ length = true, corrupt = false, failStream = false } = {}) {
  const f = await fixture(), bytes = Buffer.from('verified native archive fixture'), target = '0.155.1';
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  const seen = [], cached = []; let requests = 0;
  const request = async url => {
    requests++;
    if (requests === 1) return new Response(JSON.stringify({ name: '@openai/codex', version: `${target}-${process.platform}-${process.arch}`,
      dist: { tarball: `https://registry.npmjs.org/@openai/codex/-/codex-${target}-${process.platform}-${process.arch}.tgz`, integrity } }));
    assert(String(url).startsWith('https://registry.npmjs.org/'));
    let offset = 0;
    return new Response(new ReadableStream({ pull(controller) {
      if (failStream && offset > 0) { controller.error(Error('connection dropped')); return; }
      if (offset >= bytes.length) { controller.close(); return; }
      const chunk = Buffer.from(bytes.subarray(offset, offset + 5)); offset += chunk.length;
      if (corrupt) chunk[0] ^= 1;
      controller.enqueue(chunk);
    } }), { headers: length ? { 'content-length': String(bytes.length) } : {} });
  };
  const run = async (_file, args) => {
    assert.equal(args[1], 'cache'); assert.equal(args[2], 'add');
    assert(args.includes('--ignore-scripts')); assert.equal(args[args.indexOf('--cache') + 1], path.join(f.cache, 'npm-cache'));
    cached.push(await fs.readFile(args[3])); return { stdout: '' };
  };
  const perform = () => prefetchNative({ target, root: f.cache, npm: f.options.npm, run, report: async value => seen.push(value), request });
  return { f, bytes, seen, cached, perform };
}
await check('download percentages measure received bytes and verified archives alone enter the private npm cache', async () => {
  const f = await downloadFixture(); await f.perform();
  const download = f.seen.filter(value => value.phase === 'downloading');
  assert.equal(download[0].progress, 0); assert.equal(download.at(-1).progress, 100);
  assert(download.slice(1, -1).every(value => value.progress === Math.min(99, Math.floor(value.downloadedBytes * 100 / f.bytes.length))));
  assert.deepEqual(f.cached, [f.bytes]);
  assert.deepEqual(await fs.readdir(path.join(f.f.cache, 'downloads')), []);
});
await check('downloads without content length stay indeterminate until integrity verification completes', async () => {
  const f = await downloadFixture({ length: false }); await f.perform();
  const download = f.seen.filter(value => value.phase === 'downloading');
  assert(download.slice(0, -1).every(value => value.progress === null)); assert.equal(download.at(-1).progress, 100);
});
await check('corrupt or interrupted downloads never report complete or enter npm cache', async () => {
  for (const options of [{ corrupt: true }, { failStream: true }]) {
    const f = await downloadFixture(options);
    await assert.rejects(f.perform(), /integrity verification failed|connection dropped/);
    assert.equal(f.cached.length, 0); assert(!f.seen.some(value => value.progress === 100));
    assert.deepEqual(await fs.readdir(path.join(f.f.cache, 'downloads')), []);
  }
});
await check('atomic publication retries a transient Windows rename and cleans its temporary file', async () => {
  const dir = path.join(root, 'atomic-retry'), file = path.join(dir, 'progress.json');
  await fs.mkdir(dir, { recursive: true });
  let calls = 0, temporary;
  await atomic(file, { state: 'ready' }, async (from, to) => {
    calls++; temporary = from;
    if (calls === 1) throw Object.assign(Error('locked by a status reader'), { code: 'EPERM' });
    await fs.rename(from, to);
  });
  assert.equal(calls, 2); assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).state, 'ready');
  assert(temporary.includes(`.${process.pid}.`)); assert.deepEqual(await fs.readdir(dir), ['progress.json']);
});
await check('a permanently unwritable progress file never fails or backs off a verified update', async () => {
  const f = await fixture();
  f.options.write = async (file, value) => {
    if (path.basename(file) === 'progress.json') throw Object.assign(Error('progress is locked'), { code: 'EPERM' });
    return atomic(file, value);
  };
  await f.make().refresh(); const result = await f.make().prepare();
  assert(result.updated); assert.equal(result.version, '0.155.1'); assert.equal(result.warning, undefined);
  assert.equal((await f.state()).managed.version, '0.155.1'); assert.equal((await f.state()).failure, undefined);
  await assert.rejects(fs.access(path.join(f.cache, 'progress.json')));
});
await check('state persistence remains strict when progress persistence is best effort', async () => {
  const f = await fixture();
  f.options.write = async () => { throw Object.assign(Error('state is locked'), { code: 'EPERM' }); };
  await assert.rejects(f.make().refresh(), error => error.code === 'EPERM');
});
console.log(`Codex update checks passed; artifacts: ${root}`);
