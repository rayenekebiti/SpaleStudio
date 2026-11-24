
export function antigravityInstallScript(token: string): string {
  if (!/^[a-zA-Z0-9-]+$/.test(token)) throw new Error('Invalid install token');
  return String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$stage = $null
$backup = $null
$replaced = $false
$created = $false
# Windows curl uses the current system TLS stack. Windows PowerShell 5.1's
# legacy HTTP client can fail the same HTTPS endpoint even when curl succeeds.
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
if (-not $curl -or -not (Test-Path -LiteralPath $curl)) { $curl = $null }
function Get-AntigravityRelease($Uri) {
  if (-not $curl) { return Invoke-RestMethod -Uri $Uri -Headers @{ 'Cache-Control' = 'no-cache' } -TimeoutSec 60 }
  $body = & $curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 60 --retry 2 --header 'Cache-Control: no-cache' $Uri
  if ($LASTEXITCODE -ne 0) { throw ('Could not fetch Antigravity release (curl exit ' + $LASTEXITCODE + ').') }
  return ($body -join [Environment]::NewLine) | ConvertFrom-Json
}
function Get-AntigravityBinary($Uri, $OutFile) {
  if (-not $curl) { Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $OutFile -TimeoutSec 300; return }
  & $curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 300 --retry 2 --output $OutFile $Uri
  if ($LASTEXITCODE -ne 0) { throw ('Could not download Antigravity (curl exit ' + $LASTEXITCODE + ').') }
}
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  $platform = switch ($arch) { 'AMD64' { 'windows_amd64' } 'ARM64' { 'windows_arm64' } default { throw 'Antigravity requires Windows x64 or ARM64.' } }
  Write-Output 'Resolving latest Antigravity release'
  $manifest = Get-AntigravityRelease ('https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/' + $platform + '.json')
  if (-not $manifest.version -or $manifest.sha512 -notmatch '^[a-fA-F0-9]{128}$') { throw 'Invalid Antigravity release manifest.' }
  $url = [Uri]$manifest.url
  if ($url.Scheme -ne 'https' -or $url.Host -ne 'storage.googleapis.com' -or -not $url.AbsolutePath.StartsWith('/antigravity-public/antigravity-cli/')) { throw 'Unexpected Antigravity download URL.' }
  $dir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'agy\bin'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $exe = Join-Path $dir 'agy.exe'
  $stage = Join-Path $dir 'agy-${token}.exe'
  $backup = Join-Path $dir 'agy-${token}.previous'
  Write-Output ('Downloading Antigravity ' + $manifest.version)
  Get-AntigravityBinary $url.AbsoluteUri $stage
  if ((Get-FileHash -LiteralPath $stage -Algorithm SHA512).Hash -ne $manifest.sha512) { throw 'Antigravity checksum verification failed.' }
  $version = & $stage --version 2>&1
  if ($LASTEXITCODE -ne 0 -or ($version -join ' ') -notmatch ('(?<![0-9.])' + [regex]::Escape([string]$manifest.version) + '(?![0-9.])')) { throw 'The downloaded Antigravity version could not be verified.' }
  Write-Output 'Writing files and configuring PATH'
  if (Test-Path -LiteralPath $exe) { [IO.File]::Replace($stage, $exe, $backup); $replaced = $true } else { [IO.File]::Move($stage, $exe); $created = $true }
  & $exe install --skip-aliases --skip-path
  if ($LASTEXITCODE -ne 0) { throw 'Antigravity environment setup failed.' }
  $userPath = [string][Environment]::GetEnvironmentVariable('Path', 'User')
  $present = @($userPath -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_).Trim().TrimEnd('\') -ieq $dir.TrimEnd('\') }).Count -gt 0
  if (-not $present) { [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ';' + $dir).TrimStart(';')), 'User') }
  $env:Path = $dir + ';' + $env:Path
  $replaced = $false
  $created = $false
  Write-Output '[SpaleStudio:install:${token}:done]'
} catch {
  $failure = $_.Exception.Message
  if ($replaced -and (Test-Path -LiteralPath $backup)) {
    try { [IO.File]::Replace($backup, $exe, $stage) } catch { Write-Output ('Could not restore previous binary: ' + $_.Exception.Message) }
  } elseif ($created -and (Test-Path -LiteralPath $exe)) {
    # A failed first install must not look available on the next probe. Remove
    # only our verified download; another installer may have replaced it.
    try {
      if ((Get-FileHash -LiteralPath $exe -Algorithm SHA512).Hash -eq $manifest.sha512) { Remove-Item -LiteralPath $exe -Force }
      else { Write-Output 'The installed binary changed; leaving it untouched.' }
    } catch { Write-Output ('Could not remove failed install binary: ' + $_.Exception.Message) }
  }
  Write-Output ('Antigravity install failed: ' + $failure)
  Write-Output '[SpaleStudio:install:${token}:failed]'
  exit 1
} finally {
  if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue }
  if ($backup -and (Test-Path -LiteralPath $backup) -and -not $replaced) { Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }
}
`.trim();
}

export function antigravityInstallCommand(token: string): string {
  const script = antigravityInstallScript(token);
  const utf16 = Array.from(script, c => String.fromCharCode(c.charCodeAt(0) & 255, c.charCodeAt(0) >>> 8)).join('');
  return 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' + btoa(utf16);
}
