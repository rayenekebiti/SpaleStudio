const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const { createStore } = require('zustand/vanilla');

const root = path.resolve(__dirname, '..');
function load(file, globals = {}) {
  const exports = {};
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports, console, btoa, navigator: { userAgent: 'Windows', platform: 'Win32' }, require: id => { if (id === './npm-agent-install') return load('src/renderer/lib/npm-agent-install.ts'); throw Error('Unexpected dependency: ' + id); }, ...globals }, { filename: file });
  return exports;
}

function installStore() {
  let now = 0;
  let output;
  let tick;
  const closed = [];
  const timeouts = [];
  const terminals = createStore(set => ({
    sessions: [{ id: 'installer', background: true }],
    removeSession: id => set(s => ({ sessions: s.sessions.filter(session => session.id !== id) })),
  }));
  const { useCliInstallStore } = load('src/renderer/stores/cli-install-store.ts', {
    require: id => {
      if (id === 'zustand') return { create: createStore };
      if (id === './terminal-store') return { useTerminalStore: terminals };
      throw new Error('Unexpected store dependency: ' + id);
    },
    window: { spalestudio: {
      onTerminalData: callback => { output = callback; return () => {}; },
      terminalClose: id => closed.push(id),
    } },
    Date: class extends Date { static now() { return now; } },
    setInterval: callback => { tick = callback; return 1; }, clearInterval() {},
    setTimeout: callback => { timeouts.push(callback); return timeouts.length; }, clearTimeout() {},
  });
  return {
    state: () => useCliInstallStore.getState(), terminals, closed, timeouts,
    emit: data => output('installer', data),
    advance: milliseconds => { now += milliseconds; tick(); },
  };
}

function checkStore() {
  const fixture = installStore();
  fixture.state().beginInstall('opencode', 'OpenCode', 'installer', 'current');
  fixture.advance(9000);
  assert(fixture.state().isInstalling('opencode'), 'nine seconds of silence must not finish or terminate npm');
  fixture.emit('Downloading packages');
  for (let i = 0; i < 240; i++) fixture.advance(250);
  assert(fixture.state().isInstalling('opencode'), 'a silent large download must keep running');
  assert(fixture.state().installs.opencode.progress < 1, 'progress must stay below 100% until verification');
  assert.equal(fixture.timeouts.length, 0, 'a silent installer must never schedule terminal cleanup');
  assert.equal(fixture.closed.length, 0);
  fixture.emit('added 3 packages in 42s');
  assert(fixture.state().isInstalling('opencode'), 'npm summary must not bypass executable verification');
  fixture.emit('[SpaleStudio:install:previous:done]');
  assert(fixture.state().isInstalling('opencode'), 'another installation token must not complete this one');
  fixture.emit('[SpaleStudio:install:current:do');
  assert(fixture.state().isInstalling('opencode'));
  fixture.emit('ne]');
  assert.equal(fixture.state().installs.opencode.phase, 'done');
  assert.equal(fixture.timeouts.length, 1, 'verified success should schedule cleanup exactly once');
  fixture.emit('[SpaleStudio:install:current:done]');
  assert.equal(fixture.timeouts.length, 1);
  assert.equal(fixture.closed.length, 0, 'keep successful output available during the success linger');
  fixture.timeouts[0]();
  assert.deepEqual(fixture.closed, ['installer']);
  assert.equal(fixture.terminals.getState().sessions.length, 0);
  assert.equal(fixture.state().installs.opencode, undefined);

  const failure = installStore();
  failure.state().beginInstall('opencode', 'OpenCode', 'installer', 'failure');
  failure.emit('npm error code EACCES');
  failure.emit('[SpaleStudio:install:failure:failed]');
  assert.equal(failure.state().installs.opencode.phase, 'failed');
  assert.equal(failure.terminals.getState().sessions[0].background, false, 'keep installer errors visible');
  assert.equal(failure.timeouts.length, 0, 'do not remove the failed installer output');
  assert.equal(failure.closed.length, 0);
  assert.equal(failure.state().isInstalling('opencode'), false, 'failure must permit retry');

  const cancelled = installStore();
  cancelled.state().beginInstall('opencode', 'OpenCode', 'installer', 'cancelled');
  cancelled.terminals.setState({ sessions: [] });
  cancelled.advance(250);
  assert.equal(cancelled.state().installs.opencode.phase, 'failed', 'disappearing terminal is not installation success');
  assert.match(cancelled.state().installs.opencode.error, /closed before verification/i);
  assert.equal(cancelled.timeouts.length, 0);
  console.log('ok  OpenCode store: long silence, npm summary, token isolation, split completion, cleanup, failure and cancellation');
}

