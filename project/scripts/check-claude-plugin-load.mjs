import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NATIVE_HELPERS, reproduceNativeHelper } from './protect-helpers.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIN = process.platform === 'win32';

if (process.env.SPALE_SKIP_PLUGIN_LOAD_AUDIT === '1') {
  console.log('SKIPPED: Claude Code plugin load audit (SPALE_SKIP_PLUGIN_LOAD_AUDIT=1).');
  process.exit(0);
}

function rustString(source, name) {
  const m = source.match(new RegExp(`const ${name}: &str = "((?:[^"\\\\]|\\\\.)*)";`));
  if (!m) throw new Error(`${name} not found`);
  return JSON.parse(`"${m[1]}"`);
}

function shippedPlugins() {
  const rs = fs.readFileSync(path.join(repo, 'src-tauri/src/root_inbox_plugin.rs'), 'utf8');
  const register = NATIVE_HELPERS.find((h) => h.genName === 'spale_root_inbox_register.js');
  const files = {
    '.claude-plugin/plugin.json': rustString(rs, 'PLUGIN_JSON'),
    'hooks/hooks.json': rustString(rs, 'HOOKS_JSON'),
    'hooks/register.js': reproduceNativeHelper(register, { repoRoot: repo, mode: 'protect' }),
    'types/index.d.ts': fs.readFileSync(path.join(repo, 'claude-mod/spale-root-inbox/types/index.d.ts'), 'utf8'),
  };
  const listed = [...rs.matchAll(/\("([^"]+)", (?:PLUGIN_JSON|HOOKS_JSON|REGISTER_JS|TYPES_DTS)\)/g)].map((m) => m[1]).sort();
  if (JSON.stringify(listed) !== JSON.stringify(Object.keys(files).sort())) throw new Error(`root_inbox_plugin.rs FILES ${JSON.stringify(listed)} differ from the audited set`);
  return [{ name: 'spale-root-inbox', files }];
}

function claude(args) {
  const bin = process.env.CLAUDE_BIN || 'claude';
  return spawnSync(bin, args, { encoding: 'utf8', shell: WIN && !process.env.CLAUDE_BIN, windowsHide: true, timeout: 180_000 });
}

const version = claude(['--version']);
if (version.status !== 0) {
  console.error('FAIL: Claude Code is not installed here (claude --version failed), so the plugins it loads cannot be audited.\n' +
    'Install Claude Code, set CLAUDE_BIN, or set SPALE_SKIP_PLUGIN_LOAD_AUDIT=1 to skip on purpose.');
  process.exit(1);
}
console.log(`Claude Code ${version.stdout.trim()}`);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-plugin-load-'));
let failed = 0;
try {
  for (const plugin of shippedPlugins()) {
    const dir = path.join(temp, plugin.name);
    for (const [rel, text] of Object.entries(plugin.files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    const run = claude(['plugin', 'validate', dir, '--json']);
    let report;
    try { report = JSON.parse(run.stdout.slice(run.stdout.indexOf('{'))); } catch {
      failed++; console.log(`FAIL ${plugin.name}: no validation report (exit ${run.status})\n${run.stdout}\n${run.stderr}`); continue;
    }
    const errors = [...(report.manifest?.errors ?? []), ...(report.contents ?? []).flatMap((c) => c.errors ?? [])]
      .map((e) => `${e.path}: ${String(e.message).split(dir).join('<plugin>')}`);
    if (report.success !== true || errors.length) {
      failed++;
      console.log(`FAIL ${plugin.name}: Claude Code would not load it\n  ${errors.join('\n  ') || '(no error listed, success false)'}`);
    } else {
      console.log(`PASS ${plugin.name}: loads in Claude Code (${Object.keys(plugin.files).length} files, hooks module as the release builds it)`);
    }
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
if (failed) process.exit(1);
