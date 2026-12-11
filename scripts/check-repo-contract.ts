#!/usr/bin/env tsx

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLE_DESCRIPTION, ROLE_LABEL, SWARM_ROLES } from '../src/renderer/lib/swarm/types';
import {
  buildSwarmBoardPromptPrefix,
  buildSwarmResumePrompt,
  buildSwarmTaskPrompt,
} from '../src/renderer/lib/swarm/prompts';
import {
  SKILL_BODY_MAX,
  SWARM_SKILL_BY_ID,
  SWARM_SKILL_CATEGORIES,
  SWARM_SKILLS,
} from '../src/renderer/lib/swarm/skills';

const COMPONENT_SUBDIRS = [
  'terminal/',
  'chat/',
  'swarm/',
  'notifications/',
  'right-panel/',
  'common/',
];

const REPO_ROOT_PREFIXES = [
  'src/',
  'src-tauri/',
  'scripts/',
  'docs/',
  'assets/',
  '.github/',
];

const GUI_IMPORT_CONTRACTS: Array<{ file: string; imports: string[] }> = [
  {
    file: 'src/renderer/components/terminal/TileChat.tsx',
    imports: ['chat-composer', 'tile-model', 'slash-menu'],
  },
  {
    file: 'src/renderer/components/terminal/GroupChat.tsx',
    imports: ['chat-composer', 'slash-menu'],
  },
  {
    file: 'src/renderer/components/chat/ChatPane.tsx',
    imports: ['chat-composer', 'effort-dial', 'ComposerMenu'],
  },
  {
    file: 'src/renderer/components/swarm/SwarmCommandBar.tsx',
    imports: ['slash-menu'],
  },
  {
    file: 'src/renderer/components/terminal/AgentSessionGui.tsx',
    imports: ['chat-composer', 'slash-menu'],
  },
];

const CROSS_LAYER_SYMBOLS: Array<{ file: string; label: string; pattern: RegExp }> = [
  {
    file: 'src-tauri/src/terminal_runtime.rs',
    label: 'fn launch_of',
    pattern: /\bfn\s+launch_of\b/,
  },
  {
    file: 'src/renderer/lib/agent-launch.ts',
    label: 'launchOfCommand',
    pattern: /\bfunction\s+launchOfCommand\b/,
  },
  {
    file: 'src/renderer/components/terminal/TerminalPanel.tsx',
    label: 'geometries',
    pattern: /\bgeometries\b/,
  },
  {
    file: 'src/renderer/components/terminal/TerminalPanel.tsx',
    label: 'fittedSizes',
    pattern: /\bfittedSizes\b/,
  },
  {
    file: 'src-tauri/src/term.rs',
    label: 'fn typed_codex',
    pattern: /\bfn\s+typed_codex\b/,
  },
];

const REQUIRED_PACKAGE_SCRIPTS = [
  'check:repo-contract',
  'check:types',
  'check:i18n',
  'check:swarm-verification',
  'check:ci-scripts',
  'build:renderer',
];

const REQUIRED_CI_COMMANDS = [
  'npm run check:repo-contract',
  'npm run check:types',
  'npm run check:i18n',
  'npm run check:ci-scripts',
  'npm run build:renderer',
  'cargo test --manifest-path src-tauri/Cargo.toml',
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readUtf8(filePath: string): string {
  assert.ok(fs.existsSync(filePath), `Expected file to exist: ${filePath}`);
  return fs.readFileSync(filePath, 'utf8');
}

function readCargoPackageVersion(cargoToml: string): string | null {
  const pkgMatch = /^\[package\]\s*$/m.exec(cargoToml);
  if (!pkgMatch) return null;
  const rest = cargoToml.slice(pkgMatch.index + pkgMatch[0].length);
  const nextSection = /^\[[^\]]+\]\s*$/m.exec(rest);
  const pkgBody = nextSection ? rest.slice(0, nextSection.index) : rest;
  const verMatch = /^\s*version\s*=\s*"([^"]+)"/m.exec(pkgBody);
  return verMatch ? verMatch[1] : null;
}