async function checkDispatch(install, cliId = 'opencode', genericCli, platform = 'Win32') {
  const cli = genericCli || { id: cliId, name: cliId === 'opencode' ? 'OpenCode' : 'Antigravity', installCmd: 'fixture install metadata' };
  const windows = platform === 'Win32';
  const buildCommand = !windows ? token => install.npmPosixInstallCommand(cli, token, cli.id === 'opencode') : install.opencodeInstallCommand ?? install.antigravityInstallCommand ?? (token => install.npmAgentInstallCommand(cli, token));
  const created = [];
  const started = [];
  const writes = [];
  const nativeStarts = [];
  let nativeReady = false;
  let releaseStart;
  let deferStart = true;
  let failStart = false;
  const errors = [];
  const toasts = [];
  let release;
  let active = false;
  let failCreation = false;
  let failWrite = false;
  let harnessWindow;
  const { installAgentCli } = load('src/renderer/lib/install-agent-cli.ts', {
    crypto: { randomUUID: () => 'dispatch-token' },
    navigator: { userAgent: platform, platform },
    require: id => {
      if (id === './opencode-install') return cliId === 'opencode' ? install : { opencodeInstallCommand() { throw new Error('Wrong installer'); } };
      if (id === './antigravity-install') return cliId === 'antigravity' ? install : { antigravityInstallCommand() { throw new Error('Wrong installer'); } };
      if (id === './npm-agent-install') return load('src/renderer/lib/npm-agent-install.ts');
      if (id === './resource-provider') return { resolveAgentCli: async () => ({ command: 'opencode' }) };
      if (id === '../../shared/agent-clis') return { AGENT_CLIS: [cli] };
      if (id === './create-terminal-session') return { createTerminalSession: async (options, background) => {
        nativeReady = false;
        created.push({ options, background });
        if (failCreation) throw new Error('Fixture terminal unavailable');
        await new Promise(resolve => { release = resolve; });
        return { id: 'dispatch-session' };
      } };
      if (id === '../stores/toast-store') return { useToastStore: { getState: () => ({ addToast: (...args) => toasts.push(args) }) } };
      if (id === '../stores/cli-install-store') return { useCliInstallStore: { getState: () => ({
        isInstalling: () => active,
        beginInstall: (...args) => { started.push(args); active = true; },
        failInstall: (...args) => { errors.push(args); active = false; },
      }) } };
      if (id === './terminal-input') return { writeTerminal: (...args) => harnessWindow.spalestudio.terminalWrite(...args) };
      throw new Error('Unexpected dispatch dependency: ' + id);
    },
    window: harnessWindow = { spalestudio: { terminalStart: async (...args) => {
      assert(active, 'subscribe to installer output before the native process starts');
      nativeStarts.push(args);
      if (failStart) throw new Error('Fixture native start unavailable');
      if (deferStart) await new Promise(resolve => { releaseStart = resolve; });
      nativeReady = true;
      return true;
    }, terminalWrite: async (...args) => {
      assert(nativeReady, 'native would silently discard a write before terminalStart completes');
      writes.push(args);
      if (failWrite) throw new Error('Fixture IPC write unavailable');
    } } },
  });
  const first = installAgentCli(cli);
  await installAgentCli(cli);
  assert.equal(created.length, 1, 'duplicate click must not open a second terminal while creation is pending');
  release();
  for (let tick=0; tick<10 && !releaseStart; tick++) await Promise.resolve();
  assert.equal(nativeStarts.length,1);
  assert.equal(writes.length,0,'never send the installer command while native start is pending');
  await installAgentCli(cli);
  assert.equal(created.length,1,'a pending native start still blocks duplicate clicks');
  releaseStart();
  deferStart = false;
  await first;
  assert.equal(created[0].background, true);
  assert.equal(created[0].options.keepName,true,'keep the installer label instead of a random terminal name');
  assert.equal(created[0].options.workspaceScope,'project','Space changes must not stop this installer job');
  assert.deepEqual(nativeStarts[0],['dispatch-session',120,30]);
  assert.equal(created[0].options.shell, windows ? 'powershell.exe' : undefined, 'PowerShell must only be selected on Windows');
  if (windows) assert.deepEqual(Array.from(created[0].options.shellArgs), ['-NoLogo', '-NoProfile']);
  assert.equal(started.length, 1);
  assert.equal(started[0][0], cliId);
  assert.equal(started[0][2], 'dispatch-session');
  assert.match(started[0][3], /^[a-zA-Z0-9-]+$/, 'OpenCode must request verified completion');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], 'dispatch-session');
  assert.equal(writes[0][1], buildCommand(started[0][3]) + '\r');
  await installAgentCli(cli);
  assert.equal(created.length, 1, 'active install must reject a second click');
  active = false;
  failCreation = true;
  await installAgentCli(cli);
  assert.equal(errors.length, 1);
  assert.equal(toasts.length, 1);
  assert.match(errors[0][1], /Fixture terminal unavailable/);
  failCreation = false;
  const retry = installAgentCli(cli);
  release();
  await retry;
  assert.equal(started.length, 2, 'failed start must release the pending lock so retry works');
  active = false;
  failWrite = true;
  const failedWrite = installAgentCli(cli);
  release();
  await failedWrite;
  assert.equal(errors.length, 2, 'rejected IPC write must fail the installation');
  assert.match(errors[1][1], /Fixture IPC write unavailable/);
  assert.equal(active, false);
  failWrite = false;
  const writeRetry = installAgentCli(cli);
  release();
  await writeRetry;
  assert.equal(started.length, 4, 'rejected IPC write must not leave the pending install lock stuck');
  active = false;
  failStart = true;
  const beforeStartFailure = writes.length;
  const failedStart = installAgentCli(cli);
  release();
  await failedStart;
  assert.equal(errors.length,3,'native startup rejection must fail the installation');
  assert.match(errors[2][1],/Fixture native start unavailable/);
  assert.equal(writes.length,beforeStartFailure,'no command is sent after native startup fails');
  assert.equal(active,false);
  failStart = false;
  const startRetry = installAgentCli(cli);
  release();
  await startRetry;
  assert.equal(writes.length,beforeStartFailure+1,'retry after native startup failure can dispatch once');
  console.log('ok  '+cli.name+' dispatch: native-start barrier, output subscription, exact command, duplicate guard and failure retry');
}

