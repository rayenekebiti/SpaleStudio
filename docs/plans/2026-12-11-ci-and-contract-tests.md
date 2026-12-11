# Plan: Automated CI & Repository Contract Tests (Item #6)

## Goal

Add a GitHub Actions CI workflow (`.github/workflows/ci.yml`) and a fast, zero-dependency mechanical repository contract test suite (`scripts/check-repo-contract.ts`) that gates PRs and releases on repository invariants, TypeScript/i18n/renderer checks, curated portable `scripts/check-*` suites, and isolated Windows `cargo test` runs.

### Out of scope

- Running headless browser (`scripts/check-*-browser.cjs`, 35 scripts) or native desktop IPC (`check:*-native`, 3 scripts) suites in CI — those require WebView2/Chromium and a live desktop runtime.
- Fixing pre-existing failures on `main` in unrelated check scripts (`check:tokens`, `check:bridge-name`, `check:swarm`, `check:swarm-launch`) — they are excluded from the initial CI gate and tracked separately so CI starts green.
- Wiring all 196 legacy unwired `scripts/check-*` files into `package.json`.
- Code signing or automated GitHub Release installer packaging (`npm run build:desktop` / NSIS).

## Design choice

Split CI into two parallel jobs rather than running everything on `windows-latest`: `renderer-and-contracts` on `ubuntu-latest` (fast ~1–2 min: `check:repo-contract`, `check:types`, `check:i18n`, curated portable `scripts/check-*`, `build:renderer`) and `rust-tests` on `windows-latest` (`cargo test --manifest-path src-tauri/Cargo.toml` with isolated `APPDATA`/`LOCALAPPDATA`), because `src-tauri/Cargo.toml` unconditionally depends on `windows = "0.62.2"` and Win32 APIs while the renderer/scripts are fully portable on Linux.

## Flow

```mermaid
flowchart LR
    Trigger["PR / Push / Tag / Release"] --> CI["NEW .github/workflows/ci.yml"]
    CI --> LinuxJob["renderer-and-contracts (ubuntu-latest)"]
    CI --> WinJob["rust-tests (windows-latest)"]

    LinuxJob --> Contract["NEW npm run check:repo-contract"]
    LinuxJob --> Types["npm run check:types"]
    LinuxJob --> I18n["npm run check:i18n"]
    LinuxJob --> Curated["NEW npm run check:ci-scripts"]
    LinuxJob --> Build["npm run build:renderer"]

    Contract --> Ver["Version sync: package.json, Cargo.toml, tauri.conf.json, README.md"]
    Contract --> Agents["AGENTS.md paths, GUI imports, symbol pairs"]
    Contract --> Swarm["SWARM_ROLES, prompts.ts, SWARM_SKILLS, swarm-permissions.json"]
    Contract --> Scripts["package.json & ci.yml script wiring"]

    WinJob --> IsoEnv["Temp APPDATA & LOCALAPPDATA"]
    IsoEnv --> CargoTest["cargo test --manifest-path src-tauri/Cargo.toml"]

    classDef changed fill:#fff3cd,stroke:#b58900
    class Ver,Scripts changed
```

## Acceptance criteria

