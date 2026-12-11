#!/usr/bin/env tsx

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  checkAgentsMdParity,
  checkPackageAndCiContracts,
  checkSwarmSchemas,
  checkVersionSync,
} from './check-repo-contract';

function withTempDir(fn: (root: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-contract-self-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(root: string, relPath: string, content: string): void {
  const abs = path.join(root, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

function seedVersionFixture(
  root: string,
  overrides: {
    pkgVersion?: string;
    cargoVersion?: string;
    tauriVersion?: string;
    readmeContent?: string;
    zhGuideContent?: string;
  } = {},
): void {
  const pkgVersion = overrides.pkgVersion ?? '1.2.3';
  const cargoVersion = overrides.cargoVersion ?? '1.2.3';
  const tauriVersion = overrides.tauriVersion ?? '1.2.3';
  const readmeContent = overrides.readmeContent ?? `# SpaleStudio\n\nCurrent release: \`v1.2.3\`\n`;

  writeFile(root, 'package.json', JSON.stringify({ name: 'spalestudio', version: pkgVersion }, null, 2));
  writeFile(
    root,
    'src-tauri/Cargo.toml',
    `[package]\nname = "spalestudio"\nversion = "${cargoVersion}"\n\n[dependencies]\nserde = "1.0.99"\n`,
  );
  writeFile(root, 'src-tauri/tauri.conf.json', JSON.stringify({ version: tauriVersion }, null, 2));
  writeFile(root, 'README.md', readmeContent);
  if (overrides.zhGuideContent !== undefined) {
    writeFile(root, '使用说明.md', overrides.zhGuideContent);
  }
}

function seedAgentsFixture(root: string): void {
  writeFile(
    root,
    'AGENTS.md',
    [
      '# Agents',
      '- `src/renderer/lib/agent-launch.ts`',
      '- `terminal/TileChat.tsx`',
      '- `scripts/check-*.ts`',
      '- Non-path tokens like `npm run check:types` and `/` are ignored.',
    ].join('\n'),
  );
  writeFile(root, 'scripts/check-dummy.ts', '// dummy check script\n');
  writeFile(
    root,
    'src/renderer/components/terminal/TileChat.tsx',
    [
      "import { ChatComposer } from '../chat/chat-composer';",
      "import { createTileModel } from './tile-model';",
      "import { SlashMenu } from './slash-menu';",
    ].join('\n'),
  );
  writeFile(
    root,
    'src/renderer/components/terminal/GroupChat.tsx',
    [
      "import { ChatComposer } from '../chat/chat-composer';",
      "import { SlashMenu } from './slash-menu';",
    ].join('\n'),
  );
  writeFile(
    root,
    'src/renderer/components/chat/ChatPane.tsx',
    [
      "import { ChatComposer } from './chat-composer';",
      "import { EffortDial } from './effort-dial';",
      "import { ComposerMenu } from './ComposerMenu';",
    ].join('\n'),
  );
  writeFile(
    root,
    'src/renderer/components/swarm/SwarmCommandBar.tsx',
    "import { SlashMenu } from '../terminal/slash-menu';\n",
  );
  writeFile(
    root,
    'src/renderer/components/terminal/AgentSessionGui.tsx',
    [
      "import { ChatComposer } from '../chat/chat-composer';",
      "import { SlashMenu } from './slash-menu';",
    ].join('\n'),
  );
  writeFile(root, 'src-tauri/src/terminal_runtime.rs', 'pub fn launch_of() {}\n');
  writeFile(root, 'src/renderer/lib/agent-launch.ts', 'export function launchOfCommand() {}\n');
  writeFile(
    root,
    'src/renderer/components/terminal/TerminalPanel.tsx',
    'export const geometries = [];\nexport const fittedSizes = [];\n',
  );
  writeFile(root, 'src-tauri/src/term.rs', 'pub fn typed_codex() {}\n');
}

function seedSwarmPermissionsFixture(root: string, entries: unknown): void {
  writeFile(root, 'src/shared/swarm-permissions.json', JSON.stringify(entries, null, 2));
}

function validSwarmPermissions(): Array<Record<string, unknown>> {
  return [
    {
      key: 'network',
      group: 'system',
      label: 'Network access',
      description: 'Allow outbound network access',
      options: [
        { value: 'allow', label: 'Allow' },
        { value: 'deny', label: 'Deny' },
      ],
      default: 'deny',
    },
    {
      key: 'filesystem',
      group: 'workspace',
      label: 'Filesystem writes',
      description: 'Allow writing workspace files',
      options: [
        { value: 'ask', label: 'Ask' },
        { value: 'auto', label: 'Auto' },
      ],
      default: 'ask',
    },
  ];
}

function validCiYaml(permissionsBlock = 'permissions: { contents: read }'): string {
  return [
    'name: CI',
    'on: [push, pull_request]',
    permissionsBlock,
    'jobs:',
    '  renderer:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - run: npm run check:repo-contract',
    '      - run: npm run check:types',
    '      - run: npm run check:i18n',
    '      - run: npm run check:ci-scripts',
    '      - run: npm run build:renderer',
    '  rust:',
    '    runs-on: windows-latest',
    '    steps:',
    '      - run: cargo test --manifest-path src-tauri/Cargo.toml',
    '',
  ].join('\n');
}

function seedPackageAndCiFixture(
  root: string,
  overrides: {
    scripts?: Record<string, string>;
    ciContent?: string | null;
    omitScriptFiles?: string[];
  } = {},
): void {
  const scripts: Record<string, string> = overrides.scripts ?? {
    'check:repo-contract': 'tsx scripts/check-repo-contract.ts',
    'check:types': 'tsc --noEmit',
    'check:i18n': 'node --test scripts/check-i18n.mjs',
    'check:swarm-verification': 'tsx scripts/check-swarm-verification.ts',
    'check:ci-scripts': 'npm run check:swarm-verification',
    'build:renderer': 'vite build',
  };
  writeFile(root, 'package.json', JSON.stringify({ name: 'spalestudio', scripts }, null, 2));

  const omit = new Set(overrides.omitScriptFiles ?? []);
  const defaultFiles = [
    'scripts/check-repo-contract.ts',
    'scripts/check-i18n.mjs',
    'scripts/check-swarm-verification.ts',
  ];
  for (const rel of defaultFiles) {
    if (!omit.has(rel)) {
      writeFile(root, rel, '// check script\n');
    }
  }

  if (overrides.ciContent !== null) {
    writeFile(root, '.github/workflows/ci.yml', overrides.ciContent ?? validCiYaml());
  }
}

const tests: Array<[string, () => void]> = [
  // 1. checkVersionSync
  [
    'checkVersionSync passes when all 4 files agree and 使用说明.md is absent',
    () =>
      withTempDir((root) => {
        seedVersionFixture(root);
        assert.doesNotThrow(() => checkVersionSync(root));
      }),
  ],
  [
    'checkVersionSync passes when all 4 files agree and 使用说明.md has no conflicting badge',
    () =>
      withTempDir((root) => {
        seedVersionFixture(root, { zhGuideContent: '# 使用说明\n\n当前版本 `v1.2.3`\n' });
        assert.doesNotThrow(() => checkVersionSync(root));
      }),
  ],
  [
    'checkVersionSync fails naming README.md when README.md drifts from package.json',
    () =>
      withTempDir((root) => {
        seedVersionFixture(root, { readmeContent: '# SpaleStudio\n\nRelease: `v1.2.0`\n' });
        assert.throws(() => checkVersionSync(root), /README\.md=1\.2\.0/);
      }),
  ],
  [
    'checkVersionSync fails naming src-tauri/Cargo.toml when Cargo.toml drifts from package.json',
    () =>
      withTempDir((root) => {
        seedVersionFixture(root, { cargoVersion: '1.2.0' });
        assert.throws(() => checkVersionSync(root), /src-tauri\/Cargo\.toml=1\.2\.0/);
      }),
  ],
  [
    'checkVersionSync fails naming src-tauri/tauri.conf.json when tauri.conf.json drifts from package.json',
    () =>
      withTempDir((root) => {
        seedVersionFixture(root, { tauriVersion: '1.2.0' });
        assert.throws(() => checkVersionSync(root), /src-tauri\/tauri\.conf\.json=1\.2\.0/);
      }),
  ],
  [
    'checkVersionSync fails when 使用说明.md contains a conflicting vX.Y.Z badge',
    () =>
      withTempDir((root) => {
        seedVersionFixture(root, { zhGuideContent: '# 使用说明\n\n旧版本 `v1.0.0`\n' });
        assert.throws(() => checkVersionSync(root), /使用说明\.md.*v1\.0\.0.*v1\.2\.3/);
      }),
  ],
  [
    'checkVersionSync fails naming README.md when README.md has no version badge',
    () =>
      withTempDir((root) => {
        seedVersionFixture(root, { readmeContent: '# SpaleStudio\n\nNo version badge here.\n' });
        assert.throws(() => checkVersionSync(root), /Missing version declaration.*README\.md/);
      }),
  ],

  // 2. checkAgentsMdParity
  [
    'checkAgentsMdParity passes when all AGENTS.md paths, GUI imports, and cross-layer symbols exist',
    () =>
      withTempDir((root) => {
        seedAgentsFixture(root);
        assert.doesNotThrow(() => checkAgentsMdParity(root));
      }),
  ],
  [
    'checkAgentsMdParity fails naming the missing file when a backtick-quoted path in AGENTS.md does not exist',
    () =>
      withTempDir((root) => {
        seedAgentsFixture(root);
        const agentsPath = path.join(root, 'AGENTS.md');
        fs.appendFileSync(agentsPath, '\n- `src/renderer/lib/does-not-exist.ts`\n', 'utf8');
        assert.throws(
          () => checkAgentsMdParity(root),
          /AGENTS\.md references missing repo path: src\/renderer\/lib\/does-not-exist\.ts/,
        );
      }),
  ],
  [
    'checkAgentsMdParity fails naming the normalized path when a component-relative path in AGENTS.md does not exist',
    () =>
      withTempDir((root) => {
        seedAgentsFixture(root);
        const agentsPath = path.join(root, 'AGENTS.md');
        fs.appendFileSync(agentsPath, '\n- `chat/GhostPane.tsx`\n', 'utf8');
        assert.throws(
          () => checkAgentsMdParity(root),
          /AGENTS\.md references missing repo path: src\/renderer\/components\/chat\/GhostPane\.tsx/,
        );
      }),
  ],
  [
    'checkAgentsMdParity fails when a glob pattern in AGENTS.md matches no files on disk',
    () =>
      withTempDir((root) => {
        seedAgentsFixture(root);
        const agentsPath = path.join(root, 'AGENTS.md');
        fs.appendFileSync(agentsPath, '\n- `docs/nonexistent-*.md`\n', 'utf8');
        assert.throws(
          () => checkAgentsMdParity(root),
          /AGENTS\.md glob pattern matched no files on disk: docs\/nonexistent-\*\.md/,
        );
      }),
  ],
  [
    'checkAgentsMdParity fails when a required shared GUI import (chat-composer in TileChat.tsx) is removed',
    () =>
      withTempDir((root) => {
        seedAgentsFixture(root);
        writeFile(
          root,
          'src/renderer/components/terminal/TileChat.tsx',
          [
            "import { createTileModel } from './tile-model';",
            "import { SlashMenu } from './slash-menu';",
          ].join('\n'),
        );
        assert.throws(
          () => checkAgentsMdParity(root),
          /TileChat\.tsx must import shared module "chat-composer"/,
        );
      }),
  ],
  [
    'checkAgentsMdParity fails when documented cross-layer symbol fn launch_of is removed',
    () =>
      withTempDir((root) => {
        seedAgentsFixture(root);
        writeFile(root, 'src-tauri/src/terminal_runtime.rs', 'pub fn other_fn() {}\n');
        assert.throws(
          () => checkAgentsMdParity(root),
          /terminal_runtime\.rs must define documented symbol "fn launch_of"/,
        );
      }),
  ],
  [
    'checkAgentsMdParity fails when documented cross-layer symbol launchOfCommand is removed',
    () =>
      withTempDir((root) => {
        seedAgentsFixture(root);
        writeFile(root, 'src/renderer/lib/agent-launch.ts', 'export function otherCommand() {}\n');
        assert.throws(
          () => checkAgentsMdParity(root),
          /agent-launch\.ts must define documented symbol "launchOfCommand"/,
        );
      }),
  ],

  // 3. checkSwarmSchemas
  [
    'checkSwarmSchemas passes with valid swarm-permissions.json',
    () =>
      withTempDir((root) => {
        seedSwarmPermissionsFixture(root, validSwarmPermissions());
        assert.doesNotThrow(() => checkSwarmSchemas(root));
      }),
  ],
  [
    'checkSwarmSchemas fails when swarm-permissions.json has a duplicate key',
    () =>
      withTempDir((root) => {
        const entries = validSwarmPermissions();
        entries.push({ ...entries[0] });
        seedSwarmPermissionsFixture(root, entries);
        assert.throws(
          () => checkSwarmSchemas(root),
          /Duplicate permission key in swarm-permissions\.json: "network"/,
        );
      }),
  ],
  [
    'checkSwarmSchemas fails when swarm-permissions.json has a default not present in options',
    () =>
      withTempDir((root) => {
        const entries = validSwarmPermissions();
        entries[0] = { ...entries[0], default: 'maybe' };
        seedSwarmPermissionsFixture(root, entries);
        assert.throws(
          () => checkSwarmSchemas(root),
          /Permission "network" default "maybe" must be one of \[allow, deny\]/,
        );
      }),
  ],
  [
    'checkSwarmSchemas fails when swarm-permissions.json is an empty array',
    () =>
      withTempDir((root) => {
        seedSwarmPermissionsFixture(root, []);
        assert.throws(
          () => checkSwarmSchemas(root),
          /swarm-permissions\.json must be a non-empty array/,
        );
      }),
  ],

  // 4. checkPackageAndCiContracts
  [
    'checkPackageAndCiContracts passes with valid package.json and inline contents: read CI workflow',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root);
        assert.doesNotThrow(() => checkPackageAndCiContracts(root));
      }),
  ],
  [
    'checkPackageAndCiContracts passes with block-style permissions contents: read in CI workflow',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          ciContent: validCiYaml('permissions:\n  # least privilege\n  contents: read'),
        });
        assert.doesNotThrow(() => checkPackageAndCiContracts(root));
      }),
  ],
  [
    'checkPackageAndCiContracts fails when a scripts/check-* file referenced by package.json is missing',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, { omitScriptFiles: ['scripts/check-swarm-verification.ts'] });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /package\.json script "check:swarm-verification" references missing file: scripts\/check-swarm-verification\.ts/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when .github/workflows/ci.yml is missing',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, { ciContent: null });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /Missing required GitHub Actions CI workflow: \.github\/workflows\/ci\.yml/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when .github/workflows/ci.yml lacks contents: read permission',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          ciContent: validCiYaml('permissions: { contents: write }'),
        });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /\.github\/workflows\/ci\.yml must declare permissions with contents: read/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when .github/workflows/ci.yml invokes an unknown npm run script',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          ciContent: `${validCiYaml()}      - run: npm run check:does-not-exist\n`,
        });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /\.github\/workflows\/ci\.yml invokes "npm run check:does-not-exist", which is missing from package\.json/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when .github/workflows/ci.yml omits a required CI command',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          ciContent: validCiYaml().replace('cargo test --manifest-path src-tauri/Cargo.toml', 'echo skipped'),
        });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /\.github\/workflows\/ci\.yml must run "cargo test --manifest-path src-tauri\/Cargo\.toml"/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when a required CI command is commented out',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          ciContent: validCiYaml().replace(
            '      - run: cargo test --manifest-path src-tauri/Cargo.toml',
            '      # - run: cargo test --manifest-path src-tauri/Cargo.toml',
          ),
        });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /\.github\/workflows\/ci\.yml must run "cargo test --manifest-path src-tauri\/Cargo\.toml"/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when top-level permissions broaden with a write scope',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          ciContent: validCiYaml('permissions: { contents: read, packages: write }'),
        });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /must not declare write or write-all permissions/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when a job-level permission grants write access',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          ciContent: validCiYaml().replace(
            '  rust:\n    runs-on: windows-latest',
            '  rust:\n    permissions:\n      contents: write\n    runs-on: windows-latest',
          ),
        });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /must not declare write or write-all permissions/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when permissions: contents: read is only declared at job level',
    () =>
      withTempDir((root) => {
        const jobOnly = validCiYaml('')
          .replace('  renderer:\n    runs-on: ubuntu-latest', '  renderer:\n    permissions:\n      contents: read\n    runs-on: ubuntu-latest');
        seedPackageAndCiFixture(root, { ciContent: jobOnly });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /\.github\/workflows\/ci\.yml must declare permissions with contents: read/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when check:ci-scripts omits check:swarm-verification',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          scripts: {
            'check:repo-contract': 'tsx scripts/check-repo-contract.ts',
            'check:types': 'tsc --noEmit',
            'check:i18n': 'node --test scripts/check-i18n.mjs',
            'check:swarm-verification': 'tsx scripts/check-swarm-verification.ts',
            'check:ci-scripts': 'npm run check:i18n',
            'build:renderer': 'vite build',
          },
        });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /check:ci-scripts.*check:swarm-verification/,
        );
      }),
  ],
  [
    'checkPackageAndCiContracts fails when check:ci-scripts invokes an unknown npm run script',
    () =>
      withTempDir((root) => {
        seedPackageAndCiFixture(root, {
          scripts: {
            'check:repo-contract': 'tsx scripts/check-repo-contract.ts',
            'check:types': 'tsc --noEmit',
            'check:i18n': 'node --test scripts/check-i18n.mjs',
            'check:swarm-verification': 'tsx scripts/check-swarm-verification.ts',
            'check:ci-scripts': 'npm run check:swarm-verification && npm run check:missing-script',
            'build:renderer': 'vite build',
          },
        });
        assert.throws(
          () => checkPackageAndCiContracts(root),
          /check:ci-scripts.*npm run check:missing-script.*missing from package\.json/,
        );
      }),
  ],
  [
    'checkAgentsMdParity rejects hyphen-prefixed false-positive shared module import',
    () =>
      withTempDir((root) => {
        seedAgentsFixture(root);
        writeFile(
          root,
          'src/renderer/components/terminal/TileChat.tsx',
          [
            "import { ChatComposer } from '../chat/old-chat-composer';",
            "import { createTileModel } from './tile-model';",
            "import { SlashMenu } from './slash-menu';",
          ].join('\n'),
        );
        assert.throws(
          () => checkAgentsMdParity(root),
          /TileChat\.tsx must import shared module "chat-composer"/,
        );
      }),
  ],
  [
    'checkSwarmSchemas rejects null permission entry cleanly',
    () =>
      withTempDir((root) => {
        seedSwarmPermissionsFixture(root, [null]);
        assert.throws(
          () => checkSwarmSchemas(root),
          /Permission entry in swarm-permissions\.json must be an object/,
        );
      }),
  ],
];

let passed = 0;
let failed = 0;

for (const [name, fn] of tests) {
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
  console.error(`${failed} self-test(s) failed (${passed} passed)`);
  process.exit(1);
}

console.log(`${passed} repository contract self-tests passed`);