function checkPowerShell(script) {
  const artifact = path.join(root, 'artifacts', 'opencode-install-check', String(Date.now()));
  fs.mkdirSync(artifact, { recursive: true });
  const fixtureScript = script
    .replaceAll("[Environment]::GetFolderPath('ApplicationData')", '$FixtureLocal')
    .replaceAll("[Environment]::GetEnvironmentVariable('Path', 'Machine')", '$global:FixtureMachinePath')
    .replaceAll("[Environment]::GetEnvironmentVariable('Path', 'User')", '$global:FixtureUserPath')
    .replace("[Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ';' + $prefix).TrimStart(';')), 'User')", "(Set-FixtureUserPath (($userPath.TrimEnd(';') + ';' + $prefix).TrimStart(';')))");
  assert(!/\b(?:Get|Set)EnvironmentVariable\s*\(/.test(fixtureScript), 'fixture must never read or change the real registry PATH');
  assert(!fixtureScript.includes('GetFolderPath'), 'fixture must never install into the real profile');
  fs.writeFileSync(path.join(artifact, 'install.ps1'), fixtureScript);
  const fixtureCode = String.raw`
using System;
using System.IO;
using System.Reflection;
class NpmFixture {
  static int Main(string[] args) {
    string mode = Environment.GetEnvironmentVariable("FixtureCase");
    string version = Environment.GetEnvironmentVariable("FixtureVersion");
    string log = Environment.GetEnvironmentVariable("FixtureLog");
    File.AppendAllText(log, String.Join("|", args) + Environment.NewLine);
    if (args.Length > 0 && args[0] == "--version") {
      Console.WriteLine(mode == "wrong-version" ? "0.0.1" : version);
      return mode == "version-fails" ? 9 : 0;
    }
    if (args.Length > 0 && args[0] == "view") {
      if (mode == "bad-json") { Console.WriteLine("this is not JSON"); return 0; }
      if (mode == "bad-version") { Console.WriteLine("\"9.2.0; run something else\""); return 0; }
      Console.WriteLine("\"" + version + "\"");
      return mode == "lookup-fails" ? 7 : 0;
    }
    if (args.Length > 0 && args[0] == "install") {
      Console.WriteLine("added 3 packages in 20s");
      if (mode == "install-fails") return 42;
      if (mode == "missing-launcher") return 0;
      int index = Array.IndexOf(args, "--prefix");
      if (index < 0 || index + 1 >= args.Length) return 23;
      string prefix = args[index + 1];
      Directory.CreateDirectory(prefix);
      File.Copy(Assembly.GetExecutingAssembly().Location, Path.Combine(prefix, "opencode-fixture.exe"), true);
      File.WriteAllText(Path.Combine(prefix, "opencode.cmd"), "@\"%~dp0opencode-fixture.exe\" %*\r\n");
      File.WriteAllText(Path.Combine(prefix, "installed-version.txt"), version);
      return 0;
    }
    return 31;
  }
}
`;
  fs.writeFileSync(path.join(artifact, 'npm-fixture.cs'), fixtureCode);
  fs.writeFileSync(path.join(artifact, 'compile.ps1'), String.raw`
param($Source, $Destination)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition ([IO.File]::ReadAllText($Source)) -OutputAssembly $Destination -OutputType ConsoleApplication
`);
  const compiled = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(artifact, 'compile.ps1'), path.join(artifact, 'npm-fixture.cs'), path.join(artifact, 'npm-fixture.exe')], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
  fs.writeFileSync(path.join(artifact, 'npm.cmd'), '@"%~dp0npm-fixture.exe" %*\r\n');
  const runner = String.raw`
param($Case, $FixtureLocal, $InstallScript, $FakeNpm, $Version, $Log)
$ErrorActionPreference = 'Stop'
$env:FixtureCase = $Case
$env:FixtureVersion = $Version
$env:FixtureLog = $Log
$global:FixtureMachinePath = 'C:\MachineExisting'
$global:FixtureUserPath = if ($Case -eq 'empty-path') { $null } else { 'C:\Existing;C:\Keep' }
if ($Case -eq 'already-path') { $global:FixtureUserPath += ';' + (Join-Path $FixtureLocal 'npm') + '\' }
function Get-Command($Name, $CommandType, $ErrorAction) {
  if ($Name -ne 'npm.cmd' -or $CommandType -ne 'Application') { throw 'Installer must resolve the Windows npm.cmd application' }
  if ($Case -ne 'missing-npm') { return @{ Source = $FakeNpm } }
}
function Set-FixtureUserPath($Value) {
  $global:FixtureUserPath = $Value
  [IO.File]::WriteAllText((Join-Path $FixtureLocal 'path.txt'), $Value)
}
New-Item -ItemType Directory -Force -Path $FixtureLocal | Out-Null
& $InstallScript
exit $LASTEXITCODE
`;
  fs.writeFileSync(path.join(artifact, 'runner.ps1'), runner);
  function run(name, expected, folder = path.join(artifact, 'user space \u017d ' + name), version = '9.8.7') {
    const log = path.join(artifact, name + '.calls');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(artifact, 'runner.ps1'), name, folder, path.join(artifact, 'install.ps1'), path.join(artifact, 'npm.cmd'), version, log], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    fs.writeFileSync(path.join(artifact, name + '.log'), result.stdout + result.stderr);
    assert.equal(result.status, expected ? 0 : 1, name + ': ' + result.stdout + result.stderr);
    assert(result.stdout.includes(`[SpaleStudio:install:fixture-token:${expected ? 'done' : 'failed'}]`), result.stdout + result.stderr);
    assert(!result.stdout.includes(`[SpaleStudio:install:fixture-token:${expected ? 'failed' : 'done'}]`), 'must report only one outcome');
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split(/\r?\n/) : [];
    if (name === 'missing-npm') {
      assert.equal(calls.length, 0, 'missing npm must fail without trying a shell fallback');
    } else {
      assert.equal(calls[0], 'view|opencode-ai@latest|version|--json|--prefer-online|--prefer-offline=false|--offline=false|--registry=https://registry.npmjs.org', 'resolve latest release at each click');
    }
    if (['missing-npm', 'lookup-fails', 'bad-json', 'bad-version'].includes(name)) {
      assert(calls.every(call => !call.startsWith('install|')), 'failed lookup must not run an install');
    } else {
      const installCall = calls.find(call => call.startsWith('install|'));
      assert(installCall.includes('|--prefix|' + path.join(folder, 'npm') + '|'), 'use a per-user prefix, preserving spaces and Unicode');
      assert(installCall.includes('|opencode-ai@' + version + '|'), 'install exactly the freshly resolved version');
      assert(installCall.includes('|--include=optional|'));
      assert(installCall.includes('|--prefer-online|--prefer-offline=false|--offline=false|--registry=https://registry.npmjs.org|'));
      assert(installCall.includes('|--ignore-scripts=false|--foreground-scripts|'));
    }
    if (expected) {
      assert.equal(calls[calls.length - 1], '--version', 'verify the installed launcher before success');
      assert.equal(fs.readFileSync(path.join(folder, 'npm/installed-version.txt'), 'utf8'), version);
      if (name === 'already-path') {
        assert(!fs.existsSync(path.join(folder, 'path.txt')), 'do not duplicate an existing PATH entry');
      } else {
        const savedPath = fs.readFileSync(path.join(folder, 'path.txt'), 'utf8');
        assert.equal(savedPath, (name === 'empty-path' ? '' : String.raw`C:\Existing;C:\Keep;`) + path.join(folder, 'npm'));
      }
    } else {
      assert(!fs.existsSync(path.join(folder, 'path.txt')), 'failure must not modify user PATH');
    }
    console.log('ok  OpenCode PowerShell ' + name);
    return folder;
  }
  const installed = run('install', true);
  run('upgrade', true, installed, '9.9.0');
  run('prerelease', true, undefined, '10.0.0-rc.2');
  for (const name of ['empty-path', 'already-path']) run(name, true);
  for (const name of ['missing-npm', 'lookup-fails', 'bad-json', 'bad-version', 'install-fails', 'missing-launcher', 'wrong-version', 'version-fails']) run(name, false);
}

