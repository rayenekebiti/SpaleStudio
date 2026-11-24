import type { AgentCli } from '../../shared/agent-clis';

export function npmCliPackage(cli: Pick<AgentCli, 'installCmd'>): string | undefined {
  return /^npm (?:i|install) -g ((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@latest)?$/.exec(cli.installCmd?.trim() || '')?.[1];
}
export function npmAgentInstallScript(cli: Pick<AgentCli, 'name' | 'bin' | 'installCmd'>, token: string, requireScripts = false): string {
  const packageName = npmCliPackage(cli);
  if (!packageName || !/^[a-zA-Z0-9-]+$/.test(token) || !/^[a-zA-Z0-9-]+$/.test(cli.bin)) throw new Error('Invalid npm installer request');
  const label = cli.name.replaceAll("'", "''").replace(/[\r\n]/g, ' '), bin = cli.bin;
  const scriptFlags = requireScripts ? '--ignore-scripts=false --foreground-scripts' : '--foreground-scripts';
  return String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  # Use the Windows shim even when the user's default shell is WSL or their
  # execution policy blocks npm.ps1. Include freshly installed Node on PATH.
  $env:Path = $env:Path + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  $npmCommand = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue
  if (-not $npmCommand) { throw 'Node.js with npm is required. Install Node.js, then retry ${label}.' }
  $npm = $npmCommand.Source
  Write-Output 'Resolving latest ${label} release'
  $release = & $npm view ${packageName}@latest version --json --prefer-online --prefer-offline=false --offline=false --registry=https://registry.npmjs.org
  if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the latest ${label} version from npm.' }
  $latest = ($release -join [Environment]::NewLine) | ConvertFrom-Json
  if ($latest -isnot [string] -or $latest -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$') { throw 'npm returned an invalid ${label} version.' }
  # A per-user prefix works without administrator access and is also searched
  # by Studio's native CLI resolver before this process sees the new PATH.
  $prefix = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'npm'
  Write-Output ('Downloading ${label} ' + $latest)
  & $npm install --global --prefix $prefix ('${packageName}@' + $latest) --prefer-online --prefer-offline=false --offline=false --registry=https://registry.npmjs.org --include=optional ${scriptFlags} --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'npm could not finish installing ${label}. See the output above.' }
  Write-Output 'Writing files and verifying ${label}'
  $launcher = Join-Path $prefix '${bin}.cmd'
  if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) { throw 'npm finished without creating the ${label} launcher.' }
  $version = & $launcher --version
  if ($LASTEXITCODE -ne 0 -or ($version -join ' ') -notmatch ('(?<![0-9A-Za-z.+-])' + [regex]::Escape($latest) + '(?![0-9A-Za-z.+-])')) { throw 'The installed ${label} could not report the expected version.' }
  $userPath = [string][Environment]::GetEnvironmentVariable('Path', 'User')
  $present = @($userPath -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_).Trim().TrimEnd('\') -ieq $prefix.TrimEnd('\') }).Count -gt 0
  if (-not $present) { [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ';' + $prefix).TrimStart(';')), 'User') }
  Write-Output ('${label} ' + $latest + ' is ready')
  Write-Output '[SpaleStudio:install:${token}:done]'
} catch {
  Write-Output ('${label} install failed: ' + $_.Exception.Message)
  Write-Output '[SpaleStudio:install:${token}:failed]'
  exit 1
}
`.trim();
}

export function npmAgentInstallCommand(cli: Pick<AgentCli, 'name' | 'bin' | 'installCmd'>, token: string, requireScripts = false): string {
  const script = npmAgentInstallScript(cli, token, requireScripts);
  const utf16 = Array.from(script, c => String.fromCharCode(c.charCodeAt(0) & 255, c.charCodeAt(0) >>> 8)).join('');
  return 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' + btoa(utf16);
}

const shellQuote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
export function npmPosixInstallScript(cli: Pick<AgentCli, 'name' | 'bin' | 'installCmd'>, token: string, requireScripts = false): string {
  const packageName = npmCliPackage(cli);
  if (!packageName || !/^[a-zA-Z0-9-]+$/.test(token) || !/^[a-zA-Z0-9-]+$/.test(cli.bin)) throw new Error('Invalid npm installer request');
  return String.raw`
fail() { printf '%s\n' "$1"; printf '[%s:install:%s:failed]\n' SpaleStudio ${shellQuote(token)}; exit 1; }
command -v npm >/dev/null 2>&1 || fail 'Node.js with npm is required.'
latest=$(npm view ${shellQuote(packageName + '@latest')} version --prefer-online --prefer-offline=false --offline=false --registry=https://registry.npmjs.org) || fail 'Could not resolve the latest version from npm.'
printf '%s\n' "$latest" | LC_ALL=C grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$' || fail 'npm returned an invalid version.'
npm install --global "${packageName}@$latest" --prefer-online --prefer-offline=false --offline=false --registry=https://registry.npmjs.org --include=optional ${requireScripts ? '--ignore-scripts=false ' : ''}--foreground-scripts --no-audit --no-fund || fail 'npm could not finish installing. See the output above.'
launcher=$(command -v ${shellQuote(cli.bin)}) || fail 'npm finished without creating the launcher on PATH.'
actual=$("$launcher" --version) || fail 'The installed CLI could not report its version.'
reported=$(printf '%s\n' "$actual" | LC_ALL=C grep -Eo '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?' | head -n 1)
[ "$reported" = "$latest" ] || fail 'The installed CLI did not report the expected version.'
printf '[%s:install:%s:done]\n' SpaleStudio ${shellQuote(token)}
`.trim();
}
export function npmPosixInstallCommand(cli: Pick<AgentCli, 'name' | 'bin' | 'installCmd'>, token: string, requireScripts = false): string {
  return 'sh -c ' + shellQuote(npmPosixInstallScript(cli, token, requireScripts));
}
