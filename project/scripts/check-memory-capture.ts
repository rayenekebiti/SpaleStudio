#!/usr/bin/env tsx

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  AREA_BLURB, AREA_OUTPUT, AREA_RAW, AREA_WIKI, MEMORY_AREAS,
  DISTILLING_LINE, areaOf, areaSectionId, distillLine, orderSections,
} from '../src/renderer/lib/memory/areas';
import type { MemoryDistillStatus } from '../src/shared/types';

const ROOT = resolve(__dirname, '..');
const SRC = join(ROOT, 'src');

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`);
  if (!ok) failed += 1;
}

const SHELL_KINDS = [
  'session-start', 'prompt', 'stop', 'stop-failure', 'session-end',
  'subagent-start', 'subagent-stop', 'notification',
  'tile-open', 'tile-close', 'tile-cwd', 'note',
  'swarm-start', 'swarm-task', 'swarm-done', 'tool',
];


interface Call { kind: string; payload: { cwd?: string } }
const captured: Call[] = [];
let ensureCalls: Array<[string, string]> = [];
let ensureAnswer: { ok: boolean; error?: string } = { ok: true };

const g = globalThis as unknown as { window?: unknown };
g.window = {
  spalestudio: {
    memoryCapture: (kind: string, payload: { cwd?: string }) => {
      captured.push({ kind, payload });
      return Promise.resolve({ ok: true });
    },
    memoryMcpEnsure: (cwd: string, cli: string) => {
      ensureCalls.push([cwd, cli]);
      return Promise.resolve(ensureAnswer);
    },
  },
};

async function main(): Promise<void> {
  const capture = await import('../src/renderer/lib/memory/capture');
  const {
    MEMORY_CAPTURE_KINDS, MEMORY_HOOK_KINDS, MEMORY_MCP_CLIS,
    captureMemory, ensureMemoryMcp, memoryMcpAlreadyEnsured, resetMemoryMcpGuard, resolveMemoryMcpCli,
    tileHasMoved, tileAgent, rememberTile, resetMemoryTileGuards,
  } = capture;

  for (const kind of MEMORY_CAPTURE_KINDS) {
    check(`the shell records "${kind}"`, SHELL_KINDS.includes(kind));
  }
  for (const kind of MEMORY_HOOK_KINDS) {
    check(`"${kind}" is a hook kind the renderer never sends`,
      SHELL_KINDS.includes(kind) && !(MEMORY_CAPTURE_KINDS as readonly string[]).includes(kind));
  }
  check('the hook list is the whole hook list', MEMORY_HOOK_KINDS.length === 8, MEMORY_HOOK_KINDS);

  const journal = resolve(ROOT, 'src-tauri', 'src', 'memjournal.rs');
  if (existsSync(journal)) {
    const rust = readFileSync(journal, 'utf8');
    const block = /const KINDS:[^=]*=\s*\[([\s\S]*?)\];/.exec(rust);
    const theirs = block ? [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
    check('the copy of the shell\'s kind list is current',
      theirs.length > 0 && theirs.join(',') === SHELL_KINDS.join(','), theirs);
  } else {
    console.log('note the shell repo is not beside this one; the kind list was not cross-checked');
  }

  captured.length = 0;
  captureMemory('tile-open', { cwd: '  D:\\proj  ', agent: 'claude', text: 'Ada' });
  check('a capture reaches the bridge', captured.length === 1, captured);
  check('the folder is trimmed on the way through', captured[0]?.payload.cwd === 'D:\\proj', captured[0]);

  captured.length = 0;
  captureMemory('tile-open', { cwd: '   ' });
  captureMemory('tile-close', { cwd: '' });
  check('a capture with no folder is not sent at all', captured.length === 0, captured);

  captured.length = 0;
  for (const kind of MEMORY_HOOK_KINDS) {
    (captureMemory as (k: string, p: { cwd: string }) => void)(kind, { cwd: 'D:\\proj' });
  }
  check('every hook kind is refused by the wrapper', captured.length === 0, captured);

  const files: string[] = [];
  (function walk(dir: string): void {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(e.name)) files.push(full);
    }
  })(SRC);

  let sites = 0;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/captureMemory\(\s*'([a-z-]+)'\s*,\s*\{([\s\S]{0,400}?)\}\s*\)/g)) {
      if (file.endsWith(join('memory', 'capture.ts'))) continue;
      sites += 1;
      const [, kind, payload] = m;
      const where = `${file.slice(ROOT.length + 1)} (${kind})`;
      check(`call site sends a kind the renderer owns: ${where}`,
        (MEMORY_CAPTURE_KINDS as readonly string[]).includes(kind));
      check(`call site names cwd: ${where}`, /(^|[\s{])cwd\s*[:,]/.test(payload), payload.trim().slice(0, 80));
    }
  }
  check('the capture calls were found at all', sites >= 4, sites);

  resetMemoryTileGuards();
  captured.length = 0;
  captureMemory('tile-open', { cwd: 'D:\\proj', agent: 'claude', session: 't9' });
  captureMemory('tile-close', { cwd: 'D:\\proj', agent: 'claude', session: 't9' });
  captureMemory('tile-close', { cwd: 'D:\\proj', agent: 'claude', session: 't9' });
  check('two closes for one session id are one line',
    captured.filter((c) => c.kind === 'tile-close').length === 1, captured.map((c) => c.kind));

  captured.length = 0;
  captureMemory('tile-open', { cwd: 'D:\\proj', agent: 'claude', session: 't9' });
  captureMemory('tile-close', { cwd: 'D:\\proj', agent: 'claude', session: 't9' });
  check('a session id used again can be closed again', captured.length === 2, captured.map((c) => c.kind));

  captured.length = 0;
  captureMemory('tile-close', { cwd: 'D:\\proj', agent: 'terminal' });
  captureMemory('tile-close', { cwd: 'D:\\proj', agent: 'terminal' });
  check('closes without a session id are all written', captured.length === 2, captured.length);

  resetMemoryTileGuards();
  captured.length = 0;
  captureMemory('tile-open', { cwd: 'D:\\proj', agent: 'claude', session: 't1' });
  check('a tile that has not moved is not asked to be recorded',
    !tileHasMoved('t1', 'D:\\proj') && !tileHasMoved('t1', 'd:\\proj\\'), 'trailing slash / case');
  check('…and one that really moved is', tileHasMoved('t1', 'D:\\other'));
  check('a tile nothing is known about is still worth a line', tileHasMoved('t404', 'D:\\proj'));
  check('a report with no folder is never a move', !tileHasMoved('t1', '   '));

  check('a restored tile is placed by where the app already believes it is',
    !tileHasMoved('t77', 'D:\\proj', 'D:\\proj\\'));
  check('…and a restored tile that really moved still says so',
    tileHasMoved('t77', 'D:\\other', 'D:\\proj'));
  rememberTile('t77', 'D:\\proj', 'codex');
  check('a report that was not a move is still remembered', !tileHasMoved('t77', 'D:\\proj'));
  check('…with the name it was signed under', tileAgent('t77') === 'codex');

  check('a tile keeps the name it opened under', tileAgent('t1') === 'claude', tileAgent('t1'));
  captureMemory('tile-cwd', { cwd: 'D:\\other', agent: '', session: 't1' });
  check('…across a move', tileAgent('t1') === 'claude', tileAgent('t1'));
  check('and the move is now where it says it is', !tileHasMoved('t1', 'D:\\other'));
  check('an unknown tile has no name to borrow', tileAgent('t404') === '');

  resetMemoryMcpGuard();
  ensureCalls = [];
  ensureAnswer = { ok: true };
  const folder = 'D:\\proj';
  await Promise.all([1, 2, 3, 4, 5].map(() => ensureMemoryMcp(folder, 'claude')));
  check('five tiles starting together write the config once', ensureCalls.length === 1, ensureCalls);
  await ensureMemoryMcp(folder, 'claude');
  check('a later tile in the same folder does not write it again', ensureCalls.length === 1, ensureCalls);
  check('the guard says so', memoryMcpAlreadyEnsured(folder, 'claude'));
  check('…and only for that pair', !memoryMcpAlreadyEnsured(folder, 'codex'));

  await ensureMemoryMcp(folder, 'codex');
  check('a second CLI in the same folder is its own answer', ensureCalls.length === 2, ensureCalls);
  await ensureMemoryMcp('D:\\other', 'claude');
  check('the same CLI in another folder is its own answer', ensureCalls.length === 3, ensureCalls);
  await ensureMemoryMcp('D:\\proj\\', 'CLAUDE');
  check('a trailing slash and a capital are the same pair', ensureCalls.length === 3, ensureCalls);

  await ensureMemoryMcp(folder, 'gemini');
  check('a CLI the shell writes no config for is never asked', ensureCalls.length === 3, ensureCalls);
  check('the words it writes for are the words it names — and a typed command is one of them',
    MEMORY_MCP_CLIS.join(',') === 'claude,codex,opencode,kimi,custom', MEMORY_MCP_CLIS);

  await ensureMemoryMcp('', 'claude');
  check('no folder means no call', ensureCalls.length === 3, ensureCalls);

  check('a bucket id is a typed command', resolveMemoryMcpCli('custom:2') === 'custom');
  check('and so is the command itself', resolveMemoryMcpCli('claude --model opus') === 'custom'
    && resolveMemoryMcpCli('npm run agent') === 'custom');
  check('a CLI id is still itself', resolveMemoryMcpCli('CLAUDE ') === 'claude'
    && resolveMemoryMcpCli('kimi') === 'kimi' && resolveMemoryMcpCli('custom') === 'custom');
  check('a CLI this app knows and has no file for is a no, not a guess',
    resolveMemoryMcpCli('gemini') === null && resolveMemoryMcpCli('droid') === null
    && resolveMemoryMcpCli('cursor-agent') === null, [resolveMemoryMcpCli('gemini'), resolveMemoryMcpCli('cursor-agent')]);
  check('and nothing at all is nothing', resolveMemoryMcpCli('') === null
    && resolveMemoryMcpCli(undefined) === null);

  resetMemoryMcpGuard();
  ensureCalls = [];
  await ensureMemoryMcp(folder, 'custom:1');
  check('a custom tile writes the folder\'s config',
    ensureCalls.length === 1 && ensureCalls[0][1] === 'custom', ensureCalls);
  await ensureMemoryMcp(folder, 'custom:2');
  await ensureMemoryMcp(folder, 'claude --model opus');
  await ensureMemoryMcp(folder, 'custom');
  check('and every other one in that folder is the same answer', ensureCalls.length === 1, ensureCalls);
  check('the guard is keyed on what gets written, not on what was typed',
    memoryMcpAlreadyEnsured(folder, 'custom:7') && memoryMcpAlreadyEnsured(folder, 'custom'));
  await ensureMemoryMcp(folder, 'gemini');
  check('and a CLI with no config to write is still never asked', ensureCalls.length === 1, ensureCalls);

  resetMemoryMcpGuard();
  ensureCalls = [];
  ensureAnswer = { ok: false, error: 'Open that folder in SpaleStudio first.' };
  await ensureMemoryMcp('D:\\fresh', 'claude');
  check('a refusal is not remembered as done', !memoryMcpAlreadyEnsured('D:\\fresh', 'claude'));
  ensureAnswer = { ok: true };
  await ensureMemoryMcp('D:\\fresh', 'claude');
  check('so the next launch tries again', ensureCalls.length === 2, ensureCalls);
  check('and then it is done', memoryMcpAlreadyEnsured('D:\\fresh', 'claude'));

  const markup = await import('../src/renderer/lib/memory/note-markup');
  const { renderNoteBody, stripBrackets } = markup;

  type Node = { type?: unknown; props?: Record<string, unknown> } | string | number | null | undefined;
  const walk = (node: unknown, visit: (n: { type?: unknown; props?: Record<string, unknown> }) => void): string => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map((n) => walk(n, visit)).join('');
    const el = node as { type?: unknown; props?: Record<string, unknown> };
    visit(el);
    return walk(el.props?.children, visit);
  };

  const nasty = '<script>alert(1)</script> <img src=x onerror=alert(2)> **bold** [[Real]] `[[InCode]]`';
  const drawn = renderNoteBody(nasty, { resolve: (t) => (t === 'Real' ? 'hub/real.md' : null) });
  let injected = 0;
  let tags: string[] = [];
  const text = walk(drawn, (el) => {
    if (el.props && 'dangerouslySetInnerHTML' in el.props) injected += 1;
    if (typeof el.type === 'string') tags.push(el.type);
  });
  check('a note body never reaches an HTML sink', injected === 0);
  check('and a script tag in one arrives as text, not as an element',
    text.includes('<script>alert(1)</script>') && !tags.includes('script'), tags.join(','));
  check('an onerror attribute is prose too', text.includes('onerror=alert(2)') && !tags.includes('img'));
  check('the markup it does know still works', tags.includes('strong') && tags.includes('code'));

  check('a wikilink inside a code span stays literal', text.includes('[[InCode]]'));
  check('and one outside it is a link with no brackets on it',
    text.includes('Real') && !text.includes('[[Real]]'));
  const anchors: string[] = [];
  walk(drawn, (el) => { if (el.type === 'a') anchors.push(String((el.props as { className?: string })?.className ?? '')); });
  check('the link is drawn as this app draws one', anchors.length === 1 && anchors[0].includes('sm-wl'));

  const evil = walk(renderNoteBody('[go](javascript:alert(1))', { resolve: () => null }), () => {});
  const evilTags: string[] = [];
  walk(renderNoteBody('[go](javascript:alert(1))', { resolve: () => null }), (el) => { if (typeof el.type === 'string') evilTags.push(el.type); });
  check('a javascript: link is not a link', !evilTags.includes('a') && evil.includes('javascript:'));

  check('brackets come off a title once, in one place',
    stripBrackets('[[A note]]') === 'A note' && stripBrackets('A note') === 'A note'
    && stripBrackets('[[Target|shown as]]') === 'shown as');

  const { resolveLinkTitle } = markup;
  const THREE = [
    { id: 'G/MEMORY.md', hub: 'C:\\SpaleMemory', title: 'Memory index' },
    { id: 'D/MEMORY.md', hub: 'C:\\demo', title: 'Memory index' },
    { id: 'D/only.md', hub: 'C:\\demo', title: 'Only here' },
  ];
  check('two hubs holding one title resolve at home',
    resolveLinkTitle(THREE, 'C:\\demo', 'Memory index') === 'D/MEMORY.md'
    && resolveLinkTitle(THREE, 'C:\\SpaleMemory', 'Memory index') === 'G/MEMORY.md');
  check('and a name only one hub has is still found from the other',
    resolveLinkTitle(THREE, 'C:\\SpaleMemory', 'Only here') === 'D/only.md');
  check('a title nobody has written is dangling, not somebody else\'s note',
    resolveLinkTitle(THREE, 'C:\\demo', 'Nothing') === null
    && resolveLinkTitle(THREE, 'C:\\demo', '   ') === null);
  check('the name is matched the way the shell matches it — case and space aside',
    resolveLinkTitle(THREE, 'C:\\demo', '  memory INDEX ') === 'D/MEMORY.md');

  const SINK = 'dangerouslySetInnerHTML';
  const DOOR = 'lib/sanitize-html';
  const walkDir = (dir: string, out: string[] = []): string[] => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walkDir(p, out);
      else if (/\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
  };
  const offenders = walkDir(join(SRC, 'renderer')).filter((p) => {
    const src = readFileSync(p, 'utf8');
    if (!new RegExp(`${SINK}\\s*=\\s*[{(]`).test(src)) return false;
    if (p.replace(/\\/g, '/').endsWith('lib/sanitize-html.ts')) return false;
    return !src.includes(DOOR);
  });
  check('every HTML sink in the renderer goes through the one door',
    offenders.length === 0, offenders.map((p) => p.slice(SRC.length + 1)));
  const codeOnly = (src: string): string => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  const ownParsers = walkDir(join(SRC, 'renderer'))
    .filter((p) => !p.replace(/\\/g, '/').endsWith('lib/sanitize-html.ts'))
    .filter((p) => /marked\.parse\(/.test(codeOnly(readFileSync(p, 'utf8'))));
  check('and no file draws markup with its own marked.parse',
    ownParsers.length === 0, ownParsers.map((p) => p.slice(SRC.length + 1)));

  const panel = readFileSync(join(SRC, 'renderer', 'components', 'panels', 'MemoryPanel.tsx'), 'utf8');
  check('the tab list grows the name and not the close button',
    !/\.sm-tabs-menu-row > span \{/.test(panel)
    && /\.sm-tabs-menu-name \{[^}]*flex: 1/.test(panel)
    && /\.sm-tabs-menu-row \.sm-hub-tool \{[^}]*flex: 0 0 auto/.test(panel)
    && /className="sm-tabs-menu-name"/.test(panel));
  check('the menu can reach its ceiling',
    /\.sm-tabs-menu \{[^}]*width: max-content/.test(panel));

  for (const cls of ['sm-tabs-menu-name', 'sm-hub-name', 'sm-leaf-name']) {
    const rule = new RegExp(`\\.${cls} \\{([^}]*)\\}`).exec(panel)?.[1] ?? '';
    check(`"${cls}" is never ellipsised`,
      rule.length > 0
      && !/text-overflow: ellipsis/.test(rule)
      && !/overflow: hidden/.test(rule)
      && !/white-space: nowrap/.test(rule)
      && /white-space: normal/.test(rule)
      && /overflow-wrap: break-word/.test(rule)
      && /flex: 1/.test(rule)
      && /min-width: 0/.test(rule), rule.trim());
  }
  const stumps = [...panel.matchAll(/\.(sm-[\w-]*name) \{([^}]*)\}/g)]
    .filter(([, , body]) => /text-overflow: ellipsis|white-space: nowrap/.test(body))
    .map(([, cls]) => cls);
  check('no name in this panel ends in a stump', stumps.length === 0, stumps);

  check('the three areas, in reading order',
    MEMORY_AREAS.join('|') === `${AREA_RAW}|${AREA_WIKI}|${AREA_OUTPUT}`, MEMORY_AREAS);
  check('each shelf says what it is for, in one line',
    MEMORY_AREAS.every((a) => AREA_BLURB[a].length > 8 && AREA_BLURB[a].length < 70 && !AREA_BLURB[a].endsWith('.')),
    MEMORY_AREAS.map((a) => AREA_BLURB[a]));
  {
    const mixed = [
      { name: 'Output' }, { name: 'Decisions' }, { name: 'wiki' }, { name: 'Scratch' }, { name: 'RAW' },
    ];
    check('shelves first, then a person\'s own sections in the order they were in',
      orderSections(mixed).map((s) => s.name).join('|') === 'RAW|wiki|Output|Decisions|Scratch',
      orderSections(mixed).map((s) => s.name));
    check('an adopted shelf is matched however it was capitalised',
      areaOf('  wIkI ') === AREA_WIKI && areaOf('Decisions') === null && areaOf(undefined) === null);
    check('the shelf a new memory goes on is found by name, not by position',
      areaSectionId([{ id: 'sec-mine', name: 'Decisions' }, { id: 'sec-area-raw', name: 'Raw' }], AREA_RAW) === 'sec-area-raw'
      && areaSectionId([{ id: 'sec-mine', name: 'Decisions' }], AREA_RAW) === null
      && areaSectionId(undefined, AREA_RAW) === null);
  }

  {
    const base = {
      ok: true, running: false, runningHub: null, cli: 'C:\\claude.cmd', debounceMs: 1, hubs: [],
    };
    const at = new Date(2026, 7, 31, 14, 2).getTime();
    const row = (over: Record<string, unknown>) => ({
      ...base,
      hubs: [{ hub: 'D:\\proj', lastRun: null, pending: 0, wiki: 0, due: true, ...over }],
    } as MemoryDistillStatus);

    check('what a finished run came to, with the clock on it',
      distillLine(row({ lastRun: at, lastRead: 3, lastMade: 2 }), 'D:\\proj')
      === 'Distilled 3 raw notes into 2 wiki entries · 14:02');
    check('one of each is singular',
      distillLine(row({ lastRun: at, lastRead: 1, lastMade: 1 }), 'D:\\proj')
      === 'Distilled 1 raw note into 1 wiki entry · 14:02');
    check('a run that read nothing says so instead of counting to zero',
      distillLine(row({ lastRun: at, lastRead: 0, lastMade: 0 }), 'D:\\proj') === 'Nothing new to distill · 14:02');
    check('a run that read and wrote nothing new is honest about both halves',
      distillLine(row({ lastRun: at, lastRead: 4, lastMade: 0 }), 'D:\\proj')
      === 'Read 4 raw notes, nothing new for the wiki · 14:02');
    check('a hub with no run yet reports what is WAITING, never a result',
      distillLine(row({ pending: 2 }), 'D:\\proj') === '2 raw notes waiting to be distilled');
    check('an attempt with no outcome is not a result either',
      distillLine(row({ lastRun: at, pending: 0 }), 'D:\\proj') === 'Nothing waiting to be distilled');
    check('a run in progress is named, and only for the hub it is in',
      distillLine({ ...row({}), running: true, runningHub: 'd:\\PROJ' }, 'D:\\proj') === DISTILLING_LINE
      && distillLine({ ...row({}), running: true, runningHub: 'D:\\other' }, 'D:\\proj') !== DISTILLING_LINE);
    check('no CLI is the one thing on this line a person can act on',
      distillLine({ ...row({ lastRun: at, lastRead: 3, lastMade: 2 }), cli: null }, 'D:\\proj')
      === 'Nothing is distilled here: the Claude Code CLI is not on this computer');
    check('a hub the status does not know, and a shell that has no distiller, print nothing',
      distillLine(row({}), 'D:\\somewhere-else') === '' && distillLine(null, 'D:\\proj') === '');
    check('and the line is never a bar, a pill or a percentage',
      !/%/.test(distillLine(row({ lastRun: at, lastRead: 3, lastMade: 2 }), 'D:\\proj')));

    {
      const every = [
        distillLine(row({ lastRun: at, lastRead: 3, lastMade: 2 }), 'D:\\proj'),
        distillLine(row({ lastRun: at, lastRead: 1, lastMade: 1 }), 'D:\\proj'),
        distillLine(row({ lastRun: at, lastRead: 0, lastMade: 0 }), 'D:\\proj'),
        distillLine(row({ lastRun: at, lastRead: 4, lastMade: 0 }), 'D:\\proj'),
        distillLine(row({ pending: 2 }), 'D:\\proj'),
        distillLine(row({ lastRun: at, pending: 0 }), 'D:\\proj'),
        distillLine({ ...row({}), running: true, runningHub: 'D:\\proj' }, 'D:\\proj'),
        distillLine({ ...row({}), cli: null }, 'D:\\proj'),
      ];
      check('no branch of the line ends in a full stop',
        every.every((l) => l.length > 0 && !l.endsWith('.')), every.filter((l) => l.endsWith('.')));
      check('and every one of them spells it "distill"',
        every.every((l) => !/distil(?!l)/i.test(l)), every.filter((l) => /distil(?!l)/i.test(l)));
    }
  }

  check('a memory this panel makes is filed under Raw before anything else',
    /const fileIntoRaw = useCallback/.test(panel)
    && /areaSectionId\(known\?\.find\(\(h\) => h\.path === hub\)\?\.sections, AREA_RAW\)/.test(panel)
    && /const filed = await fileIntoRaw\(hub, res\.id, fresh\);/.test(panel));
  check('a shelf the panel has not seen yet is re-read rather than given up on',
    /const now = await window\.spalestudio\.memoryHubsGet\(\);/.test(panel)
    && /if \(!section && !fresh\?\.reread\)/.test(panel));
  check('and the drop toast claims only the notes that really landed on Raw',
    /if \(note\.filed\) filed \+= 1;/.test(panel)
    && /filed === made/.test(panel) && /notes added to \$\{name\}/.test(panel));
  check('a text file dropped on a hub becomes a memory through the same door',
    /const dropFiles = useCallback/.test(panel)
    && /DROP_MAX_FILES/.test(panel) && /DROP_MAX_BYTES/.test(panel) && /DROP_TEXT/.test(panel)
    && /const title = freeTitle\(claimed, /.test(panel)
    && /await makeNote\(hub, title, text, fresh\)/.test(panel));
  check('what the cap cut is counted and said once',
    /const overflow = all\.length - files\.length;/.test(panel)
    && /more than one drop takes/.test(panel));
  check('only a drag from outside the app lights the hub up',
    /dragHasOutsideFiles\(e\.dataTransfer\)/.test(panel) && !/dragHasPaths\(/.test(panel));
  check('a run this panel asked for arms the poll by itself',
    /setAsked\(\{ hub, at: Date\.now\(\) \}\)/.test(panel)
    && /const polling = !!distill\?\.running \|\| !!asked;/.test(panel)
    && /DISTILL_ASKED_MS/.test(panel));
  check('the unfiled pile is a row of its own, and only when there is one',
    /rootItems\.length > 0 && \(/.test(panel) && />Unfiled</.test(panel));
  check('the three shelves cannot be renamed or deleted out from under the shell',
    /\{!area && \(\s*<span className="sm-hub-tools">/.test(panel));
  check('and they are drawn in the order the module says',
    /orderSections\(h\.sections\)\.map\(\(sec\)/.test(panel));

  console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