function checkPosix(npm, clis) {
  const shell = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\sh.exe' : '/bin/sh';
  if (!fs.existsSync(shell)) throw Error('A POSIX shell is required for npm installer fixture checks');
  const artifact = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'spale-npm-posix-'));
  const bin = path.join(artifact, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'npm'), String.raw`#!/bin/sh
printf '%s\n' "$*" >> "$FixtureLog"
case "$1" in
  view)
    [ "$FixtureCase" != lookup-fails ] || exit 2
    [ "$FixtureCase" != bad-version ] || { printf '1.2.3;bad\n'; exit 0; }
    printf '%s\n' "$FixtureVersion" ;;
  install)
    [ "$FixtureCase" != install-fails ] || exit 3
    printf '#!/bin/sh\nprintf "cli %%s\\n" "$FixtureVersion"\n' > "$FixtureBin/$FixtureCli"
    [ "$FixtureCase" != wrong-version ] || printf '#!/bin/sh\nprintf "cli 0.0.1\\n"\n' > "$FixtureBin/$FixtureCli"
    chmod +x "$FixtureBin/$FixtureCli" ;;
  *) exit 4 ;;
esac
`, { mode: 0o755 });
  const utilityPath = process.platform === 'win32' ? 'C:\\Program Files\\Git\\usr\\bin' : '/usr/bin:/bin';
  function run(cli, scenario, success) {
    const log = path.join(artifact, `${cli.id}-${scenario}.calls`), version = '7.8.9-rc.2';
    const script = npm.npmPosixInstallScript(cli, 'posix-fixture', cli.id === 'opencode');
    assert(!script.includes('[SpaleStudio:install:posix-fixture:done]'), 'shell echo must not mimic successful completion');
    const result = spawnSync(shell, ['-c', npm.npmPosixInstallCommand(cli, 'posix-fixture', cli.id === 'opencode')], {
      encoding: 'utf8', windowsHide: true, timeout: 30000,
      env: { ...process.env, PATH: bin + path.delimiter + utilityPath, FixtureBin: bin.replaceAll('\\', '/'), FixtureLog: log.replaceAll('\\', '/'), FixtureCli: cli.bin, FixtureVersion: version, FixtureCase: scenario },
    });
    assert.equal(result.status, success ? 0 : 1, cli.id + ' ' + scenario + ': ' + result.stdout + result.stderr);
    assert(result.stdout.includes(`[SpaleStudio:install:posix-fixture:${success ? 'done' : 'failed'}]`));
    const calls = fs.readFileSync(log, 'utf8');
    assert(calls.includes('view ' + npm.npmCliPackage(cli) + '@latest version --prefer-online --prefer-offline=false --offline=false'));
    if (['lookup-fails', 'bad-version'].includes(scenario)) assert(!calls.includes('install '), 'invalid lookup must not modify an installation');
    else assert(calls.includes('install --global ' + npm.npmCliPackage(cli) + '@' + version + ' --prefer-online'));
  }
  for (const cli of clis) run(cli, 'success', true);
  for (const scenario of ['lookup-fails', 'bad-version', 'install-fails', 'wrong-version']) run(clis[0], scenario, false);
  console.log('ok  POSIX npm: all providers, exact fresh pin, prefixed version, lookup/install/version failures and completion marker isolation');
}

