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
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports, console, btoa, ...globals }, { filename: file });
  return exports;
}
const install = load('src/renderer/lib/antigravity-install.ts');
const script = install.antigravityInstallScript('fixture-token');
const cmd = install.antigravityInstallCommand('fixture-token');
assert.equal(Buffer.from(cmd.split(' -EncodedCommand ')[1], 'base64').toString('utf16le'), script);
assert.throws(() => install.antigravityInstallScript("bad'; exit"));
assert(!script.includes('1.2.0'));
const artifact = path.join(root, 'artifacts', 'antigravity-install-check', String(Date.now()));
fs.mkdirSync(artifact, { recursive: true });
const fixtureScript = script
  .replace("$curl = Join-Path $env:SystemRoot 'System32\\curl.exe'", "$curl = Join-Path $FixtureLocal 'fixture-curl.exe'")
  .replace("[Environment]::GetFolderPath('LocalApplicationData')", '$FixtureLocal')
  .replace("[string][Environment]::GetEnvironmentVariable('Path', 'User')", '[string]$global:FixtureUserPath')
  .replace("[Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ';' + $dir).TrimStart(';')), 'User')", "(Set-FixtureUserPath (($userPath.TrimEnd(';') + ';' + $dir).TrimStart(';')))");
assert(!fixtureScript.includes('SetEnvironmentVariable'));
fs.writeFileSync(path.join(artifact, 'install.ps1'), fixtureScript);
const runner = String.raw`
param($Case, $FixtureLocal, $InstallScript)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $FixtureLocal | Out-Null
$FixturePayload = Join-Path $FixtureLocal 'new.exe'
$version = if ($Case -in @('upgrade', 'retry-upgrade')) { '9.9.0' } else { '9.8.0' }
$setupExit = if ($Case -in @('setup-fails', 'fresh-setup-fails')) { 3 } else { 0 }
$code = 'using System; class FakeAgy { static int Main(string[] a) { if(a.Length > 0 && a[0] == "--version") { Console.WriteLine("agy ' + $version + '"); return 0; } return ' + $setupExit + '; } }'
Add-Type -TypeDefinition $code -OutputAssembly $FixturePayload -OutputType ConsoleApplication
if ($Case -like 'curl-*') {
  $curlManifest = @{ version = $version; sha512 = (Get-FileHash -LiteralPath $FixturePayload -Algorithm SHA512).Hash; url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/latest/agy.exe' } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText((Join-Path $FixtureLocal 'curl-manifest.json'), $curlManifest)
  [IO.File]::WriteAllText((Join-Path $FixtureLocal 'curl-case.txt'), $Case)
  $curlCode = 'using System; using System.IO; class FixtureCurl { static int Main(string[] a) { string d=AppDomain.CurrentDomain.BaseDirectory; string c=File.ReadAllText(Path.Combine(d,"curl-case.txt")); string joined=String.Join(" ",a); if(!joined.Contains("--fail") || !joined.Contains("--proto =https") || !joined.Contains("--proto-redir =https")) return 90; int i=Array.IndexOf(a,"--output"); if(i>=0) { if(c=="curl-download-fails") return 22; File.Copy(Path.Combine(d,"new.exe"),a[i+1],true); return 0; } if(c=="curl-manifest-fails") return 35; if(!joined.Contains("Cache-Control: no-cache")) return 91; Console.WriteLine(File.ReadAllText(Path.Combine(d,"curl-manifest.json"))); return 0; } }'
  Add-Type -TypeDefinition $curlCode -OutputAssembly (Join-Path $FixtureLocal 'fixture-curl.exe') -OutputType ConsoleApplication
}

$env:PROCESSOR_ARCHITECTURE = if ($Case -eq 'arm64') { 'ARM64' } else { 'AMD64' }
$env:PROCESSOR_ARCHITEW6432 = ''
$global:FixtureUserPath = if ($Case -eq 'empty-path') { $null } else { 'C:\Existing;C:\Keep' }
if ($Case -eq 'already-path') { $global:FixtureUserPath += ';' + (Join-Path $FixtureLocal 'agy\bin') }
function Set-FixtureUserPath($Value) {
  if ($Case -eq 'changed-binary') {
    [IO.File]::WriteAllText((Join-Path $FixtureLocal 'agy\bin\agy.exe'), 'another installer owns this binary')
    throw 'Fixture PATH failure after another installer replaced the binary'
  }
  if ($Case -eq 'path-fails') { throw 'Fixture PATH update failure' }
  $global:FixtureUserPath = $Value
  [IO.File]::WriteAllText((Join-Path $FixtureLocal 'path.txt'), $Value)
}
function Invoke-RestMethod($Uri, $Headers, $TimeoutSec) {
  if ($Case -eq 'arm64' -and -not $Uri.EndsWith('/windows_arm64.json')) { throw 'Wrong architecture' }
  if ($Headers['Cache-Control'] -ne 'no-cache') { throw 'Manifest must be fresh' }
  [IO.File]::AppendAllText((Join-Path $FixtureLocal 'manifest.txt'), $Uri + [Environment]::NewLine)
  $hash = (Get-FileHash -LiteralPath $FixturePayload -Algorithm SHA512).Hash
  if ($Case -eq 'bad-hash') { $hash = '0' * 128 }
  $url = if ($Case -eq 'bad-url') { 'https://example.com/evil.exe' } else { 'https://storage.googleapis.com/antigravity-public/antigravity-cli/latest/agy.exe' }
  return @{ version = $version; sha512 = $hash; url = $url }
}
function Invoke-WebRequest($Uri, $OutFile, [switch]$UseBasicParsing, $TimeoutSec) {
  if ($Case -eq 'download-fails') { throw 'Fixture download failure' }
  Copy-Item -LiteralPath $FixturePayload -Destination $OutFile
}
& $InstallScript
exit $LASTEXITCODE
`;
fs.writeFileSync(path.join(artifact, 'runner.ps1'), runner);
const profile = name => path.join(artifact, 'user space ' + name);
function run(name, folder = profile(name)) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(artifact, 'runner.ps1'), name, folder, path.join(artifact, 'install.ps1')], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  fs.writeFileSync(path.join(artifact, name + '.log'), result.stdout + result.stderr);
  const ok = ['install', 'upgrade', 'retry-install', 'retry-upgrade', 'arm64', 'empty-path', 'already-path', 'curl-install'].includes(name);
  assert.equal(result.status, ok ? 0 : 1, result.stdout + result.stderr);
  assert(result.stdout.includes(`[SpaleStudio:install:fixture-token:${ok ? 'done' : 'failed'}]`), result.stdout + result.stderr);
  if (ok) {
    assert(fs.existsSync(path.join(folder, 'agy/bin/agy.exe')));
    if (name !== 'already-path') {
      const userPath = fs.readFileSync(path.join(folder, 'path.txt'), 'utf8');
      assert(userPath.includes(path.join(folder, 'agy/bin')));
      if (name !== 'empty-path') assert(userPath.startsWith(String.raw`C:\Existing;C:\Keep;`));
    } else assert(!fs.existsSync(path.join(folder, 'path.txt')), 'PATH must not duplicate its own entry');
  }
  console.log('ok  PowerShell ' + name);
}
for (const name of ['curl-install', 'curl-manifest-fails', 'curl-download-fails']) run(name);
run('install');
const installed = path.join(profile('install'), 'agy/bin/agy.exe');
const original = fs.readFileSync(installed);
fs.renameSync(path.join(profile('install'), 'new.exe'), path.join(profile('install'), 'old-fixture.exe'));
run('upgrade', profile('install'));
assert(!fs.readFileSync(installed).equals(original), 'upgrade must replace the previous version');
const rollbackDir = profile('setup-fails');
fs.mkdirSync(path.join(rollbackDir, 'agy/bin'), { recursive: true });
fs.copyFileSync(installed, path.join(rollbackDir, 'agy/bin/agy.exe'));
const beforeFailure = fs.readFileSync(installed);
for (const name of ['arm64', 'empty-path', 'already-path', 'bad-hash', 'bad-url', 'download-fails', 'setup-fails']) run(name);
assert(fs.readFileSync(path.join(rollbackDir, 'agy/bin/agy.exe')).equals(beforeFailure), 'failed upgrade must restore the old executable');
console.log('ok  failed upgrade restores the previous executable');
const freshFailureDir = profile('fresh-setup-fails');
run('fresh-setup-fails');
assert(!fs.existsSync(path.join(freshFailureDir, 'agy/bin/agy.exe')), 'failed fresh setup must remove the newly placed executable');
assert(!fs.existsSync(path.join(freshFailureDir, 'path.txt')), 'failed setup must not persist PATH');
assert.deepEqual(fs.readdirSync(path.join(freshFailureDir, 'agy/bin')), [], 'failed fresh setup cleans only its staged files');
fs.renameSync(path.join(freshFailureDir, 'new.exe'), path.join(freshFailureDir, 'failed-fixture.exe'));
run('retry-install', freshFailureDir);
assert.equal(fs.readFileSync(path.join(freshFailureDir, 'manifest.txt'), 'utf8').trim().split(/\r?\n/).length, 2, 'retry must fetch a fresh release manifest');
console.log('ok  failed fresh setup removes its executable and retry succeeds');

