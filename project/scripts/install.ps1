[CmdletBinding()]
param(
    [switch]$Run
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$MinimumNodeMajor = 24
$MinimumRust = [version]'1.89.0'
$script:Missing = @()

function Write-Found([string]$Name, [string]$Detail) {
    Write-Host ("[有]   {0}  {1}" -f $Name, $Detail)
}

function Add-Missing([string]$Name, [string]$Detail, [string]$Url) {
    $script:Missing += [pscustomobject]@{ Name = $Name; Detail = $Detail; Url = $Url }
    Write-Host ("[缺少] {0}  {1}" -f $Name, $Detail)
}

function Find-Tool([string]$Name) {
    $found = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $found) { return $null }
    return $found.Source
}

function Read-RegistryValue([string]$Path, [string]$Name) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $item = Get-ItemProperty -LiteralPath $Path -ErrorAction SilentlyContinue
    if ($null -eq $item) { return $null }
    if ($item.PSObject.Properties.Name -notcontains $Name) { return $null }
    return $item.$Name
}

function Test-Windows {
    $os = [Environment]::OSVersion
    if ($os.Platform -ne [PlatformID]::Win32NT -or $os.Version.Major -lt 10) {
        Write-Host '本项目只支持 Windows 10 或更高版本。'
        exit 1
    }
    if (-not [Environment]::Is64BitOperatingSystem) {
        Write-Host '本项目只支持 64 位 Windows。'
        exit 1
    }
    Write-Found 'Windows' $os.Version.ToString()
}

function Test-Node {
    $url = 'https://nodejs.org/zh-cn/download'
    $node = Find-Tool 'node.exe'
    if ($null -eq $node) {
        Add-Missing 'Node.js' ("需要 {0} 或更高版本" -f $MinimumNodeMajor) $url
    } else {
        $text = (& $node '--version' | Out-String).Trim()
        $major = 0
        if ($text -match '^v(\d+)\.') { $major = [int]$Matches[1] }
        if ($major -lt $MinimumNodeMajor) {
            Add-Missing 'Node.js' ("当前 {0}，需要 {1} 或更高版本" -f $text, $MinimumNodeMajor) $url
        } else {
            Write-Found 'Node.js' $text
        }
    }
    $npm = Find-Tool 'npm.cmd'
    if ($null -eq $npm) {
        Add-Missing 'npm' '随 Node.js 一起安装' $url
    } else {
        Write-Found 'npm' ((& $npm '--version' | Out-String).Trim())
    }
}

function Test-Rust {
    $url = 'https://www.rust-lang.org/zh-CN/tools/install'
    $cargo = Find-Tool 'cargo.exe'
    if ($null -eq $cargo) {
        Add-Missing 'cargo' '需要 Rust stable（MSVC 工具链）' $url
    } else {
        Write-Found 'cargo' ((& $cargo '--version' | Out-String).Trim())
    }
    $rustc = Find-Tool 'rustc.exe'
    if ($null -eq $rustc) {
        Add-Missing 'rustc' '需要 Rust stable（MSVC 工具链）' $url
        return
    }
    $lines = @(& $rustc '-vV')
    $hostLine = $lines | Where-Object { $_ -like 'host:*' } | Select-Object -First 1
    $target = ''
    if ($null -ne $hostLine) { $target = ($hostLine -replace '^host:\s*', '').Trim() }
    $current = [version]'0.0.0'
    if ([string]$lines[0] -match '^rustc (\d+\.\d+\.\d+)') { $current = [version]$Matches[1] }
    if ($current -lt $MinimumRust) {
        Add-Missing 'rustc' ("当前 {0}，需要 {1} 或更高版本" -f $current, $MinimumRust) $url
    } elseif ($target -notlike '*-pc-windows-msvc') {
        Add-Missing 'rustc（MSVC）' ("当前工具链 {0}，需要 *-pc-windows-msvc" -f $target) $url
    } else {
        Write-Found 'rustc' ("{0}  {1}" -f ([string]$lines[0]).Trim(), $target)
    }
}

function Test-Git {
    $git = Find-Tool 'git.exe'
    if ($null -eq $git) {
        Add-Missing 'Git' '' 'https://git-scm.com/download/win'
    } else {
        Write-Found 'Git' ((& $git '--version' | Out-String).Trim())
    }
}