export function checkVersionSync(root: string): void {
  const pkgPath = path.join(root, 'package.json');
  const cargoPath = path.join(root, 'src-tauri', 'Cargo.toml');
  const tauriConfPath = path.join(root, 'src-tauri', 'tauri.conf.json');
  const readmePath = path.join(root, 'README.md');

  const pkg = JSON.parse(readUtf8(pkgPath)) as { version?: unknown };
  const tauriConf = JSON.parse(readUtf8(tauriConfPath)) as { version?: unknown };
  const cargoToml = readUtf8(cargoPath);
  const readme = readUtf8(readmePath);

  const pkgVersion = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null;
  const cargoVersion = readCargoPackageVersion(cargoToml);
  const tauriVersion =
    typeof tauriConf.version === 'string' && tauriConf.version.trim() ? tauriConf.version.trim() : null;
  const readmeMatch = /`v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)`/.exec(readme);
  const readmeVersion = readmeMatch ? readmeMatch[1] : null;

  const entries: Array<[string, string | null]> = [
    ['package.json', pkgVersion],
    ['src-tauri/Cargo.toml', cargoVersion],
    ['src-tauri/tauri.conf.json', tauriVersion],
    ['README.md', readmeVersion],
  ];

  const missing = entries.filter(([, value]) => !value).map(([file]) => file);
  assert.equal(
    missing.length,
    0,
    `Missing version declaration in: ${missing.join(', ')}`,
  );

  const distinct = new Set(entries.map(([, value]) => value));
  if (distinct.size !== 1) {
    const summary = entries.map(([file, value]) => `${file}=${value}`).join(', ');
    assert.fail(`Version mismatch across release files: ${summary}`);
  }

  const canonicalVersion = pkgVersion!;
  const zhGuidePath = path.join(root, '使用说明.md');
  if (fs.existsSync(zhGuidePath)) {
    const zhGuide = fs.readFileSync(zhGuidePath, 'utf8');
    const badgeRe = /`v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)`/g;
    const conflicts: string[] = [];
    for (const match of zhGuide.matchAll(badgeRe)) {
      if (match[1] !== canonicalVersion) {
        conflicts.push(`v${match[1]}`);
      }
    }
    assert.equal(
      conflicts.length,
      0,
      `使用说明.md has conflicting version badge(s) (${conflicts.join(', ')}); expected v${canonicalVersion}`,
    );
  }
}

function normalizeAgentsPath(token: string): string | null {
  if (!token.includes('/') || /\s/.test(token) || token === '/') return null;
  if (COMPONENT_SUBDIRS.some((prefix) => token.startsWith(prefix))) {
    return `src/renderer/components/${token}`;
  }
  if (REPO_ROOT_PREFIXES.some((prefix) => token.startsWith(prefix))) {
    return token;
  }
  return null;
}

function globHasMatches(root: string, relGlob: string): boolean {
  const dirRel = path.posix.dirname(relGlob);
  const basePattern = path.posix.basename(relGlob);
  const dirAbs = path.join(root, dirRel);
  if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) return false;
  const matcher = new RegExp(`^${basePattern.split('*').map(escapeRegExp).join('.*')}$`);
  return fs.readdirSync(dirAbs).some((entry) => matcher.test(entry));
}