const pathFailureDir = profile('path-fails');
fs.mkdirSync(path.join(pathFailureDir, 'agy/bin'), { recursive: true });
fs.writeFileSync(path.join(pathFailureDir, 'agy/bin/keep.txt'), 'unrelated');
run('path-fails');
assert(!fs.existsSync(path.join(pathFailureDir, 'agy/bin/agy.exe')));
assert.equal(fs.readFileSync(path.join(pathFailureDir, 'agy/bin/keep.txt'), 'utf8'), 'unrelated');
run('changed-binary');
assert.equal(fs.readFileSync(path.join(profile('changed-binary'), 'agy/bin/agy.exe'), 'utf8'), 'another installer owns this binary', 'rollback must not delete a different replacement binary');
console.log('ok  fresh rollback preserves unrelated files and another installer replacement');

const restoredVersion = spawnSync(path.join(rollbackDir, 'agy/bin/agy.exe'), ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
assert.equal(restoredVersion.status, 0);
assert.match(restoredVersion.stdout, /agy 9\.9\.0/);
fs.renameSync(path.join(rollbackDir, 'new.exe'), path.join(rollbackDir, 'failed-fixture.exe'));
run('retry-upgrade', rollbackDir);
assert.equal(fs.readFileSync(path.join(rollbackDir, 'manifest.txt'), 'utf8').trim().split(/\r?\n/).length, 2);
assert.deepEqual(fs.readdirSync(path.join(rollbackDir, 'agy/bin')), ['agy.exe'], 'successful retry cleans backup/staging files');
console.log('ok  failed upgrade remains runnable and retries successfully');

let now = 0; let output; let tick;
const terminals = createStore(() => ({ sessions: [{ id: 'test' }], removeSession() {} }));
const { useCliInstallStore } = load('src/renderer/stores/cli-install-store.ts', {
  require: id => id === 'zustand' ? { create: createStore } : { useTerminalStore: terminals },
  window: { spalestudio: { onTerminalData: callback => { output = callback; return () => {}; }, terminalClose() {} } },
  Date: class extends Date { static now() { return now; } },
  setInterval: fn => { tick = fn; return 1; }, clearInterval() {}, setTimeout() { return 1; }, clearTimeout() {},
});
const state = () => useCliInstallStore.getState();
state().beginInstall('antigravity', 'Antigravity', 'test', 'one');
now = 15000; tick(); assert(state().isInstalling('antigravity'), 'silence must not complete installation');
output('test', 'added 3 packages'); assert(state().isInstalling('antigravity'), 'generic output must not complete verified installation');
output('test', '[SpaleStudio:install:old:done]'); assert(state().isInstalling('antigravity'), 'old completion token must not win');
output('test', '[SpaleStudio:install:one:do'); output('test', 'ne]'); assert.equal(state().installs.antigravity.phase, 'done');
state().beginInstall('antigravity', 'Antigravity', 'test', 'two');
output('test', 'npm error code E404\r\n[SpaleStudio:install:two:failed]'); assert.equal(state().installs.antigravity.phase, 'failed');
assert.equal(terminals.getState().sessions.find(x => x.id === 'test').background, undefined, 'a failed install must not reveal its terminal');
assert(state().installs.antigravity.output.includes('npm error code E404'), 'a failed install keeps what the installer printed');
let closed = 0; const removeBefore = terminals.getState().removeSession; terminals.setState({ removeSession() { closed++; } });
state().dismiss('antigravity'); assert.equal(closed, 1, 'dismissing a failed install closes its hidden terminal'); terminals.setState({ removeSession: removeBefore });
state().beginInstall('antigravity', 'Antigravity', 'test', 'three');
terminals.setState({ sessions: [] }); tick(); assert.equal(state().installs.antigravity.phase, 'failed');
console.log('ok  verified completion: silence, stale/split tokens, failure and cancellation');
console.log('Antigravity checks passed; network, downloaded executable and user PATH are fixtures.');