function Test-WebView2 {
    $client = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $paths = @(
        "Registry::HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\$client",
        "Registry::HKEY_LOCAL_MACHINE\SOFTWARE\$client",
        "Registry::HKEY_CURRENT_USER\SOFTWARE\$client"
    )
    foreach ($path in $paths) {
        $version = Read-RegistryValue $path 'pv'
        if ($version -and $version -ne '0.0.0.0') {
            Write-Found 'WebView2 运行时' $version
            return
        }
    }
    Add-Missing 'WebView2 运行时' '' 'https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/'
}

function Test-BuildTools {
    $url = 'https://visualstudio.microsoft.com/zh-hans/visual-cpp-build-tools/'
    $programFiles = ${env:ProgramFiles(x86)}
    if (-not $programFiles) { $programFiles = $env:ProgramFiles }
    $vswhere = Join-Path $programFiles 'Microsoft Visual Studio\Installer\vswhere.exe'
    $linker = $null
    if (Test-Path -LiteralPath $vswhere) {
        $roots = @(& $vswhere '-products' '*' '-requires' 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64' '-property' 'installationPath')
        foreach ($root in $roots) {
            if (-not $root) { continue }
            $pattern = Join-Path $root 'VC\Tools\MSVC\*\bin\Hostx64\x64\link.exe'
            $linker = Get-Item -Path $pattern -ErrorAction SilentlyContinue | Select-Object -Last 1
            if ($linker) { break }
        }
    }
    if ($linker) {
        Write-Found 'MSVC 链接器' $linker.FullName
    } else {
        Add-Missing 'MSVC 链接器' '需要 Visual Studio Build Tools 的“使用 C++ 的桌面开发”工作负载' $url
    }

    $kits = Read-RegistryValue 'Registry::HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows Kits\Installed Roots' 'KitsRoot10'
    if (-not $kits) {
        $kits = Read-RegistryValue 'Registry::HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows Kits\Installed Roots' 'KitsRoot10'
    }
    $library = $null
    if ($kits) {
        $library = Get-Item -Path (Join-Path $kits 'Lib\*\um\x64\kernel32.lib') -ErrorAction SilentlyContinue | Select-Object -Last 1
    }
    if ($library) {
        Write-Found 'Windows SDK' $library.FullName
    } else {
        Add-Missing 'Windows SDK' '在 Visual Studio Build Tools 的 C++ 工作负载中勾选' $url
    }
}

function Invoke-Npm([string[]]$Arguments) {
    $npm = Find-Tool 'npm.cmd'
    Write-Host ''
    Write-Host ("运行：npm {0}" -f ($Arguments -join ' '))
    & $npm @Arguments
    if ($LASTEXITCODE -ne 0) {
        Write-Host ("失败：npm {0}，退出码 {1}" -f ($Arguments -join ' '), $LASTEXITCODE)
        exit $LASTEXITCODE
    }
}

Write-Host '检查依赖'
Test-Windows
Test-Node
Test-Rust
Test-Git
Test-WebView2
Test-BuildTools

if ($script:Missing.Count -gt 0) {
    Write-Host ''
    Write-Host '缺少以下项目。请从官方页面安装后重新运行本脚本。本脚本不安装系统软件。'
    foreach ($item in $script:Missing) {
        Write-Host ("  {0}  {1}" -f $item.Name, $item.Detail)
        Write-Host ("    {0}" -f $item.Url)
    }
    exit 1
}

if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot 'package.json'))) {
    Write-Host ("没有找到 package.json：{0}" -f $ProjectRoot)
    exit 1
}

Push-Location -LiteralPath $ProjectRoot
try {
    Invoke-Npm @('ci')
    Invoke-Npm @('run', 'build:desktop')

    $targetRoot = Join-Path $ProjectRoot 'src-tauri\target'
    if ($env:CARGO_TARGET_DIR) {
        if ([System.IO.Path]::IsPathRooted($env:CARGO_TARGET_DIR)) {
            $targetRoot = $env:CARGO_TARGET_DIR
        } else {
            $targetRoot = Join-Path $ProjectRoot $env:CARGO_TARGET_DIR
        }
    }
    $exe = Join-Path $targetRoot 'release\spale-shell.exe'
    if (-not (Test-Path -LiteralPath $exe)) {
        Write-Host ("构建结束，但没有找到：{0}" -f $exe)
        exit 1
    }
} finally {
    Pop-Location
}

Write-Host ''
Write-Host ("构建完成：{0}" -f $exe)
if ($Run) {
    Write-Host '启动程序'
    Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe)
} else {
    Write-Host '未启动程序。使用 -Run 参数可在构建后启动。'
}