export function checkAgentsMdParity(root: string): void {
  const agentsMd = readUtf8(path.join(root, 'AGENTS.md'));
  const normalizedPaths = new Set<string>();

  for (const match of agentsMd.matchAll(/`([^`\r\n]+)`/g)) {
    const normalized = normalizeAgentsPath(match[1].trim());
    if (normalized) normalizedPaths.add(normalized);
  }

  assert.ok(normalizedPaths.size > 0, 'Expected to extract at least one repo path from AGENTS.md');

  for (const relPath of normalizedPaths) {
    if (relPath.includes('*')) {
      assert.ok(
        globHasMatches(root, relPath),
        `AGENTS.md glob pattern matched no files on disk: ${relPath}`,
      );
    } else {
      assert.ok(
        fs.existsSync(path.join(root, relPath)),
        `AGENTS.md references missing repo path: ${relPath}`,
      );
    }
  }

  for (const contract of GUI_IMPORT_CONTRACTS) {
    const content = readUtf8(path.join(root, contract.file));
    for (const mod of contract.imports) {
      const importRe = new RegExp(`from\\s+['"](?:[^'"]*\\/)?${escapeRegExp(mod)}(?:\\.[tj]sx?)?['"]`);
      assert.match(
        content,
        importRe,
        `${contract.file} must import shared module "${mod}" (per AGENTS.md)`,
      );
    }
  }

  for (const sym of CROSS_LAYER_SYMBOLS) {
    const content = readUtf8(path.join(root, sym.file));
    assert.match(
      content,
      sym.pattern,
      `${sym.file} must define documented symbol "${sym.label}" (per AGENTS.md)`,
    );
  }
}

export function checkSwarmSchemas(root: string): void {
  assert.ok(SWARM_ROLES.length > 0, 'SWARM_ROLES must not be empty');

  const roster = SWARM_ROLES.map((role) => ({
    label: `${ROLE_LABEL[role]} 1`,
    role,
  }));

  for (const role of SWARM_ROLES) {
    const label = ROLE_LABEL[role];
    const description = ROLE_DESCRIPTION[role];
    assert.ok(
      typeof label === 'string' && label.trim().length > 0,
      `ROLE_LABEL["${role}"] must be a non-empty string`,
    );
    assert.ok(
      typeof description === 'string' && description.trim().length > 0,
      `ROLE_DESCRIPTION["${role}"] must be a non-empty string`,
    );

    const agentLabel = `${label} 1`;
    const prompts: Array<[string, string]> = [
      [
        'buildSwarmBoardPromptPrefix',
        buildSwarmBoardPromptPrefix({
          rootPath: '/repo',
          agentLabel,
          role,
          goal: 'Verify repository contracts',
          swarmScopeId: 'contract-scope',
          allAgents: roster,
          roleBrief: role === 'custom' ? 'Follow the custom contract brief.' : undefined,
        }),
      ],
      [
        'buildSwarmResumePrompt',
        buildSwarmResumePrompt({
          rootPath: '/repo',
          agentLabel,
          role,
          fromLabel: 'Coordinator 1',
          swarmScopeId: 'contract-scope',
        }),
      ],
      [
        'buildSwarmTaskPrompt',
        buildSwarmTaskPrompt({
          rootPath: '/repo',
          agentLabel,
          role,
          taskId: 'task-1',
          taskTitle: 'Verify contract invariants',
          swarmScopeId: 'contract-scope',
        }),
      ],
    ];

    for (const [fnName, text] of prompts) {
      assert.ok(
        typeof text === 'string' && text.trim().length > 0,
        `${fnName} returned empty output for role "${role}"`,
      );
      assert.doesNotMatch(
        text,
        /\bundefined\b/,
        `${fnName} for role "${role}" contains literal "undefined"`,
      );
      assert.doesNotMatch(
        text,
        /\bNaN\b/,
        `${fnName} for role "${role}" contains literal "NaN"`,
      );
    }
  }

  assert.ok(SWARM_SKILLS.length > 0, 'SWARM_SKILLS must not be empty');
  const categorySet = new Set<string>(SWARM_SKILL_CATEGORIES);
  const roleSet = new Set<string>(SWARM_ROLES);
  const seenSkillIds = new Set<string>();

  for (const skill of SWARM_SKILLS) {
    assert.ok(
      typeof skill.id === 'string' && skill.id.trim().length > 0,
      'Every swarm skill must have a non-empty id',
    );
    assert.ok(!seenSkillIds.has(skill.id), `Duplicate swarm skill id: "${skill.id}"`);
    seenSkillIds.add(skill.id);

    assert.equal(
      SWARM_SKILL_BY_ID[skill.id],
      skill,
      `SWARM_SKILL_BY_ID["${skill.id}"] must map to the skill entry`,
    );
    assert.ok(
      categorySet.has(skill.category),
      `Skill "${skill.id}" has invalid category "${skill.category}"`,
    );
    assert.ok(
      typeof skill.body === 'string' && skill.body.trim().length > 0,
      `Skill "${skill.id}" must have a non-empty body`,
    );
    assert.ok(
      skill.body.length <= SKILL_BODY_MAX,
      `Skill "${skill.id}" body length (${skill.body.length}) exceeds SKILL_BODY_MAX (${SKILL_BODY_MAX})`,
    );

    if (skill.roles) {
      for (const r of skill.roles) {
        assert.ok(
          roleSet.has(r),
          `Skill "${skill.id}" references unknown role "${r}"`,
        );
      }
    }
  }

  for (const skill of SWARM_SKILLS) {
    if (skill.conflictsWith) {
      for (const conflictId of skill.conflictsWith) {
        assert.notEqual(
          conflictId,
          skill.id,
          `Skill "${skill.id}" must not conflict with itself`,
        );
        assert.ok(
          seenSkillIds.has(conflictId) && Boolean(SWARM_SKILL_BY_ID[conflictId]),
          `Skill "${skill.id}" references unknown conflictsWith id "${conflictId}"`,
        );
      }
    }
  }

  const permsPath = path.join(root, 'src', 'shared', 'swarm-permissions.json');
  const rawPerms = JSON.parse(readUtf8(permsPath)) as unknown;
  assert.ok(Array.isArray(rawPerms) && rawPerms.length > 0, 'swarm-permissions.json must be a non-empty array');

  const seenPermKeys = new Set<string>();
  for (const rawEntry of rawPerms) {
    assert.ok(
      typeof rawEntry === 'object' && rawEntry !== null && !Array.isArray(rawEntry),
      'Permission entry in swarm-permissions.json must be an object',
    );
    const entry = rawEntry as Record<string, unknown>;
    const key = entry.key;
    assert.ok(typeof key === 'string' && key.trim().length > 0, 'Permission entry must have a non-empty key');
    assert.ok(!seenPermKeys.has(key), `Duplicate permission key in swarm-permissions.json: "${key}"`);
    seenPermKeys.add(key);

    for (const field of ['group', 'label', 'description'] as const) {
      const value = entry[field];
      assert.ok(
        typeof value === 'string' && value.trim().length > 0,
        `Permission "${key}" must have non-empty "${field}"`,
      );
    }

    const options = entry.options;
    assert.ok(
      Array.isArray(options) && options.length > 0,
      `Permission "${key}" must have non-empty options`,
    );
    const values: string[] = [];
    for (const rawOpt of options) {
      assert.ok(
        typeof rawOpt === 'object' && rawOpt !== null && !Array.isArray(rawOpt),
        `Permission "${key}" has non-object option`,
      );
      const opt = rawOpt as Record<string, unknown>;
      assert.ok(
        typeof opt.value === 'string' && opt.value.trim().length > 0,
        `Permission "${key}" has option with empty value`,
      );
      assert.ok(
        typeof opt.label === 'string' && opt.label.trim().length > 0,
        `Permission "${key}" option "${opt.value}" has empty label`,
      );
      values.push(opt.value);
    }

    assert.ok(
      typeof entry.default === 'string' && values.includes(entry.default),
      `Permission "${key}" default "${String(entry.default)}" must be one of [${values.join(', ')}]`,
    );
  }
}

function stripYamlComments(content: string): string {
  return content
    .split(/\r?\n/)
    .map((line) => {
      let inSingle = false;
      let inDouble = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === "'" && !inDouble) {
          inSingle = !inSingle;
        } else if (ch === '"' && !inSingle && (i === 0 || line[i - 1] !== '\\')) {
          inDouble = !inDouble;
        } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
          return line.slice(0, i);
        }
      }
      return line;
    })
    .join('\n');
}

export function checkPackageAndCiContracts(root: string): void {
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(readUtf8(pkgPath)) as { scripts?: Record<string, string> };
  const scripts = pkg.scripts;
  assert.ok(scripts && typeof scripts === 'object', 'package.json must define a scripts object');

  for (const required of REQUIRED_PACKAGE_SCRIPTS) {
    assert.ok(
      typeof scripts[required] === 'string' && scripts[required].trim().length > 0,
      `package.json is missing required script "${required}"`,
    );
  }

  const ciScriptsCmd = scripts['check:ci-scripts'];
  const ciScriptRefs = [...ciScriptsCmd.matchAll(/\bnpm\s+run\s+([a-zA-Z0-9:_-]+)/g)].map((m) => m[1]);
  assert.ok(
    ciScriptRefs.includes('check:swarm-verification'),
    'package.json script "check:ci-scripts" must include "npm run check:swarm-verification"',
  );
  for (const ref of ciScriptRefs) {
    assert.ok(
      typeof scripts[ref] === 'string' && scripts[ref].trim().length > 0,
      `package.json script "check:ci-scripts" invokes "npm run ${ref}", which is missing from package.json`,
    );
  }

  for (const [scriptName, cmd] of Object.entries(scripts)) {
    if (typeof cmd !== 'string') continue;
    for (const match of cmd.matchAll(/\b(scripts\/check-[^\s"'&|;]+)/g)) {
      const relFile = match[1];
      assert.ok(
        fs.existsSync(path.join(root, relFile)),
        `package.json script "${scriptName}" references missing file: ${relFile}`,
      );
    }
  }

  const ciPath = path.join(root, '.github', 'workflows', 'ci.yml');
  assert.ok(
    fs.existsSync(ciPath),
    'Missing required GitHub Actions CI workflow: .github/workflows/ci.yml',
  );
  const ci = fs.readFileSync(ciPath, 'utf8');
  const ciNoComments = stripYamlComments(ci);

  const hasInlineReadPerm = /^permissions:\s*\{[^}]*\bcontents:\s*read\b[^}]*\}/m.test(ciNoComments);
  const hasBlockReadPerm =
    /^permissions:\s*\r?\n(?:(?:[ \t]*|[ \t]+\S[^\r\n]*)\r?\n)*[ \t]+contents:\s*read\b/m.test(ciNoComments);
  assert.ok(
    hasInlineReadPerm || hasBlockReadPerm,
    '.github/workflows/ci.yml must declare permissions with contents: read',
  );
  assert.doesNotMatch(
    ciNoComments,
    /:\s*write\b|\bwrite-all\b/,
    '.github/workflows/ci.yml must not declare write or write-all permissions',
  );

  for (const match of ciNoComments.matchAll(/\bnpm\s+run\s+([a-zA-Z0-9:_-]+)/g)) {
    const invoked = match[1];
    assert.ok(
      typeof scripts[invoked] === 'string' && scripts[invoked].trim().length > 0,
      `.github/workflows/ci.yml invokes "npm run ${invoked}", which is missing from package.json`,
    );
  }

  for (const requiredCmd of REQUIRED_CI_COMMANDS) {
    assert.ok(
      ciNoComments.includes(requiredCmd),
      `.github/workflows/ci.yml must run "${requiredCmd}"`,
    );
  }
}

const isMain = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const checks: Array<[string, () => void]> = [
    ['version sync', () => checkVersionSync(root)],
    ['AGENTS.md parity', () => checkAgentsMdParity(root)],
    ['swarm schemas', () => checkSwarmSchemas(root)],
    ['package and CI contracts', () => checkPackageAndCiContracts(root)],
  ];

  let passed = 0;
  let failed = 0;
  for (const [name, fn] of checks) {
    try {
      fn();
      passed += 1;
      console.log(`PASS ${name}`);
    } catch (error) {
      failed += 1;
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`FAIL ${name}: ${msg}`);
    }
  }

  if (failed > 0) {
    console.error(`${failed} repository contract check(s) failed (${passed} passed)`);
    process.exit(1);
  }
  console.log(`${passed} repository contract checks passed`);
}