async function main() {
  const install = load('src/renderer/lib/opencode-install.ts');
  const script = install.opencodeInstallScript('fixture-token');
  const command = install.opencodeInstallCommand('fixture-token');
  assert.equal(Buffer.from(command.split(' -EncodedCommand ')[1], 'base64').toString('utf16le'), script);
  assert.throws(() => install.opencodeInstallScript("bad'; exit"));
  checkStore();
  await checkDispatch(install);
  await checkDispatch(load('src/renderer/lib/antigravity-install.ts'), 'antigravity');
  const npm = load('src/renderer/lib/npm-agent-install.ts');
  const { AGENT_CLIS } = load('src/shared/agent-clis.ts', { require: id => {
    assert.equal(id, './provider-resource-adapters.json'); return { default: require('../src/shared/provider-resource-adapters.json') };
  } });
  const npmClis = AGENT_CLIS.filter(cli => /^npm /.test(cli.installCmd || ''));
  assert.equal(npmClis.length, 8, 'cover every npm-backed provider in the current catalogue');
  for (const cli of npmClis) {
    const packageName = npm.npmCliPackage(cli); assert(packageName, cli.id);
    const generated = npm.npmAgentInstallScript(cli, 'fixture-token');
    assert(generated.includes('view ' + packageName + '@latest version --json --prefer-online'), cli.id);
    assert(generated.includes("('" + packageName + "@' + $latest)"), cli.id);
    assert(generated.includes("'" + cli.bin + ".cmd'"), cli.id);
    assert.equal(Buffer.from(npm.npmAgentInstallCommand(cli, 'fixture-token').split(' -EncodedCommand ')[1], 'base64').toString('utf16le'), generated);
    if (cli.id !== 'opencode') await checkDispatch(npm, cli.id, cli);
    for (const platform of ['Linux x86_64', 'MacIntel']) await checkDispatch(npm, cli.id, cli, platform);
  }
  for (const cli of AGENT_CLIS.filter(cli => !/^npm /.test(cli.installCmd || ''))) assert.equal(npm.npmCliPackage(cli), undefined);
  assert.throws(() => npm.npmAgentInstallScript({name: 'Bad', bin: 'x;bad', installCmd: 'npm i -g example'}, 'token'));
  assert.throws(() => npm.npmAgentInstallScript({name: 'Bad', bin: 'x', installCmd: 'npm i -g example;bad'}, 'token'));
  checkPosix(npm, npmClis);
  checkPowerShell(script);
  console.log('OpenCode checks passed; npm payloads, native IPC and user PATH are fixtures.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