1. **Version sync**: Given `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, and `README.md` all declare version `1.8.83` (and `使用说明.md` carries no conflicting `vX.Y.Z` badge), when `npm run check:repo-contract` runs, then the version-sync check passes; if any of those files drifts, it exits non-zero naming the mismatched file(s).
2. **`AGENTS.md` parity & symbol contracts**: Given all 27 repo paths cited in `AGENTS.md`, the shared composer/model imports across agent chat GUIs (`TileChat.tsx`, `GroupChat.tsx`, `ChatPane.tsx`, `SwarmCommandBar.tsx`, `AgentSessionGui.tsx`), and the documented symbol pairs (`launch_of` ↔ `launchOfCommand`, `geometries`/`fittedSizes`, `typed_codex`) exist, when `npm run check:repo-contract` runs, then the `AGENTS.md` parity checks pass; if a documented file or shared component import is removed, it fails with the exact path/symbol.
3. **Swarm role, prompt, skill & permission schemas**: Given `SWARM_ROLES` in `src/renderer/lib/swarm/types.ts`, `prompts.ts`, `SWARM_SKILLS` in `skills.ts`, and `src/shared/swarm-permissions.json`, when `npm run check:repo-contract` runs, then every role has non-empty `ROLE_LABEL`/`ROLE_DESCRIPTION` and renders non-empty prompts via `buildSwarmBoardPromptPrefix`, `buildSwarmResumePrompt`, and `buildSwarmTaskPrompt`; every skill has unique `id`, valid `category`/`roles`/`conflictsWith`, and `body.length <= SKILL_BODY_MAX`; and every permission entry has unique `key` and a `default` present in its `options`.
4. **Script & CI wiring invariants**: Given `package.json` and `.github/workflows/ci.yml`, when `npm run check:repo-contract` runs, then every `scripts/check-*` path referenced in `package.json` exists on disk, every `npm run <script>` invoked in `.github/workflows/ci.yml` exists in `package.json`, and CI includes `check:repo-contract`, `check:types`, `check:i18n`, `check:swarm-verification`, `build:renderer`, and `cargo test`.
5. **Curated portable check gate**: Given `npm run check:ci-scripts`, when executed on Linux (or Windows), then every curated portable `check:*` script exits 0.
6. **GitHub Actions CI**: Given a push, PR, or release tag (`v*`), when `.github/workflows/ci.yml` runs, then `renderer-and-contracts` passes on `ubuntu-latest` and `rust-tests` runs `cargo test --manifest-path src-tauri/Cargo.toml` on `windows-latest` with isolated `APPDATA`/`LOCALAPPDATA` and `permissions: { contents: read }`.

## Steps

### Step 1 — Sync stale `README.md` version badge (`1.8.65` → `1.8.83`)

- **Owner**: `feature-builder`
- **Files to change**:
  - `README.md` (line 12: update `` `v1.8.65` `` to `` `v1.8.83` `` to match `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`; `使用说明.md` has no version string and needs no change)
- **Interface / signature**: N/A (doc sync)
- **Verification test**: Confirm all 4 version-bearing files report `1.8.83`.
- **Command**:
  ```bash
  node -e 'const fs=require("fs"); console.log(JSON.parse(fs.readFileSync("package.json","utf8")).version, fs.readFileSync("README.md","utf8").match(/`v(\d+\.\d+\.\d+)`/)?.[1]);'
  ```

### Step 2 — Add mechanical repository contract test suite (`scripts/check-repo-contract.ts`)

- **Owner**: `feature-builder`
- **Files to create / change**:
  - `NEW` `scripts/check-repo-contract.ts`
  - `package.json` (add `"check:repo-contract": "tsx scripts/check-repo-contract.ts"`)
- **Interface / functions in `scripts/check-repo-contract.ts`**:
  Follows the `PASS`/`FAIL` assertion convention used by `scripts/check-swarm-verification.ts` (zero new dependencies; uses `node:assert/strict`, `node:fs`, `node:path` plus direct TypeScript imports of swarm modules):
  - `checkVersionSync(root: string): void` — reads `package.json` (`version`), `src-tauri/Cargo.toml` (`[package]` `version`), `src-tauri/tauri.conf.json` (`version`), `README.md` (`` `vX.Y.Z` `` badge), and checks `使用说明.md` has no conflicting `vX.Y.Z` badge.
  - `checkAgentsMdParity(root: string): void` —
    1. Extracts every backtick-quoted repo path from `AGENTS.md` (normalizing `terminal/...`, `chat/...`, `swarm/...`, `notifications/...`, `right-panel/...`, `common/...` under `src/renderer/components/`) and asserts `fs.existsSync`.
    2. Asserts shared chat-composer/control wiring documented in `AGENTS.md`:
       - `src/renderer/components/terminal/TileChat.tsx` imports `chat-composer`, `tile-model`, `slash-menu`
       - `src/renderer/components/terminal/GroupChat.tsx` imports `chat-composer`, `slash-menu`
       - `src/renderer/components/chat/ChatPane.tsx` imports `chat-composer`, `effort-dial`, `ComposerMenu`
       - `src/renderer/components/swarm/SwarmCommandBar.tsx` imports `slash-menu`
       - `src/renderer/components/terminal/AgentSessionGui.tsx` imports `chat-composer`, `slash-menu`
    3. Asserts documented cross-layer symbol pairs exist: `fn launch_of` in `src-tauri/src/terminal_runtime.rs` & `launchOfCommand` in `src/renderer/lib/agent-launch.ts`; `geometries` & `fittedSizes` in `src/renderer/components/terminal/TerminalPanel.tsx`; `fn typed_codex` in `src-tauri/src/term.rs`.
  - `checkSwarmSchemas(root: string): void` —
    1. Imports `SWARM_ROLES`, `ROLE_LABEL`, `ROLE_DESCRIPTION` from `../src/renderer/lib/swarm/types` and `buildSwarmBoardPromptPrefix`, `buildSwarmResumePrompt`, `buildSwarmTaskPrompt` from `../src/renderer/lib/swarm/prompts`. Asserts every role in `SWARM_ROLES` has non-empty label/description and produces non-empty prompts containing no `undefined`/`NaN` tokens.
    2. Imports `SWARM_SKILLS`, `SWARM_SKILL_CATEGORIES`, `SWARM_SKILL_BY_ID`, `SKILL_BODY_MAX` from `../src/renderer/lib/swarm/skills`. Asserts unique `id`s, valid `category`, `body.length <= SKILL_BODY_MAX`, valid `roles` subset of `SWARM_ROLES`, and valid `conflictsWith` references.
    3. Parses `src/shared/swarm-permissions.json`. Asserts unique `key`, non-empty `group`/`label`/`description`/`options`, and `default` in `options.map(o => o.value)`.
  - `checkPackageAndCiContracts(root: string): void` —
    1. Parses `package.json` `scripts`: every `scripts/check-*` file path referenced in any script exists on disk; `check:repo-contract`, `check:types`, `check:i18n`, `check:swarm-verification`, `check:ci-scripts`, and `build:renderer` exist.
    2. If `.github/workflows/ci.yml` exists (enforced once Step 4 lands; required non-optional after Step 4), verifies `permissions:` is `contents: read`, every `npm run <name>` in `ci.yml` exists in `package.json`, and `ci.yml` runs `check:repo-contract`, `check:types`, `check:i18n`, `check:ci-scripts`, `build:renderer`, and `cargo test --manifest-path src-tauri/Cargo.toml`.
- **Verification test**: Run `npm run check:repo-contract` and verify all 4 contract groups print `PASS` and exit 0.
- **Command**:
  ```bash
  npm run check:repo-contract
  ```

### Step 3 — Add curated portable CI check aggregator script in `package.json`

- **Owner**: `feature-builder`
- **Files to change**:
  - `package.json` (add `"check:ci-scripts"` running the verified-green, fast, portable non-browser/non-native check scripts: `check:swarm-verification`, `check:swarm-branches`, `check:swarm-helpers`, `check:swarm-history`, `check:swarm-launch-readiness`, `check:swarm-scope`, `check:surfaces`, `check:agent-gui-model`, `check:chat`, `check:chat-deck`, `check:group-chat`, `check:permission-consent`, `check:styles`, `check:drag`)
- **Interface / signature**: npm script `check:ci-scripts` chaining the verified portable `check:*` scripts with `&&`.
- **Verification test**: Run `npm run check:ci-scripts` on Linux and confirm exit 0 in under ~45s.
- **Command**:
  ```bash
  npm run check:ci-scripts
  ```

### Step 4 — Add GitHub Actions CI workflow (`.github/workflows/ci.yml`) and make CI presence required in `check-repo-contract.ts`

- **Owner**: `feature-builder` (followed by `security-reviewer` on workflow permissions/action pinning/supply-chain hygiene)
- **Files to create / change**:
  - `NEW` `.github/workflows/ci.yml`
  - `scripts/check-repo-contract.ts` (require `.github/workflows/ci.yml` unconditionally in `checkPackageAndCiContracts`)
- **Workflow specification (`.github/workflows/ci.yml`)**:
  - `name: CI`
  - `on`: `push` (branches: `[main, 'feat/**']`, tags: `['v*']`), `pull_request`, `release: { types: [published, prereleased] }`
  - `permissions: { contents: read }`
  - `concurrency`: `group: ci-${{ github.workflow }}-${{ github.ref }}`, `cancel-in-progress: ${{ github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/tags/') }}`
  - Job 1 — `renderer-and-contracts` (`runs-on: ubuntu-latest`, `timeout-minutes: 15`):
    - `actions/checkout@v4`
    - `actions/setup-node@v4` (`node-version: 24`, `cache: npm`)
    - `npm ci`
    - `npm run check:repo-contract`
    - `npm run check:types`
    - `npm run check:i18n`
    - `npm run check:ci-scripts`
    - `npm run build:renderer`
  - Job 2 — `rust-tests` (`runs-on: windows-latest`, `timeout-minutes: 25`):
    - `actions/checkout@v4`
    - `dtolnay/rust-toolchain@stable` (with `rustc --version` check; `README.md` requires >= 1.89)
    - `Swatinem/rust-cache@v2` (`workspaces: src-tauri`)
    - Create temp dirs `${{ runner.temp }}\spale-appdata` and `${{ runner.temp }}\spale-localappdata`, then run `cargo test --manifest-path src-tauri/Cargo.toml` with `APPDATA` and `LOCALAPPDATA` set to those isolated folders (per `README.md` line 144).
- **Verification test**: Run `npm run check:repo-contract`, `npm run check:types`, `npm run check:i18n`, `npm run check:ci-scripts`, and `npm run build:renderer` locally, plus YAML syntax validation.
- **Command**:
  ```bash
  npm run check:repo-contract && npm run check:types && npm run check:i18n && npm run check:ci-scripts && npm run build:renderer
  ```

### Step 5 — Post-build review & verification

- **Owner**: `security-reviewer` + `code-reviewer` (in parallel)
- **Scope**: Review `.github/workflows/ci.yml` (least-privilege `permissions`, no untrusted PR script injection, safe `pull_request` trigger, isolated temp dirs) and `scripts/check-repo-contract.ts` (no false positives, clean failure diagnostics).

## Risks & open questions

1. **Stale `README.md` version (`v1.8.65` vs `1.8.83`)**: Step 1 proposes bumping `README.md` line 12 to `v1.8.83` so the version-sync contract is strict and green immediately. *Confirm:* should we bump `README.md` to `v1.8.83` in this PR, or should the version-sync check only enforce `package.json` / `Cargo.toml` / `tauri.conf.json` until the next release?
2. **Curated `check:ci-scripts` vs running all 140 portable `package.json` `check:*` scripts**: We verified on `main` that at least 4 existing scripts (`check:tokens`, `check:bridge-name`, `check:swarm`, `check:swarm-launch`) currently fail on Linux, and 196 `scripts/check-*` files are not wired in `package.json`. Starting with a verified-green curated `check:ci-scripts` list keeps CI green on day 1 and lets us expand it incrementally as pre-existing failures are fixed. *Confirm:* is this curated-green approach acceptable, or would you like us to audit all 140 portable scripts and add every currently-passing one to `check:ci-scripts`?
3. **Windows `cargo test` duration & `tao` git patch**: `src-tauri/Cargo.toml` patches `tao` from GitHub (`rev = "c704261c..."`) and builds Tauri 2 + `windows 0.62.2` + `rusqlite` bundled. Cold cache builds on `windows-latest` may take 10–15 min (hence `timeout-minutes: 25` + `Swatinem/rust-cache@v2`). Also verify on the first Windows CI run whether any Rust unit test requires a real display/WebView2 or fails in headless `windows-latest` (in which case we can gate that test or pass `--skip` / use `scripts/run-native-tests-isolated.cjs` patterns).
4. **Action SHA pinning**: For supply-chain hardening, `security-reviewer` may recommend pinning `actions/checkout`, `actions/setup-node`, `dtolnay/rust-toolchain`, and `Swatinem/rust-cache` to full commit SHAs with version comments. Let us know if you prefer tag pins (`@v4`) or SHA pins.
