// git.* and files.* of the protocol, asked the way a request from another computer arrives (onRemoteRequest in,
// remoteControlReply out) and answered by the real method table in src/renderer/lib/remote-control.ts, against a
// real Git repository, a bare one it pushes to and real folders, links and junctions this check makes.
// The native side is stood in for by Node: the git commands src-tauri/src/fsgit.rs runs, the file operations of
// files.rs and fsdir.rs (the Recycle Bin is a folder here), and remote_paths.rs's resolution through
// fs.realpathSync.native. Those have their own Rust tests (`cargo test remote_paths`); this check holds the rules
// the interface keeps.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

type Params = Record<string, unknown>;
type Reply = { id?: unknown; result?: any; error?: string };

const W = path.win32;
const BINARY_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'svg', 'avif', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'cab', 'tgz', 'exe', 'dll', 'so', 'dylib', 'mp3', 'mp4', 'avi', 'mkv', 'wav', 'flac', 'ttf', 'otf', 'woff', 'woff2', 'class', 'bin']);
const IGNORED = new Set(['node_modules', '.git', 'dist', 'build', 'target']);

async function main() {
  const base = fs.realpathSync.native(fs.mkdtempSync(W.join(os.tmpdir(), 'spale-remote-git-files-')));
  const at = (...names: string[]) => W.join(base, ...names);
  const home = at('home');
  const proj = at('home', 'proj');
  const proj2 = at('home', 'proj2');
  const ws = at('home', 'ws');
  const spaceRoot = at('home', 'space');
  const swarmRoot = at('swarm');
  const stray = at('home', 'stray');
  const outside = at('outside');
  const bin = at('recycle');
  const links: string[] = [];

  // Git that reads none of this computer's own settings.
  fs.writeFileSync(at('gitconfig'), '');
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: at('gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'me', GIT_AUTHOR_EMAIL: 'me@example.invalid', GIT_COMMITTER_NAME: 'me', GIT_COMMITTER_EMAIL: 'me@example.invalid',
  });
  const git = (repo: string | null, args: string[]) => {
    try { return { ok: true, out: execFileSync('git', [...(repo ? ['-C', repo] : []), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), err: '' }; }
    catch (error) { const e = error as { stdout?: unknown; stderr?: unknown }; return { ok: false, out: String(e.stdout ?? ''), err: String(e.stderr ?? '').trim() }; }
  };
  const must = (repo: string | null, args: string[]) => { const r = git(repo, args); if (!r.ok) throw new Error(`git ${args.join(' ')}: ${r.err}`); return r.out; };
  const write = (file: string, text: string | Buffer) => { fs.mkdirSync(W.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const junction = (link: string, target: string) => { fs.symlinkSync(target, link, 'junction'); links.push(link); };

  for (const dir of [proj2, ws, spaceRoot, swarmRoot, stray, outside, bin]) fs.mkdirSync(dir, { recursive: true });
  write(at('outside', 'secret.txt'), 'not yours\n');
  must(null, ['init', '-q', '-b', 'main', home]);
  write(at('home', 'ws', 'notes.txt'), 'ws\n');
  must(null, ['init', '-q', '--bare', '-b', 'main', at('origin.git')]);
  must(null, ['init', '-q', '-b', 'main', proj]);
  write(at('home', 'proj', 'src', 'a.txt'), 'one\ntwo\nthree\n');
  write(at('home', 'proj', 'sub', 'b.txt'), 'bee\n');
  write(at('home', 'proj', 'a.txt'), 'root a\n');
  write(at('home', 'proj', 'b.txt'), 'root b\n');
  write(at('home', 'proj', '[ab].txt'), 'pattern\n');
  write(at('home', 'proj', 'README.md'), 'readme\n');
  write(at('home', 'proj', 'node_modules', 'x', 'index.js'), '');
  write(at('home', 'proj', '.gitignore'), 'node_modules/\naway\ninner\nvendor/\n');
  must(proj, ['add', '-A']);
  must(proj, ['commit', '-q', '-m', 'first']);
  must(proj, ['remote', 'add', 'origin', at('origin.git')]);
  must(proj, ['push', '-q', '-u', 'origin', 'main']);
  const first = must(proj, ['rev-parse', 'HEAD']).trim();
  write(at('home', 'proj', 'nested', 'n.txt'), 'nested project\n');
  write(at('home', 'proj', 'deep', 'inner-project', 'i.txt'), 'deeper project\n');
  must(null, ['init', '-q', '-b', 'main', at('home', 'proj', 'vendor', 'lib')]);
  write(at('home', 'proj', 'vendor', 'lib', 'l.txt'), 'lib\n');
  junction(at('home', 'proj', 'away'), outside);
  junction(at('home', 'proj', 'inner'), at('home', 'proj', 'src'));
  junction(at('alias'), proj);
  write(at('home', 'proj2', 'big.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
  write(at('home', 'proj2', 'edge.txt'), Buffer.alloc(2 * 1024 * 1024, 0x62));
  write(at('home', 'proj2', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  write(at('home', 'proj2', 'data.dat'), Buffer.from([0x41, 0x00, 0x42]));
  fs.mkdirSync(at('home', 'proj2', 'many'));
  for (let i = 0; i < 5_005; i++) fs.writeFileSync(at('home', 'proj2', 'many', `f${String(i).padStart(4, '0')}.txt`), '');

  // The native side, as Node.
  const key = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const realOf = (p: string): string => {
    const full = W.resolve(p);
    let head = full;
    const tail: string[] = [];
    for (;;) {
      try { const real = fs.realpathSync.native(head); return tail.length ? W.join(real, ...tail) : real; } catch { }
      const up = W.dirname(head);
      if (up === head) return full;
      tail.unshift(W.basename(head));
      head = up;
    }
  };
  const lstat = (p: string) => { try { return fs.lstatSync(p); } catch { return null; } };
  const stat = (p: string) => { try { return fs.statSync(p); } catch { return null; } };
  const action = (r: { ok: boolean; out: string; err: string }) => (r.ok ? { success: true, output: r.out.trim(), warnings: [] } : { success: false, error: r.err, warnings: [] });
  const uniqueIn = (dir: string, name: string) => {
    const ext = W.extname(name), stem = name.slice(0, name.length - ext.length);
    let candidate = W.join(dir, name);
    for (let n = 1; fs.existsSync(candidate); n++) candidate = W.join(dir, `${stem} (${n})${ext}`);
    return candidate;
  };
  const plainName = (name: string) => !!name && !/[\\/]/.test(name) && name !== '.' && name !== '..';
  const pushedForce: boolean[] = [];
  const recycled: string[] = [];
  const nativeCalls: string[] = [];
  const api: Record<string, (...args: any[]) => unknown> = {
    remotePathsReal: async (paths: string[]) => paths.map((p) => {
      if (!p || p.includes('\0') || !W.isAbsolute(p) || !/^[A-Za-z]:/.test(p)) return { path: p, real: null, exists: false, directory: false, file: false, link: false, wide: false };
      const real = realOf(p);
      const named = lstat(p), target = stat(p);
      const wide = /^[a-z]:$/.test(key(real)) || key(real) === key(home) || key(real) === key(W.dirname(home));
      return { path: p, real, exists: !!named, directory: !!target?.isDirectory(), file: !!target?.isFile(), link: !!named?.isSymbolicLink(), wide };
    }),
    gitDiscoverRepository: async (p: string) => {
      const r = git(p, ['rev-parse', '--show-toplevel']);
      return r.ok ? { path: p, isRepository: true, repoRoot: r.out.trim().replace(/\//g, '\\'), branch: null, head: null, warnings: [] } : { path: p, isRepository: false, repoRoot: null, branch: null, head: null, warnings: [] };
    },
    gitGetStatus: async (repo: string) => {
      const top = git(repo, ['rev-parse', '--show-toplevel']);
      if (!top.ok) return null;
      const root = top.out.trim().replace(/\//g, '\\');
      const text = must(repo, ['status', '--porcelain=v2', '--branch', '-z', '-uall']);
      let branch = '', ahead = 0, behind = 0, conflicts = false;
      const files: Array<Record<string, unknown>> = [];
      for (const rec of text.split('\0').filter(Boolean)) {
        if (rec.startsWith('# branch.head ')) branch = rec.slice(14).trim();
        else if (rec.startsWith('# branch.ab ')) for (const part of rec.slice(12).split(' ')) { if (part.startsWith('+')) ahead = Number(part.slice(1)); else if (part.startsWith('-')) behind = Number(part.slice(1)); }
        else if (rec.startsWith('1 ') || rec.startsWith('2 ')) { const fields = rec.split(' '); const p = fields.slice(8).join(' '); files.push({ path: p, name: p.split('/').pop(), status: fields[1], area: fields[1][0] !== '.' ? 'staged' : 'unstaged' }); }
        else if (rec.startsWith('u ')) { conflicts = true; const p = rec.split(' ').pop() ?? ''; files.push({ path: p, name: p.split('/').pop(), status: 'UU', area: 'conflict' }); }
        else if (rec.startsWith('? ')) { const p = rec.slice(2); files.push({ path: p, name: p.split('/').pop(), status: '??', area: 'untracked' }); }
      }
      return { root, name: W.basename(root), currentBranch: branch, files, remotes: [], ahead, behind, isClean: !files.length, hasConflicts: conflicts, warnings: [] };
    },
    gitAdd: async (repo: string, files: string[]) => { nativeCalls.push(`add ${files.join(',')}`); return action(git(repo, ['add', '--', ...files])); },
    gitAddAll: async (repo: string) => { nativeCalls.push('add -A'); return action(git(repo, ['add', '-A'])); },
    gitUnstage: async (repo: string, files: string[]) => {
      const r = git(repo, ['restore', '--staged', '--', ...files]);
      return !r.ok && r.err.includes("could not resolve 'HEAD'") ? action(git(repo, ['rm', '--cached', '-q', '--', ...files])) : action(r);
    },
    gitDiscard: async (repo: string, files: string[]) => action(git(repo, ['restore', '--worktree', '--staged', '--source=HEAD', '--', ...files])),
    gitCommit: async (repo: string, message: string) => {
      if (!message.trim()) return { success: false, error: 'A commit needs a message.' };
      const r = git(repo, ['commit', '-m', message]);
      return r.ok ? { success: true, output: r.out.trim(), hash: must(repo, ['rev-parse', 'HEAD']).trim(), warnings: [] } : action(r);
    },
    gitPush: async (repo: string, force?: boolean) => { pushedForce.push(!!force); return action(git(repo, force ? ['push', '--force-with-lease'] : ['push'])); },
    gitPull: async (repo: string) => action(git(repo, ['pull', '--ff-only'])),
    gitFetch: async (repo: string) => action(git(repo, ['fetch', '--all', '--prune'])),
    gitGetBranches: async (repo: string) => {
      const current = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).out.trim();
      return git(repo, ['for-each-ref', '--format=%(refname:short)\t%(upstream:short)', 'refs/heads', 'refs/remotes']).out.split('\n').filter((l) => l.trim()).map((l) => {
        const [name, tracking] = l.split('\t');
        return { name, isRemote: name.includes('/') && !!git(repo, ['show-ref', '--verify', '--quiet', `refs/remotes/${name}`]).ok, isCurrent: name === current, tracking: tracking || null };
      });
    },
    gitSwitchBranch: async (repo: string, branch: string) => { nativeCalls.push(`checkout ${branch}`); return action(git(repo, ['checkout', branch])); },
    gitCreateBranch: async (repo: string, name: string, checkout?: boolean) => action(git(repo, checkout ? ['checkout', '-b', name] : ['branch', name])),
    gitGetLog: async (repo: string, limit = 50) => git(repo, ['log', `-${Math.min(Math.max(limit, 1), 500)}`, '--no-color', '--format=%H\x1f%h\x1f%an\x1f%ae\x1f%aI\x1f%s\x1f%D']).out.split('\n').filter(Boolean).map((l) => {
      const f = l.split('\x1f');
      return { hash: f[0], shortHash: f[1], author: f[2], email: f[3], date: f[4], message: f[5], refs: f[6] ?? '' };
    }),
    gitGetDiff: async (repo: string, file: string, staged?: boolean) => {
      const r = git(repo, ['diff', '--no-color', '--no-ext-diff', '-U3', ...(staged ? ['--staged'] : []), '--', file]);
      if (!r.ok) return null;
      const hunks: Array<{ lines: Array<{ type: string; content: string }> }> = [];
      let additions = 0, deletions = 0;
      for (const line of r.out.split('\n')) {
        if (line.startsWith('@@ ')) { hunks.push({ lines: [] }); continue; }
        const hunk = hunks.at(-1);
        if (!hunk) continue;
        if (line.startsWith('+')) { additions++; hunk.lines.push({ type: 'add', content: line.slice(1) }); }
        else if (line.startsWith('-')) { deletions++; hunk.lines.push({ type: 'remove', content: line.slice(1) }); }
        else if (line.startsWith(' ')) hunk.lines.push({ type: 'context', content: line.slice(1) });
      }
      return { path: file, hunks, additions, deletions, blocked: false, redacted: false, warnings: [] };
    },
    gitGetDiffText: async (repo: string, opts: { staged?: boolean; paths?: string[] } = {}) => {
      const root = must(repo, ['rev-parse', '--show-toplevel']).trim().replace(/\//g, '\\');
      const diff = must(root, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '-M', ...(opts.staged ? ['--staged'] : []), '--', ...(opts.paths ?? [])]);
      return { repoRoot: root, staged: !!opts.staged, paths: opts.paths ?? [], diff, truncated: false, redacted: false, blockedPaths: [], warnings: [] };
    },
    gitGetCommit: async (repo: string, oid: string) => {
      if (!/^[0-9a-f]{4,64}$/i.test(oid)) throw new Error('That is not a usable commit id.');
      const [hash, summary] = must(repo, ['log', '-n', '1', '--format=%H\x1f%s', oid, '--']).trim().split('\x1f');
      const files = must(repo, ['diff-tree', '--root', '-r', '--no-commit-id', '--name-only', oid]).split('\n').filter(Boolean).map((p) => ({ path: p, oldPath: null, changeType: 'added', isSensitive: false, risk: 'none' }));
      return { oid: hash, shortOid: hash.slice(0, 7), authorName: 'me', authorEmail: 'me@example.invalid', timestamp: '', summary, body: '', parents: [], files, warnings: [] };
    },
    fsReadDirectory: async (dir: string) => fs.readdirSync(dir).map((name) => {
      const p = W.join(dir, name), named = fs.lstatSync(p), target = stat(p) ?? named;
      return { name, path: p, isDirectory: target.isDirectory(), isFile: target.isFile(), size: target.size, modifiedAt: Math.floor(named.mtimeMs), createdAt: Math.floor(named.birthtimeMs),
        extension: W.extname(name), isHidden: name.startsWith('.'), isSymlink: named.isSymbolicLink(), ...(IGNORED.has(name.toLowerCase()) ? { isIgnored: true } : {}) };
    }).sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
    fsStat: async (p: string) => {
      const s = stat(p);
      return s ? { exists: true, isDirectory: s.isDirectory(), isFile: s.isFile(), size: s.size, modifiedAt: Math.floor(s.mtimeMs), createdAt: Math.floor(s.birthtimeMs), isReadOnly: false }
        : { exists: false, isDirectory: false, isFile: false, size: 0, modifiedAt: 0, createdAt: 0, isReadOnly: false };
    },
    fsReadFile: async (p: string) => {
      const s = fs.statSync(p);
      const ext = W.extname(p).slice(1).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) return { content: fs.readFileSync(p).toString('base64'), encoding: 'base64', size: s.size, modifiedAt: Math.floor(s.mtimeMs), path: p, isBinary: true };
      return { content: fs.readFileSync(p).toString('utf8'), encoding: 'utf-8', size: s.size, modifiedAt: Math.floor(s.mtimeMs), path: p, isBinary: false };
    },
    fsWriteFile: async (p: string, content: string) => {
      nativeCalls.push(`write ${p}`);
      try { fs.writeFileSync(`${p}.saving`, content); fs.renameSync(`${p}.saving`, p); return { success: true, path: p }; }
      catch (error) { return { success: false, path: p, error: String((error as Error).message) }; }
    },
    fsCreateFile: async (dir: string, name: string) => { if (!plainName(name)) return { success: false, error: 'That is a path, not a name.' }; const p = uniqueIn(dir, name); fs.writeFileSync(p, ''); return { success: true, path: p }; },
    fsCreateFolder: async (dir: string, name: string) => { if (!plainName(name)) return { success: false, error: 'That is a path, not a name.' }; const p = uniqueIn(dir, name); fs.mkdirSync(p); return { success: true, path: p }; },
    fsRename: async (old: string, name: string) => {
      if (!plainName(name)) return { success: false, error: 'That is a path, not a name.' };
      const dst = W.join(W.dirname(old), name);
      if (fs.existsSync(dst)) return { success: false, error: 'Something with that name is already here.' };
      fs.renameSync(old, dst);
      return { success: true, path: dst };
    },
    fsMoveInto: async (src: string, destDir: string) => {
      const to = W.join(destDir, W.basename(src));
      if (fs.existsSync(to)) return { success: false, error: `Something called ${W.basename(src)} is already there.` };
      fs.renameSync(src, to);
      return { success: true, path: to };
    },
    fsDelete: async (p: string) => {
      if (!lstat(p)) return { success: false, error: 'It is not there any more.' };
      recycled.push(p);
      fs.renameSync(p, W.join(bin, `${recycled.length}-${W.basename(p)}`));
      return { success: true, path: p };
    },
  };

  let handler: ((message: { conn: number; request: { id: unknown; method: string; params?: Params } }) => void) | null = null;
  const waiting = new Map<unknown, (reply: Reply) => void>();
  api.onRemoteRequest = (callback: typeof handler) => { handler = callback; return () => { }; };
  api.remoteControlReply = async (_conn: number, message: Reply) => { const done = waiting.get(message.id); if (done) { waiting.delete(message.id); done(message); } return true; };
  // The protocol's one way in, in the order src-tauri/src/window_init.js keeps (check-remote-bridge.ts runs that
  // script itself): the page's own methods, then a call by name.
  let pageAnswers: ((method: string, params: Params, conn?: number) => unknown) | null = null;
  let pageMethods = new Set<string>();
  const through: Array<[string, number | undefined]> = [];
  api.answerRequests = (answer: typeof pageAnswers, names?: string[]) => { pageAnswers = answer; pageMethods = new Set(answer && names ? names : []); };
  api.request = (method: string, params?: Params, conn?: number) => {
    through.push([method, conn]);
    if (pageMethods.has(method)) return pageAnswers!(method, params ?? {}, conn);
    if (method.startsWith('bridge.')) return api[method.slice(7)](...((params?.args as unknown[] | undefined) ?? []));
    return Promise.reject(new Error('This SpaleStudio does not do that.'));
  };
  api.boardSummary = async () => ({ projects: 2, open: 5, inFlight: 1 });
  const storage = new Map<string, string>([['spale.recent-space-folders', JSON.stringify([home, proj2, at('home', 'proj', 'nested'), at('home', 'proj', 'deep', 'inner-project')])]]);
  const localStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v); }, removeItem: (k: string) => { storage.delete(k); } };
  (globalThis as { window?: unknown }).window = {
    spalestudio: new Proxy(api, { get: (target, name) => (name in target ? target[name as string] : typeof name === 'string' && name.startsWith('on') ? () => () => { } : async () => null) }),
    setTimeout, clearTimeout, setInterval, clearInterval, localStorage,
    addEventListener() { }, removeEventListener() { }, dispatchEvent() { return true; },
    matchMedia: () => ({ matches: false, addEventListener() { }, removeEventListener() { } }),
  };
  (globalThis as { localStorage?: unknown }).localStorage = localStorage;

  // The dock's layout library has no entry for node: nothing here lays anything out.
  const Module = await import('node:module');
  const loader = Module.default as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
  const realLoad = loader._load;
  const inert: unknown = new Proxy(function () { }, { get: (_target, name) => (name === 'then' ? undefined : name === '__esModule' ? true : inert), apply: () => inert });
  loader._load = function (this: unknown, request: string, ...rest: unknown[]) { return request === 'flexlayout-react' ? inert : realLoad.call(this, request, ...rest); };

  const { installRemoteControl } = await import('../src/renderer/lib/remote-control');
  const { useFileExplorerStore } = await import('../src/renderer/stores/file-explorer-store');
  const { useTerminalStore } = await import('../src/renderer/stores/terminal-store');
  const { useEnhancedWorkspaceStore } = await import('../src/renderer/stores/enhanced-workspace-store');
  const { useSwarmStore } = await import('../src/renderer/stores/swarm-store');
  const { LIST_MOST_ENTRIES } = await import('../src/renderer/lib/remote-files');

  // The folders the app knows, each from where the app keeps it: the explorer's folder (spelled another way),
  // the recent Space folders (the home folder among them), a terminal's folder through workspaces.list, an open
  // Space's explorer folder and a Swarm's folder.
  useFileExplorerStore.setState({ rootPath: `${proj.toUpperCase().replace(/\\/g, '/')}/` });
  useTerminalStore.setState({ sessions: [{ id: 'check-1', name: 'shell', type: 'agent', cliId: 'claude', cwd: ws, isActive: true, createdAt: Date.now() }] as never });
  useEnhancedWorkspaceStore.setState({ currentWorkspace: { id: 'space-1', explorerRootPath: spaceRoot, gitRepoPath: null } as never });
  useSwarmStore.setState({ swarms: { 'swarm-1': { workspaceId: 'swarm-1', name: 'S', rootPath: swarmRoot, agents: [], tasks: [], goals: [], messages: [] } } as never });
  installRemoteControl();
  if (!handler) throw new Error('the method table did not take requests');
  let next = 1;
  const ask = (method: string, params: Params = {}): Promise<Reply> => new Promise((resolve) => {
    const id = next++;
    waiting.set(id, resolve);
    handler!({ conn: 7, request: { id, method, params } });
  });

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)?.slice(0, 600)}`}`);
  }
  const refused = async (name: string, method: string, params: Params, words: RegExp) => {
    const reply = await ask(method, params);
    check(name, typeof reply.error === 'string' && words.test(reply.error) && reply.result === undefined, reply);
  };
  const read = (file: string) => fs.readFileSync(file, 'utf8');
  const status = async (folder = proj) => (await ask('git.status', { folder })).result?.status?.files as Array<{ path: string; area: string }>;
  const area = (files: Array<{ path: string; area: string }>, p: string) => files?.filter((f) => f.path === p).map((f) => f.area).sort().join('+') || 'clean';

  // What the app says it can do.
  {
    const info = await ask('app.info');
    check('app.info lists git and files among its features', ['git', 'files'].every((f) => info.result?.features?.includes(f)), info.result?.features);
    const older = await ask('git.rebase', { folder: proj });
    check('a method this SpaleStudio does not have gets the plain refusal an older one gives', older.error === 'This SpaleStudio does not do that.', older);
  }

  // The window's calls, asked from outside (docs/protocol.md, "The window's calls").
  {
    const info = await ask('app.info');
    check('app.info lists the window\'s calls among its features', info.result?.features?.includes('bridge') === true, info.result?.features);
    check('a request from outside comes through the one request, with its connection', through.some(([method, conn]) => method === 'app.info' && conn === 7), through.slice(-3));
    const calls = await ask('bridge.calls');
    check('bridge.calls names the calls open to a client outside the window', Array.isArray(calls.result?.calls) && calls.result.calls.includes('boardSummary') && !calls.result.calls.includes('gitCommit'), calls);
    const read = await ask('bridge.boardSummary');
    check('a call that only reads is answered', read.result?.open === 5 && through.some(([method]) => method === 'bridge.boardSummary'), read);
    const before = through.length;
    for (const closed of ['gitCommit', 'fsReadFile', 'terminalCreate', 'sshKeyPrivate', 'webLinkNewKey', 'remoteControlReply', 'saveSettings']) {
      const refused = await ask(`bridge.${closed}`, { args: [] });
      check(`bridge.${closed} stays with the window`, refused.error === "Only SpaleStudio's own window makes that call.", refused);
    }
    const path = await ask('bridge.boardTasksGet', { args: [proj] });
    check('a call from outside never takes a path', /never a path/.test(String(path.error)), path);
    check('a refused call never reaches the request', through.length === before, through.slice(before));
  }

  // The folder rule.
  {
    const ok = async (name: string, folder: string) => { const r = await ask('files.list', { folder }); check(name, Array.isArray(r.result?.entries), r); };
    await ok('a project folder the explorer has open', proj);
    await ok('the same folder in other case, with / and a trailing separator', `${proj.toLowerCase().replace(/\\/g, '/')}/`);
    await ok('the same folder with .. and . parts', `${proj}\\src\\..\\.\\`);
    await ok('a folder inside a project', W.join(proj, 'src'));
    await ok('the same folder reached through a junction outside it', at('alias'));
    await ok('a recent Space folder', proj2);
    await ok('the folder a terminal of a workspace stands in (workspaces.list)', ws);
    await ok('an open Space\'s explorer folder', spaceRoot);
    await ok('a Swarm\'s folder', swarmRoot);
    await refused('the home folder is no project, though a recent Space folder names it', 'files.list', { folder: home }, /no project in that folder/);
    await refused('nor a folder inside it that no project holds', 'files.list', { folder: stray }, /no project in that folder/);
    await refused('nor a folder elsewhere', 'files.list', { folder: outside }, /no project in that folder/);
    await refused('nor one that leaves a project by ..', 'files.list', { folder: `${proj}\\..\\stray` }, /no project in that folder/);
    await refused('nor the drive', 'files.list', { folder: `${base.slice(0, 2)}\\` }, /no project in that folder/);
    await refused('a relative folder', 'files.list', { folder: 'proj' }, /full path on a drive/);
    await refused('a drive-relative folder', 'files.list', { folder: base.slice(0, 2) }, /full path on a drive/);
    await refused('a network or device path', 'files.list', { folder: '\\\\lab-pc\\share\\proj' }, /full path on a drive/);
    await refused('no folder at all', 'files.list', {}, /Say which folder/);
    await refused('a folder that is not there', 'files.list', { folder: W.join(proj, 'missing') }, /not on this computer/);
    await refused('a file named as the folder', 'files.list', { folder: W.join(proj, 'README.md') }, /a file, not a folder/);
    await refused('a name Windows reads as something else', 'files.list', { folder: `${proj}.\\src` }, /does not give a folder/);
    await refused('git.* keeps the same rule', 'git.status', { folder: stray }, /no project in that folder/);
  }

  // Every way out of the folder.
  {
    const out = [
      ['..', '../outside/secret.txt'], ['.. in the middle', 'src/../../../outside/secret.txt'], ['backslash ..', '..\\proj2\\big.txt'],
      ['a leading /', '/Windows/win.ini'], ['a leading backslash', '\\Windows\\win.ini'], ['a drive letter', `${base.slice(0, 2)}/x.txt`], ['a drive-relative path', 'C:x.txt'],
      ['a stream after a colon', 'README.md:hidden'], ['a device name', 'nul'], ['a device name with an extension', 'src/con.txt'],
      ['a trailing dot', 'README.md.'], ['a trailing space', 'README.md '], ['a wildcard', '*.md'], ['a control character', 'a\u0001b'],
    ] as const;
    for (const [name, p] of out) await refused(`out by ${name}: ${JSON.stringify(p)}`, 'files.read', { folder: proj, path: p }, /leave the folder|relative to the folder|Windows does not give|not a path a file can have/);
    await refused('out through a junction that leads outside', 'files.read', { folder: proj, path: 'away/secret.txt' }, /leads out of the folder/);
    await refused('listing through it', 'files.list', { folder: proj, path: 'away' }, /leads out of the folder/);
    await refused('writing through it', 'files.write', { folder: proj, path: 'away/new.txt', text: 'x' }, /leads out of the folder/);
    check('and nothing was written there', !fs.existsSync(W.join(outside, 'new.txt')));
    await refused('out of a folder inside a project by ..', 'files.read', { folder: W.join(proj, 'sub'), path: '../src/a.txt' }, /leave the folder/);
    const inner = await ask('files.read', { folder: proj, path: 'inner/a.txt' });
    check('a junction that stays inside the folder is followed', inner.result?.text === 'one\ntwo\nthree\n', inner);
    const slashes = await ask('files.read', { folder: proj, path: 'src\\\\a.txt' });
    check('either separator, doubled, is one', slashes.result?.text === 'one\ntwo\nthree\n' && slashes.result?.path === 'src/a.txt', slashes);
  }

  // files.*
  {
    const top = await ask('files.list', { folder: proj });
    const names = (top.result?.entries ?? []).map((e: { path: string }) => e.path);
    check('files.list: the folder, paths relative to it, hidden and ignored entries marked', top.result?.path === '' && names.includes('src') && names.includes('README.md')
      && top.result.entries.find((e: { name: string }) => e.name === 'node_modules')?.isIgnored === true && top.result.entries.find((e: { name: string }) => e.name === '.git')?.isHidden === true, top.result);
    const src = await ask('files.list', { folder: proj, path: 'src' });
    check('files.list of a folder inside', src.result?.path === 'src' && src.result.entries.length === 1 && src.result.entries[0].path === 'src/a.txt' && src.result.entries[0].isFile === true, src.result);
    const many = await ask('files.list', { folder: proj2, path: 'many' });
    check(`files.list stops at ${LIST_MOST_ENTRIES} entries and says how many there are`, many.result?.entries?.length === LIST_MOST_ENTRIES && many.result.truncated === true && many.result.total === 5_005, { length: many.result?.entries?.length, truncated: many.result?.truncated, total: many.result?.total });
    await refused('files.list of a file', 'files.list', { folder: proj, path: 'README.md' }, /a file, not a folder/);

    const text = await ask('files.read', { folder: proj, path: 'src/a.txt' });
    const size = fs.statSync(W.join(proj, 'src', 'a.txt'));
    check('files.read: the text, its size and when it changed', text.result?.text === 'one\ntwo\nthree\n' && text.result.size === size.size && text.result.modifiedAt === Math.floor(size.mtimeMs) && text.result.path === 'src/a.txt', text.result);
    const edge = await ask('files.read', { folder: proj2, path: 'edge.txt' });
    check('files.read: a text of exactly 2 MiB is read', edge.result?.text?.length === 2 * 1024 * 1024 && !edge.result.tooLarge, { size: edge.result?.size, tooLarge: edge.result?.tooLarge });
    const big = await ask('files.read', { folder: proj2, path: 'big.txt' });
    check('files.read: one byte more says tooLarge and sends no text', big.result?.tooLarge === true && big.result.text === undefined && big.result.size === 2 * 1024 * 1024 + 1, big.result);
    const png = await ask('files.read', { folder: proj2, path: 'logo.png' });
    check('files.read: an image says binary', png.result?.binary === true && png.result.text === undefined, png.result);
    const dat = await ask('files.read', { folder: proj2, path: 'data.dat' });
    check('files.read: bytes that are not text say binary', dat.result?.binary === true && dat.result.text === undefined, dat.result);
    await refused('files.read of a folder', 'files.read', { folder: proj, path: 'src' }, /files.list lists it/);
    await refused('files.read of nothing', 'files.read', { folder: proj, path: 'src/none.txt' }, /not there/);
    await refused('files.read with no path', 'files.read', { folder: proj }, /Say which file/);

    const file = W.join(proj, 'src', 'a.txt');
    const before = await ask('files.read', { folder: proj, path: 'src/a.txt' });
    const wrote = await ask('files.write', { folder: proj, path: 'src/a.txt', text: 'one\nTWO\nthree\n', modifiedAt: before.result?.modifiedAt });
    check('files.write with the modifiedAt it read: written, and says the new one', wrote.result?.ok === true && read(file) === 'one\nTWO\nthree\n' && wrote.result.modifiedAt === Math.floor(fs.statSync(file).mtimeMs), wrote);
    const stale = wrote.result?.modifiedAt;
    fs.writeFileSync(file, 'changed by someone else\n');
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    await refused('files.write: a file that changed between the read and the write is refused', 'files.write', { folder: proj, path: 'src/a.txt', text: 'mine\n', modifiedAt: stale }, /changed since it was read/);
    check('and the other change stays', read(file) === 'changed by someone else\n');
    fs.writeFileSync(file, 'one\nTWO\nthree\n');
    await refused('files.write: a modifiedAt that is not a number', 'files.write', { folder: proj, path: 'src/a.txt', text: 'x', modifiedAt: 'yesterday' }, /modifiedAt is the number/);
    await refused('files.write: a modifiedAt for a file that is gone', 'files.write', { folder: proj, path: 'src/gone.txt', text: 'x', modifiedAt: 1 }, /not there any more/);
    const fresh = await ask('files.write', { folder: proj, path: 'src/new.txt', text: 'new\n' });
    check('files.write without modifiedAt makes a new file', fresh.result?.ok === true && read(W.join(proj, 'src', 'new.txt')) === 'new\n', fresh);
    const writesBefore = nativeCalls.filter((c) => c.startsWith('write')).length;
    await refused('files.write over 2 MiB is refused', 'files.write', { folder: proj, path: 'src/huge.txt', text: 'x'.repeat(2 * 1024 * 1024 + 1) }, /over 2 MiB/);
    await refused('files.write of 2 MiB counts bytes, not characters', 'files.write', { folder: proj, path: 'src/huge.txt', text: 'é'.repeat(1024 * 1024 + 1) }, /over 2 MiB/);
    check('and neither reached the disk', nativeCalls.filter((c) => c.startsWith('write')).length === writesBefore && !fs.existsSync(W.join(proj, 'src', 'huge.txt')));
    await refused('files.write into .git', 'files.write', { folder: proj, path: '.git/config', text: '[core]\n' }, /\.git/);
    await refused('files.write into .git in other case', 'files.write', { folder: proj, path: '.GIT/hooks/pre-commit', text: 'x' }, /\.git/);
    await refused('files.write into a .git written with a trailing dot', 'files.write', { folder: proj, path: '.git./config', text: 'x' }, /Windows does not give/);
    await refused('files.write into a folder that is not there', 'files.write', { folder: proj, path: 'nowhere/x.txt', text: 'x' }, /folder it goes in is not there/);
    await refused('files.write over a folder', 'files.write', { folder: proj, path: 'src', text: 'x' }, /a folder, not a file/);
    await refused('files.write with no text', 'files.write', { folder: proj, path: 'src/x.txt' }, /Give the text/);

    const madeFile = await ask('files.create', { folder: proj, path: 'src/made.txt' });
    const madeDir = await ask('files.create', { folder: proj, path: 'docs', directory: true });
    check('files.create makes a file and a folder', madeFile.result?.ok === true && fs.statSync(W.join(proj, 'src', 'made.txt')).isFile() && madeDir.result?.ok === true && fs.statSync(W.join(proj, 'docs')).isDirectory());
    await refused('files.create where something is', 'files.create', { folder: proj, path: 'src/made.txt' }, /already here/);
    check('and makes no second copy beside it', !fs.existsSync(W.join(proj, 'src', 'made (1).txt')));
    await refused('files.create inside .git', 'files.create', { folder: proj, path: '.git/x', directory: true }, /\.git/);
    await refused('files.create in a folder that is not there', 'files.create', { folder: proj, path: 'no/such/x.txt' }, /not there/);

    const renamed = await ask('files.rename', { folder: proj, path: 'src/made.txt', to: 'src/renamed.txt' });
    check('files.rename in the same folder', renamed.result?.ok === true && fs.existsSync(W.join(proj, 'src', 'renamed.txt')) && !fs.existsSync(W.join(proj, 'src', 'made.txt')), renamed);
    const moved = await ask('files.rename', { folder: proj, path: 'src/renamed.txt', to: 'docs/moved.txt' });
    check('files.rename into another folder under a new name', moved.result?.ok === true && fs.existsSync(W.join(proj, 'docs', 'moved.txt')) && !fs.existsSync(W.join(proj, 'src', 'renamed.txt')), moved);
    const kept = await ask('files.rename', { folder: proj, path: 'docs/moved.txt', to: 'src/moved.txt' });
    check('files.rename into another folder under its own name', kept.result?.ok === true && fs.existsSync(W.join(proj, 'src', 'moved.txt')), kept);
    await refused('files.rename onto something that is there', 'files.rename', { folder: proj, path: 'src/moved.txt', to: 'README.md' }, /already here/);
    await refused('files.rename of the folder itself', 'files.rename', { folder: proj, path: '', to: 'x' }, /Say which file/);
    await refused('files.rename of .git', 'files.rename', { folder: proj, path: '.git', to: 'git-old' }, /\.git/);
    await refused('files.rename into .git', 'files.rename', { folder: proj, path: 'src/moved.txt', to: '.git/moved.txt' }, /\.git/);
    await refused('files.rename of a folder into itself', 'files.rename', { folder: proj, path: 'docs', to: 'docs/inner/docs' }, /into itself|not there/);
    await refused('files.rename out of the folder', 'files.rename', { folder: proj, path: 'src/moved.txt', to: '../moved.txt' }, /leave the folder/);
    await refused('files.rename of a project folder the app has open', 'files.rename', { folder: proj, path: 'nested', to: 'nested-old' }, /project folder SpaleStudio has open/);

    const gone = await ask('files.delete', { folder: proj, path: 'src/moved.txt' });
    check('files.delete goes through the app\'s own delete, the Recycle Bin', gone.result?.ok === true && !fs.existsSync(W.join(proj, 'src', 'moved.txt')) && recycled.at(-1) === W.join(proj, 'src', 'moved.txt'), { gone, recycled });
    const recycledBefore = recycled.length;
    await refused('files.delete of the folder itself', 'files.delete', { folder: proj, path: '' }, /folder itself is not deleted/);
    await refused('files.delete of the folder itself by ./', 'files.delete', { folder: proj, path: './' }, /folder itself is not deleted/);
    await refused('files.delete of .git', 'files.delete', { folder: proj, path: '.git' }, /\.git/);
    await refused('files.delete inside .git', 'files.delete', { folder: proj, path: '.git/HEAD' }, /\.git/);
    await refused('files.delete of a folder that is a repository', 'files.delete', { folder: proj, path: 'vendor/lib' }, /Git repository/);
    await refused('files.delete of a project folder the app has open', 'files.delete', { folder: proj, path: 'nested' }, /project folder SpaleStudio has open/);
    await refused('files.delete of a folder that holds one', 'files.delete', { folder: proj, path: 'deep' }, /project folder SpaleStudio has open/);
    await refused('files.delete through a junction out', 'files.delete', { folder: proj, path: 'away/secret.txt' }, /leads out of the folder/);
    await refused('files.delete of what is not there', 'files.delete', { folder: proj, path: 'src/none.txt' }, /not there any more/);
    check('none of those reached the Recycle Bin', recycled.length === recycledBefore && fs.existsSync(W.join(proj, '.git', 'HEAD')) && fs.existsSync(W.join(outside, 'secret.txt')), recycled);
  }

  // git.*
  {
    const plain = await ask('git.status', { folder: proj });
    check('git.status: the repository and its status as the window gets it', plain.result?.repo === proj && plain.result.status?.root === proj && plain.result.status.currentBranch === 'main', plain.result);
    const none = await ask('git.status', { folder: swarmRoot });
    check('git.status of a folder in no repository: both null', none.result?.repo === null && none.result.status === null, none);
    await refused('another git method there says so', 'git.log', { folder: swarmRoot }, /not in a Git repository/);
    await refused('a repository that is the whole home folder is not run, for a project inside it either', 'git.status', { folder: proj2 }, /whole drive or home folder/);
    await refused('a repository that is the whole home folder is not run', 'git.status', { folder: ws }, /whole drive or home folder/);
    const fromSub = await ask('git.status', { folder: W.join(proj, 'sub') });
    check('git.status from a folder inside the repository names the repository\'s root', fromSub.result?.repo === proj, fromSub.result?.repo);

    fs.writeFileSync(W.join(proj, 'src', 'a.txt'), 'one\n2\nthree\n');
    fs.writeFileSync(W.join(proj, 'sub', 'b.txt'), 'bee bee\n');
    const diff = await ask('git.diff', { folder: proj, path: 'src/a.txt' });
    check('git.diff: hunks of a changed file', diff.result?.diff?.path === 'src/a.txt' && diff.result.diff.additions === 1 && diff.result.diff.deletions === 1, diff.result);
    const subDiff = await ask('git.diff', { folder: W.join(proj, 'sub'), path: 'sub/b.txt' });
    check('git.diff from a folder inside: paths as git.status names them', subDiff.result?.diff?.additions === 1, subDiff);
    await refused('git.diff of a file outside that folder', 'git.diff', { folder: W.join(proj, 'sub'), path: 'src/a.txt' }, /leads out of the folder/);
    await refused('git.diff out by ..', 'git.diff', { folder: proj, path: '../proj2/edge.txt' }, /leave the folder/);
    const whole = await ask('git.diffText', { folder: proj });
    check('git.diffText: every change in the repository', whole.result?.diff?.includes('src/a.txt') && whole.result.diff.includes('sub/b.txt') && whole.result.repoRoot === proj, whole.result);
    const part = await ask('git.diffText', { folder: W.join(proj, 'sub') });
    check('git.diffText from a folder inside: that folder\'s changes only', part.result?.diff?.includes('sub/b.txt') && !part.result.diff.includes('src/a.txt') && part.result.paths?.[0] === 'sub', part.result);
    const named = await ask('git.diffText', { folder: proj, paths: ['src/a.txt'] });
    check('git.diffText of named paths', named.result?.diff?.includes('src/a.txt') && !named.result.diff.includes('sub/b.txt'), named.result);
    await refused('git.diffText of a path out of the folder', 'git.diffText', { folder: W.join(proj, 'sub'), paths: ['src/a.txt'] }, /leads out of the folder/);

    for (const name of ['a.txt', 'b.txt', '[ab].txt']) fs.appendFileSync(W.join(proj, name), 'more\n');
    const staged = await ask('git.stage', { folder: proj, paths: ['[ab].txt'] });
    const after = await status();
    check('git.stage of a path with [ in it stages that file only', staged.result?.success === true && area(after, '[ab].txt') === 'staged' && area(after, 'a.txt') === 'unstaged' && area(after, 'b.txt') === 'unstaged', { staged: staged.result, after });
    const unstaged = await ask('git.unstage', { folder: proj, paths: ['[ab].txt'] });
    check('git.unstage', unstaged.result?.success === true && area(await status(), '[ab].txt') === 'unstaged', unstaged.result);
    const discarded = await ask('git.discard', { folder: proj, paths: ['b.txt'] });
    check('git.discard puts the file back as committed', discarded.result?.success === true && read(W.join(proj, 'b.txt')) === 'root b\n', discarded.result);
    await refused('git.stage of a path out of the folder', 'git.stage', { folder: W.join(proj, 'sub'), paths: ['a.txt'] }, /leads out of the folder/);
    await refused('git.stage with no paths', 'git.stage', { folder: proj, paths: [] }, /list of paths/);
    await refused('git.unstage takes no "all"', 'git.unstage', { folder: proj, paths: 'all' }, /list of paths/);
    const subAll = await ask('git.stage', { folder: W.join(proj, 'sub'), paths: 'all' });
    const afterSub = await status();
    check('git.stage "all" from a folder below the repository\'s root stages that folder only', subAll.result?.success === true && area(afterSub, 'sub/b.txt') === 'staged' && area(afterSub, 'a.txt') === 'unstaged' && !nativeCalls.includes('add -A'), { subAll: subAll.result, afterSub });
    const all = await ask('git.stage', { folder: proj, paths: 'all' });
    check('git.stage "all" is the window\'s Stage all', all.result?.success === true && nativeCalls.includes('add -A') && (await status()).every((f) => f.area === 'staged'), all.result);

    await refused('git.commit with no message', 'git.commit', { folder: proj, message: '   ' }, /needs a message/);
    const commit = await ask('git.commit', { folder: proj, message: 'Second\n' });
    const head = must(proj, ['rev-parse', 'HEAD']).trim();
    check('git.commit', commit.result?.success === true && commit.result.hash === head && must(proj, ['log', '-1', '--format=%s']).trim() === 'Second', commit.result);
    const log = await ask('git.log', { folder: proj, limit: 1 });
    check('git.log with a limit', log.result?.commits?.length === 1 && log.result.commits[0].hash === head && log.result.commits[0].message === 'Second', log.result);
    const fullLog = await ask('git.log', { folder: proj });
    check('git.log', fullLog.result?.commits?.map((c: { hash: string }) => c.hash).join() === [head, first].join(), fullLog.result);
    const detail = await ask('git.commitDetail', { folder: proj, oid: first });
    check('git.commitDetail', detail.result?.oid === first && detail.result.files?.some((f: { path: string }) => f.path === 'src/a.txt'), detail.result);
    await refused('git.commitDetail with no commit', 'git.commitDetail', { folder: proj }, /Say which commit/);

    await refused('git.push never forces', 'git.push', { folder: proj, force: true }, /forced push/);
    const pushed = await ask('git.push', { folder: proj });
    check('git.push, and the push the window made was not forced', pushed.result?.success === true && must(at('origin.git'), ['rev-parse', 'main']).trim() === head && pushedForce.length === 1 && pushedForce[0] === false, { pushed: pushed.result, pushedForce });
    const fetched = await ask('git.fetch', { folder: proj });
    check('git.fetch', fetched.result?.success === true, fetched.result);
    const pulled = await ask('git.pull', { folder: proj });
    check('git.pull', pulled.result?.success === true, pulled.result);

    const made = await ask('git.createBranch', { folder: proj, name: 'feature/x' });
    const branches = await ask('git.branches', { folder: proj });
    check('git.createBranch and git.branches', made.result?.success === true && branches.result?.branches?.some((b: { name: string }) => b.name === 'feature/x') && branches.result.branches.find((b: { isCurrent: boolean }) => b.isCurrent)?.name === 'main', branches.result);
    for (const bad of ['-x', 'a..b', 'x y', 'x:y', 'x/', '.x', 'x.lock', '']) await refused(`git.createBranch refuses ${JSON.stringify(bad)}`, 'git.createBranch', { folder: proj, name: bad }, /not a name Git takes/);
    fs.writeFileSync(W.join(proj, 'README.md'), 'readme, changed\n');
    await refused('git.switch to a file\'s name is refused, not checked out', 'git.switch', { folder: proj, branch: 'README.md' }, /no branch of that name/);
    check('and the file keeps its change', read(W.join(proj, 'README.md')) === 'readme, changed\n' && !nativeCalls.includes('checkout README.md'));
    fs.writeFileSync(W.join(proj, 'README.md'), 'readme\n');
    const switched = await ask('git.switch', { folder: proj, branch: 'feature/x' });
    check('git.switch to a listed branch', switched.result?.success === true && must(proj, ['rev-parse', '--abbrev-ref', 'HEAD']).trim() === 'feature/x', switched.result);
    const checkedOut = await ask('git.createBranch', { folder: proj, name: 'feature/y', checkout: true });
    check('git.createBranch with checkout', checkedOut.result?.success === true && must(proj, ['rev-parse', '--abbrev-ref', 'HEAD']).trim() === 'feature/y', checkedOut.result);
  }

  for (const link of links) fs.rmSync(link, { force: true, recursive: false });
  fs.rmSync(base, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
