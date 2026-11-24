use serde_json::{json, Value};
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use std::process::Command;

pub const TAILNET: [&str; 2] = ["100.64.0.0/10", "fd7a:115c:a1e0::/48"];

#[derive(Debug, PartialEq)]
pub(crate) struct CardKind {
    pub id: &'static str,
    pub name: &'static str,
    pub words: &'static [&'static str],
    program: &'static str,
    usual_prefix: u8,
    folder: &'static str,
}

pub(crate) const ORAY: CardKind = CardKind { id: "oray", name: "Oray", words: &["oray", "pgy"], program: "", usual_prefix: 16, folder: "Oray" };

pub(crate) const STARVPN: CardKind = CardKind {
    id: "starvpn", name: "StarVPN", words: &["starvpn", "stars", "星空"],
    program: "(Get-Service 'stars-service') -or (Test-Path -LiteralPath (Join-Path ${env:ProgramFiles(x86)} 'StarVPN')) -or (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'StarVPN'))",
    usual_prefix: 24,
    folder: "StarVPN",
};

const LIVE_RULE: &str = "SpaleStudio Competition Sunshine";
const LIVE_OTHERS: &str = "SpaleStudio Competition Sunshine others";

pub(crate) const CARDS: [&CardKind; 2] = [&ORAY, &STARVPN];

impl CardKind {
    pub fn is(&self, alias: &str, description: &str) -> bool {
        let text = format!("{alias} {description}").to_lowercase();
        self.words.iter().any(|word| text.contains(word))
    }
    pub fn rule(&self) -> String { format!("SpaleStudio Competition SSH {}", self.name) }
    pub fn account_rule(&self) -> String { crate::tailnet_card::card_rule(self.name) }
    pub fn live_rule(&self) -> String { format!("{LIVE_RULE} {}", self.name) }
    pub fn maybe_here(&self) -> bool {
        ["ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(std::env::var_os).any(|root| PathBuf::from(root).join(self.folder).is_dir())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CardNet {
    pub alias: String,
    pub address: Ipv4Addr,
    pub prefix: u8,
    pub near: Vec<Ipv4Addr>,
    pub list: Option<CardList>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CardDevice { pub name: String, pub address: Ipv4Addr, pub os: String, pub online: bool }

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct CardList { pub me: String, pub devices: Vec<CardDevice> }

#[derive(Debug, PartialEq)]
pub(crate) struct Card {
    pub kind: &'static CardKind,
    pub installed: bool,
    pub net: Option<CardNet>,
}

fn given_by_a_network(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    !ip.is_link_local() && (ip.is_private() || (o[0] == 100 && (64..128).contains(&o[1])) || (o[0] == 198 && (18..20).contains(&o[1])))
}

impl CardNet {
    fn mask(&self) -> u32 { u32::MAX << (32 - u32::from(self.prefix)) }
    pub fn network(&self) -> String {
        format!("{}/{}", Ipv4Addr::from(u32::from(self.address) & self.mask()), self.prefix)
    }
    pub fn holds(&self, ip: Ipv4Addr) -> bool {
        u32::from(ip) & self.mask() == u32::from(self.address) & self.mask()
    }
    fn holds_range(&self, text: &str) -> bool {
        let (address, prefix) = text.split_once('/').map_or((text, None), |(a, p)| (a, Some(p)));
        let Ok(ip) = address.parse::<Ipv4Addr>() else { return false };
        self.holds(ip) && prefix.map_or(true, |p| p.parse::<u8>().is_ok_and(|n| n >= self.prefix))
    }
}

const CARD_ROWS: &str = r#"@(foreach ($a in Get-NetAdapter -IncludeHidden) {
  if ("$($a.Name) $($a.InterfaceDescription)" -notmatch '#WORDS#') { continue }
  $ips = @(Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $a.ifIndex | ForEach-Object { [ordered]@{ address = [string]$_.IPAddress; prefix = [int]$_.PrefixLength } })
  $near = @(Get-NetNeighbor -AddressFamily IPv4 -InterfaceIndex $a.ifIndex | Where-Object { @('Reachable','Stale','Delay','Probe') -contains [string]$_.State } | ForEach-Object { [string]$_.IPAddress })
  [ordered]@{ alias = [string]$a.Name; description = [string]$a.InterfaceDescription; up = ([string]$a.Status -eq 'Up'); ips = $ips; near = $near }
}
#PROGRAMS#)"#;

fn card_rows_script() -> String {
    let words: Vec<&str> = CARDS.iter().flat_map(|kind| kind.words.iter().copied()).collect();
    let programs: Vec<String> = CARDS.iter().filter(|kind| !kind.program.is_empty())
        .map(|kind| format!("if ({}) {{ [ordered]@{{ program = '{}' }} }}", kind.program, kind.id)).collect();
    CARD_ROWS.replace("#WORDS#", &words.join("|")).replace("#PROGRAMS#", &programs.join("\n"))
}

fn card_from(kind: &'static CardKind, rows: &[&Value]) -> Card {
    let list = |v: &Value| -> Vec<Value> { match v { Value::Array(a) => a.clone(), Value::Null => Vec::new(), one => vec![one.clone()] } };
    let mut installed = rows.iter().any(|row| row["program"].as_str() == Some(kind.id));
    for row in rows {
        let alias = row["alias"].as_str().unwrap_or("");
        if alias.is_empty() || !kind.is(alias, row["description"].as_str().unwrap_or("")) { continue; }
        installed = true;
        if row["up"] != true { continue; }
        let found = list(&row["ips"]).iter().find_map(|ip| {
            let address: Ipv4Addr = ip["address"].as_str()?.parse().ok()?;
            let prefix = match u8::try_from(ip["prefix"].as_u64()?).ok()? { p @ 8..=30 => p, 31 | 32 => kind.usual_prefix, _ => return None };
            given_by_a_network(address).then_some((address, prefix))
        });
        let Some((address, prefix)) = found else { continue };
        let near = list(&row["near"]).iter().filter_map(|v| v.as_str()?.parse::<Ipv4Addr>().ok()).collect();
        return Card { kind, installed: true, net: Some(CardNet { alias: alias.to_string(), address, prefix, near, list: None }) };
    }
    Card { kind, installed, net: None }
}

fn cards_from(rows: &Value) -> Vec<Card> {
    let rows: Vec<&Value> = match rows {
        Value::Array(rows) => rows.iter().collect(),
        row @ Value::Object(_) => vec![row],
        _ => Vec::new(),
    };
    CARDS.iter().map(|kind| card_from(kind, &rows)).collect()
}

pub(crate) fn cards() -> Vec<Card> {
    let script = format!("$ErrorActionPreference = 'SilentlyContinue'\nConvertTo-Json -Depth 4 -Compress {}", card_rows_script());
    let rows = powershell().args(["-Command", &script]).output().ok()
        .and_then(|out| serde_json::from_str::<Value>(String::from_utf8_lossy(&out.stdout).trim()).ok());
    heard(cards_from(&rows.unwrap_or(Value::Null)))
}

fn shown(text: &str) -> String { text.trim().chars().filter(|c| !c.is_control()).take(64).collect() }

const STARVPN_PORT: u16 = 7725;

fn starvpn_port() -> u16 {
    #[derive(serde::Deserialize)]
    struct Settings { apiport: Option<u16> }
    ["ProgramFiles(x86)", "ProgramFiles"].iter().filter_map(std::env::var_os).find_map(|root| {
        let text = std::fs::read_to_string(PathBuf::from(root).join("StarVPN").join("res").join("starsLogin.json")).ok()?;
        serde_json::from_str::<Settings>(text.trim_start_matches('\u{feff}')).ok()?.apiport.filter(|port| *port != 0)
    }).unwrap_or(STARVPN_PORT)
}

fn local_json(port: u16, path: &str) -> Option<Value> {
    let agent: ureq::Agent = ureq::Agent::config_builder().proxy(None).max_redirects(0)
        .timeout_global(Some(std::time::Duration::from_secs(2))).build().into();
    let text = agent.get(&format!("http://127.0.0.1:{port}{path}")).call().ok()?
        .body_mut().with_config().limit(1 << 20).read_to_string().ok()?;
    serde_json::from_str(&text).ok()
}

fn starvpn_prefix(info: &Value, me: Ipv4Addr) -> Option<u8> {
    let (address, prefix) = info["data"]["lanAddr"].as_str()?.trim().split_once('/')?;
    if address.parse::<Ipv4Addr>().ok()? != me { return None; }
    prefix.parse::<u8>().ok().filter(|prefix| (8..=30).contains(prefix))
}

fn starvpn_list(answer: &Value, net: &CardNet) -> Option<CardList> {
    if answer["code"] != 0 { return None; }
    let mut list = CardList::default();
    let mut seen: Vec<Ipv4Addr> = Vec::new();
    for row in answer["data"].as_array()?.iter().filter_map(|group| group["list"].as_array()).flatten() {
        let said = |keys: [&str; 2]| keys.iter().filter_map(|key| row[*key].as_str()).map(shown).find(|text| !text.is_empty()).unwrap_or_default();
        let address = row["networking_ip"].as_str().and_then(|text| text.split('/').next()).and_then(|text| text.trim().parse::<Ipv4Addr>().ok());
        let Some(address) = address.filter(|ip| net.holds(*ip) && !seen.contains(ip)) else { continue };
        seen.push(address);
        let name = said(["name", "hostname"]);
        if address == net.address { list.me = name; continue; }
        let online = match row["linkMode"].as_str() { Some(mode) if !mode.is_empty() => mode != "offline", _ => row["status"] == 2 };
        list.devices.push(CardDevice { name, address, os: said(["osType", "goos"]), online });
    }
    list.devices.sort_by(|a, b| b.online.cmp(&a.online).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Some(list)
}

fn starvpn_heard(net: &mut CardNet) {
    let port = starvpn_port();
    let Some(answer) = local_json(port, "/open/v1/client/list") else { return };
    if let Some(prefix) = local_json(port, "/open/v1/info").and_then(|info| starvpn_prefix(&info, net.address)) { net.prefix = prefix; }
    net.list = starvpn_list(&answer, net);
}

fn hear(kind: &CardKind, net: &mut CardNet) {
    if kind.id == STARVPN.id { starvpn_heard(net); }
}

fn heard(mut cards: Vec<Card>) -> Vec<Card> {
    for card in &mut cards {
        if let Some(net) = card.net.as_mut() { hear(card.kind, net); }
    }
    cards
}

pub(crate) fn listed_now(kind: &CardKind, net: &CardNet) -> Option<CardList> {
    let mut net = CardNet { list: None, ..net.clone() };
    hear(kind, &mut net);
    net.list
}

fn card_status(card: &Card) -> Value {
    let Some(net) = &card.net else { return json!({ "installed": card.installed, "running": false }) };
    let mut status = json!({ "installed": true, "running": true, "alias": net.alias, "address": net.address.to_string(), "network": net.network() });
    if let Some(list) = &net.list {
        status["name"] = json!(list.me);
        status["peers"] = list.devices.iter().map(|device| json!({
            "name": device.name, "dns": "", "ips": [device.address.to_string()], "os": device.os, "online": device.online,
        })).collect();
    }
    status
}

pub(crate) fn hidden(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

fn powershell() -> Command {
    let mut command = hidden("powershell.exe");
    command.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"]);
    command
}

const STATUS_SCRIPT: &str = r##"
$ErrorActionPreference = 'SilentlyContinue'
$service = Get-Service sshd
$server = [ordered]@{ installed = [bool]$service; running = [bool]($service -and [string]$service.Status -eq 'Running'); automatic = [bool]($service -and [string]$service.StartType -eq 'Automatic') }
$rules = @()
$live = @()
$wide = @()
$closed = @()
try {
  $policy = New-Object -ComObject HNetCfg.FwPolicy2
  $active = [int]$policy.CurrentProfileTypes
  foreach ($rule in $policy.Rules) {
    if ($rule.Direction -ne 1 -or -not $rule.Enabled) { continue }
    # The rule the setup here makes for Sunshine: whoever was not chosen is blocked from it, whatever else lets them in.
    if ($rule.Action -eq 0 -and [string]$rule.Name -eq 'SpaleStudio Competition Sunshine others') { $closed += [Environment]::ExpandEnvironmentVariables([string]$rule.ApplicationName) }
    if ($rule.Action -ne 1) { continue }
    # A rule for every program and every port, on a kind of network this computer is on now, and in no group (an
    # app's own rules are in its group, and are for that app alone): whoever it lets in reaches port 22 as well.
    if (-not $rule.ApplicationName -and -not $rule.ServiceName -and -not $rule.Grouping -and ($rule.Protocol -eq 256 -or ($rule.Protocol -eq 6 -and [string]$rule.LocalPorts -eq '*')) -and (-not $active -or ($rule.Profiles -band $active))) {
      $wide += [ordered]@{ name = [string]$rule.Name; remote = [string]$rule.RemoteAddresses; local = [string]$rule.LocalAddresses }
    }
    if ([string]$rule.ApplicationName -like '*\sunshine.exe') {
      $live += [ordered]@{ name = [string]$rule.Name; remote = [string]$rule.RemoteAddresses; program = [Environment]::ExpandEnvironmentVariables([string]$rule.ApplicationName) }
    }
    if ($rule.Protocol -ne 6) { continue }
    if (-not ((([string]$rule.LocalPorts) -split ',') -contains '22')) { continue }
    $rules += [ordered]@{ name = [string]$rule.Name; remote = [string]$rule.RemoteAddresses }
  }
} catch {}
$lines = @(Get-Content -LiteralPath "$env:ProgramData\ssh\sshd_config")
$config = [ordered]@{ readable = ($lines.Count -gt 0); passwords = $true; match = @(); allow = @() }
foreach ($line in $lines) {
  if ($line -match '^\s*PasswordAuthentication\s+no\b') { $config.passwords = $false }
  if ($line -match '^\s*AllowUsers\s+(.+)$') { $config.allow += @($Matches[1].Trim() -split '\s+') }
  if ($line -match '^\s*Match\s+Address\s+(.+)$') { $config.match += $Matches[1].Trim() }
}
$cards = #CARDS#
[ordered]@{ server = $server; rules = @($rules); live = @($live); wide = @($wide); closed = @($closed); config = $config; cards = $cards } | ConvertTo-Json -Depth 6 -Compress
"##;

const APPLY_SCRIPT: &str = r##"
param([string]$Plan, [string]$Result, [switch]$DryRun)
$ErrorActionPreference = 'Stop'
$log = New-Object System.Collections.Generic.List[string]
function Step([string]$text, [scriptblock]$action) { if ($DryRun) { $log.Add("Would: $text") } else { & $action; $log.Add($text) } }
function Finish([bool]$ok, [string]$message) {
  [ordered]@{ ok = $ok; message = $message; log = @($log) } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Result -Encoding UTF8
  exit 0
}
try {
  $p = Get-Content -LiteralPath $Plan -Raw | ConvertFrom-Json
  $name = 'SpaleStudio Competition SSH'

  # 1. The server, installed, starting with Windows, running.
  if (-not (Get-Service sshd -ErrorAction SilentlyContinue)) {
    Step 'Installed the OpenSSH Server.' { Add-WindowsCapability -Online -Name 'OpenSSH.Server~~~~0.0.1.0' | Out-Null }
  }
  Step 'The SSH server starts with Windows and is running.' { Set-Service sshd -StartupType Automatic; Start-Service sshd }

  # 2. The keys it lets in.
  $keys = @($p.keys)
  $file = if ($p.user.admin) { Join-Path $env:ProgramData 'ssh\administrators_authorized_keys' } else { Join-Path $p.user.profile '.ssh\authorized_keys' }
  $present = @()
  if (Test-Path -LiteralPath $file) { $present = @(Get-Content -LiteralPath $file -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\S+\s+\S+' }) }
  $seen = @{}
  foreach ($line in $present) { $parts = $line.Trim() -split '\s+'; $seen["$($parts[0]) $($parts[1])"] = $true }
  $new = @($keys | Where-Object { $parts = $_ -split '\s+'; -not $seen["$($parts[0]) $($parts[1])"] })
  if ($new.Count -gt 0) {
    Step "Let $($new.Count) new key(s) in, in $file." {
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
      $text = ''
      if ((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -gt 0) {
        $old = [IO.File]::ReadAllText($file)
        if (-not $old.EndsWith("`n")) { $text = "`r`n" }
      }
      $text += ($new -join "`r`n") + "`r`n"
      [IO.File]::AppendAllText($file, $text, (New-Object System.Text.UTF8Encoding $false))
      if ($p.user.admin) { icacls $file /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null }
    }
  } elseif ($keys.Count -gt 0) { $log.Add('Every key given was already let in.') }

  # 3. Passwords off, only once a key gets in.
  if ($p.keysOnly) {
    $config = Join-Path $env:ProgramData 'ssh\sshd_config'
    if (($present.Count + $new.Count) -eq 0) { $log.Add('Passwords were left on, because no key is let in yet.') }
    elseif (-not (Test-Path -LiteralPath $config)) { $log.Add('Passwords were left on: the SSH server has no sshd_config yet. Start it once, then try again.') }
    else {
      Step 'Turned passwords off: only the keys let in get in.' {
        $backup = "$config.spalestudio-backup"
        if (-not (Test-Path -LiteralPath $backup)) { Copy-Item -LiteralPath $config -Destination $backup }
        $lines = [Collections.Generic.List[string]]@(Get-Content -LiteralPath $config)
        $end = $lines.FindIndex({ param($l) $l -match '^\s*Match\b' }); if ($end -lt 0) { $end = $lines.Count }
        $done = $false
        for ($i = $end - 1; $i -ge 0; $i--) {
          if ($lines[$i] -match '^\s*#?\s*PasswordAuthentication\b') { if ($done) { $lines.RemoveAt($i); $end-- } else { $lines[$i] = 'PasswordAuthentication no'; $done = $true } }
        }
        if (-not $done) { $lines.Insert(0, 'PasswordAuthentication no') }
        Set-Content -LiteralPath $config -Value $lines -Encoding ascii
      }
    }
  }

  # 4. Port 22, open to exactly these addresses, and to nobody else.
  $addresses = @($p.addresses | Where-Object { $_ })
  $card = 'SpaleStudio Competition card'
  if ($addresses.Count -gt 0) {
    Step ('Port 22 lets in only: ' + ($addresses -join ', ') + '.') {
      Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
      New-NetFirewallRule -DisplayName $name -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -RemoteAddress $addresses -Profile Any | Out-Null
    }
    # 4b. The same devices may ask SpaleStudio which account is ssh here (port 47656, SpaleStudio.exe only).
    if ($p.studio -and (Test-Path -LiteralPath $p.studio)) {
      Step 'Your other computers can see which account to sign in with here.' {
        Get-NetFirewallRule -DisplayName $card -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        New-NetFirewallRule -DisplayName $card -Direction Inbound -Action Allow -Protocol TCP -LocalPort 47656 -RemoteAddress $addresses -Program $p.studio -Profile Any | Out-Null
      }
    }
  } elseif (Get-NetFirewallRule -DisplayName $name, $card -ErrorAction SilentlyContinue) {
    # Only a card network was chosen: the rule from an earlier setup must not keep its old addresses in.
    Step 'Closed port 22 to the addresses an earlier setup let in.' { Get-NetFirewallRule -DisplayName $name, $card -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
  }
  # 4c. A card network's addresses (Oray, StarVPN), let in only through that
  # network's own card: the same addresses on a hotel or office network
  # (172.16.x.x and 10.x.x.x are common) stay out. Every known network is in
  # the plan, so one that is no longer chosen has its rule taken away.
  $cardRules = @()
  foreach ($c in @($p.cards)) {
    $cardRule = [string]$c.rule
    if (-not $cardRule) { continue }
    $cardRules += $cardRule
    # The network's second rule: the same devices may ask SpaleStudio which account is ssh here (port 47656).
    $cardAccount = [string]$c.account
    $both = @($cardRule, $cardAccount | Where-Object { $_ })
    $through = @()
    if ($c.alias) { $through = @($c.addresses | Where-Object { $_ }) }
    if ($through.Count -gt 0) {
      $throughCard = [WildcardPattern]::Escape([string]$c.alias)
      Step ("Through $($c.name), port 22 lets in only: " + ($through -join ', ') + '.') {
        Get-NetFirewallRule -DisplayName $cardRule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        New-NetFirewallRule -DisplayName $cardRule -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -RemoteAddress $through -InterfaceAlias $throughCard -Profile Any | Out-Null
      }
      if ($cardAccount -and $p.studio -and (Test-Path -LiteralPath $p.studio)) {
        Step "Through $($c.name), your other computers can see which account to sign in with here." {
          Get-NetFirewallRule -DisplayName $cardAccount -ErrorAction SilentlyContinue | Remove-NetFirewallRule
          New-NetFirewallRule -DisplayName $cardAccount -Direction Inbound -Action Allow -Protocol TCP -LocalPort 47656 -RemoteAddress $through -InterfaceAlias $throughCard -Program $p.studio -Profile Any | Out-Null
        }
      }
    } elseif (Get-NetFirewallRule -DisplayName $both -ErrorAction SilentlyContinue) {
      Step "Closed port 22 to $($c.name), which an earlier setup let in." { Get-NetFirewallRule -DisplayName $both -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
    }
  }
  $policy = New-Object -ComObject HNetCfg.FwPolicy2
  foreach ($rule in @($policy.Rules)) {
    if ($rule.Direction -ne 1 -or $rule.Action -ne 1 -or -not $rule.Enabled -or $rule.Protocol -ne 6 -or $rule.Name -eq $name -or $cardRules -contains [string]$rule.Name) { continue }
    if (-not ((([string]$rule.LocalPorts) -split ',') -contains '22')) { continue }
    if ([string]$rule.RemoteAddresses -eq '*') { $r = $rule; Step "Turned off '$($rule.Name)', which let every address in." { $r.Enabled = $false } }
    else { $log.Add("Left '$($rule.Name)' as it is; it lets in $($rule.RemoteAddresses).") }
  }

  # 5. Sunshine, where SpaleStudio looks after it (it holds its sign-in): the
  # same devices may reach it, and nobody else. Its installer opens it to every
  # address. Whatever goes wrong here leaves the SSH setup above as it was done.
  $sun = [string]$p.sunshine
  if ($sun) {
    try {
      $live = 'SpaleStudio Competition Sunshine'
      $liveRules = @($live)
      $letIn = 0
      if ($addresses.Count -gt 0) {
        $letIn++
        Step ("Sunshine's own rule lets in only: " + ($addresses -join ', ') + '.') {
          Get-NetFirewallRule -DisplayName $live -ErrorAction SilentlyContinue | Remove-NetFirewallRule
          foreach ($protocol in 'TCP', 'UDP') { New-NetFirewallRule -DisplayName $live -Direction Inbound -Action Allow -Protocol $protocol -RemoteAddress $addresses -Program $sun -Profile Any | Out-Null }
        }
      } elseif (Get-NetFirewallRule -DisplayName $live -ErrorAction SilentlyContinue) {
        Step 'Closed Sunshine to the addresses an earlier setup let in.' { Get-NetFirewallRule -DisplayName $live -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
      }
      foreach ($c in @($p.cards)) {
        $cardLive = [string]$c.live
        if (-not $cardLive) { continue }
        $liveRules += $cardLive
        $through = @()
        if ($c.alias) { $through = @($c.addresses | Where-Object { $_ }) }
        if ($through.Count -gt 0) {
          $letIn++
          $throughCard = [WildcardPattern]::Escape([string]$c.alias)
          Step ("Through $($c.name), Sunshine's own rule lets in only: " + ($through -join ', ') + '.') {
            Get-NetFirewallRule -DisplayName $cardLive -ErrorAction SilentlyContinue | Remove-NetFirewallRule
            foreach ($protocol in 'TCP', 'UDP') { New-NetFirewallRule -DisplayName $cardLive -Direction Inbound -Action Allow -Protocol $protocol -RemoteAddress $through -InterfaceAlias $throughCard -Program $sun -Profile Any | Out-Null }
          }
        } elseif (Get-NetFirewallRule -DisplayName $cardLive -ErrorAction SilentlyContinue) {
          Step "Closed Sunshine to $($c.name), which an earlier setup let in." { Get-NetFirewallRule -DisplayName $cardLive -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
        }
      }
      # Tailscale's client, and some card networks', open every port to their whole network with a rule of their
      # own, which no rule that allows can narrow. A rule that blocks wins over them: every address that was not
      # chosen is blocked from Sunshine's program, on every network.
      $liveOthers = 'SpaleStudio Competition Sunshine others'
      $others = @($p.others | Where-Object { $_ })
      if ($letIn -gt 0 -and $others.Count -gt 0) {
        Step 'Sunshine is closed to every address that was not chosen, whatever else lets it reach this computer.' {
          Get-NetFirewallRule -DisplayName $liveOthers -ErrorAction SilentlyContinue | Remove-NetFirewallRule
          foreach ($protocol in 'TCP', 'UDP') { New-NetFirewallRule -DisplayName $liveOthers -Direction Inbound -Action Block -Protocol $protocol -RemoteAddress $others -Program $sun -Profile Any | Out-Null }
        }
      } elseif (Get-NetFirewallRule -DisplayName $liveOthers -ErrorAction SilentlyContinue) {
        Step 'Took away the rule that closed Sunshine to the addresses an earlier setup did not choose.' { Get-NetFirewallRule -DisplayName $liveOthers -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
      }
      # What lets every address reach it is turned off only once the chosen devices have their own rule.
      if ($letIn -gt 0) {
        $wide = @($policy.Rules | Where-Object { $_.Direction -eq 1 -and $_.Action -eq 1 -and $_.Enabled -and $liveRules -notcontains [string]$_.Name -and [string]$_.RemoteAddresses -eq '*' -and [Environment]::ExpandEnvironmentVariables([string]$_.ApplicationName) -eq $sun })
        if ($wide.Count -gt 0) {
          $wideNames = @($wide | ForEach-Object { "'$($_.Name)'" } | Select-Object -Unique) -join ', '
          Step "Turned off $wideNames, which let every address reach Sunshine." { foreach ($w in $wide) { $w.Enabled = $false } }
        }
      }
    } catch { $log.Add("Sunshine was left as it was: $($_.Exception.Message)") }
  }

  if (Get-Service sshd -ErrorAction SilentlyContinue) { Step 'Restarted the SSH server.' { Restart-Service sshd } }
  Finish $true 'Done'
} catch { Finish $false $_.Exception.Message }
"##;

pub(crate) fn tailscale_exe() -> Option<PathBuf> {
    let installed = std::env::var_os("ProgramFiles").map(|root| PathBuf::from(root).join("Tailscale").join("tailscale.exe"));
    installed.filter(|path| path.is_file()).or_else(|| {
        let out = hidden("where.exe").arg("tailscale").output().ok()?;
        String::from_utf8_lossy(&out.stdout).lines().next().map(|line| PathBuf::from(line.trim())).filter(|path| path.is_file())
    })
}

pub(crate) fn tailscale() -> Value {
    let Some(exe) = tailscale_exe() else { return json!({ "installed": false }) };
    let Some(out) = hidden(&exe).args(["status", "--json"]).output().ok() else { return json!({ "installed": true, "running": false }) };
    let Ok(status) = serde_json::from_slice::<Value>(&out.stdout) else { return json!({ "installed": true, "running": false }) };
    let device = |node: &Value| json!({
        "name": node["HostName"].as_str().unwrap_or(""),
        "dns": node["DNSName"].as_str().unwrap_or("").trim_end_matches('.'),
        "ips": node["TailscaleIPs"].as_array().cloned().unwrap_or_default(),
        "os": node["OS"].as_str().unwrap_or(""),
        "online": node["Online"].as_bool().unwrap_or(false),
    });
    let mut peers: Vec<Value> = status["Peer"].as_object().map(|peers| peers.values().map(device).collect()).unwrap_or_default();
    peers.sort_by(|a, b| b["online"].as_bool().cmp(&a["online"].as_bool()).then(a["name"].as_str().cmp(&b["name"].as_str())));
    json!({
        "installed": true,
        "running": status["BackendState"].as_str() == Some("Running"),
        "self": device(&status["Self"]),
        "peers": peers,
    })
}

fn account() -> Value {
    let admin = hidden("whoami.exe").args(["/groups", "/fo", "csv"]).output().ok()
        .is_some_and(|out| String::from_utf8_lossy(&out.stdout).contains("S-1-5-32-544"));
    json!({
        "name": std::env::var("USERNAME").unwrap_or_default(),
        "profile": std::env::var("USERPROFILE").unwrap_or_default(),
        "admin": admin,
    })
}

pub fn status() -> Result<Value, String> {
    let sign_ins = std::thread::spawn(crate::sshsignins::read);
    let sunshine = std::thread::spawn(crate::sunshine::status);
    let script = STATUS_SCRIPT.replace("#CARDS#", &card_rows_script());
    let out = powershell().args(["-Command", &script]).output().map_err(|_| "PowerShell could not be started.")?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut status: Value = serde_json::from_str(text.trim()).map_err(|_| "This computer's SSH settings could not be read.")?;
    let cards = heard(cards_from(&status["cards"]));
    let live = status["live"].take();
    let wide = wide_rules(&status["wide"].take(), &cards);
    let closed = status["closed"].take();
    if let Some(map) = status.as_object_mut() { map.remove("cards"); map.remove("live"); map.remove("wide"); map.remove("closed"); }
    if let Some(rules) = status["rules"].as_array_mut() { rules.extend(wide.iter().cloned()); }
    for card in &cards { status[card.kind.id] = card_status(card); }
    status["tailscale"] = tailscale();
    status["account"] = account();
    status["signIns"] = sign_ins.join().unwrap_or_else(|_| json!({ "readable": false }));
    let mut sunshine = sunshine.join().unwrap_or_else(|_| json!({ "installed": false }));
    if let Some(program) = crate::sunshine::program() {
        let blocked = others_blocked(&closed, &program);
        let own = live_rules(&live, &program);
        sunshine["rules"] = json!(if blocked { own } else { [own, wide].concat() });
        sunshine["othersBlocked"] = json!(blocked);
    }
    status["sunshine"] = sunshine;
    Ok(status)
}

fn others_blocked(closed: &Value, program: &Path) -> bool {
    let program = program.to_string_lossy().to_lowercase();
    let is = |one: &Value| one.as_str().is_some_and(|path| path.to_lowercase() == program);
    match closed { Value::Array(all) => all.iter().any(is), one => is(one) }
}

fn gaps(mut kept: Vec<(u128, u128)>, last: u128) -> Vec<(u128, u128)> {
    kept.sort_unstable();
    let mut out = Vec::new();
    let mut next = Some(0u128);
    for (from, to) in kept {
        let Some(start) = next else { break };
        if from > start { out.push((start, from - 1)); }
        if to >= start { next = if to >= last { None } else { Some(to + 1) }; }
    }
    if let Some(start) = next { out.push((start, last)); }
    out
}

fn everyone_but(chosen: &[String]) -> Vec<String> {
    let mut v4: Vec<(u128, u128)> = vec![(0x7f00_0000, 0x7fff_ffff)];
    let mut v6: Vec<(u128, u128)> = vec![(1, 1)];
    for text in chosen {
        let (address, prefix) = text.split_once('/').map_or((text.as_str(), None), |(a, p)| (a, p.parse::<u32>().ok()));
        let (ip, bits, list) = match address.parse::<IpAddr>() {
            Ok(IpAddr::V4(ip)) => (u128::from(u32::from(ip)), 32u32, &mut v4),
            Ok(IpAddr::V6(ip)) => (u128::from(ip), 128u32, &mut v6),
            Err(_) => continue,
        };
        let free = bits - prefix.unwrap_or(bits).min(bits);
        let all = if bits == 32 { u128::from(u32::MAX) } else { u128::MAX };
        let low = if free >= 128 { u128::MAX } else { (1u128 << free) - 1 };
        list.push((ip & !low & all, (ip | low) & all));
    }
    let v4 = gaps(v4, u128::from(u32::MAX)).into_iter().map(|(from, to)| {
        let (from, to) = (Ipv4Addr::from(from as u32), Ipv4Addr::from(to as u32));
        if from == to { from.to_string() } else { format!("{from}-{to}") }
    });
    let v6 = gaps(v6, u128::MAX).into_iter().map(|(from, to)| format!("{}-{}", std::net::Ipv6Addr::from(from), std::net::Ipv6Addr::from(to)));
    v4.chain(v6).collect()
}

fn rows_of(rows: &Value) -> Vec<&Value> {
    match rows {
        Value::Array(rows) => rows.iter().collect(),
        row @ Value::Object(_) => vec![row],
        _ => Vec::new(),
    }
}

fn one_address(text: &str) -> Option<IpAddr> {
    if let Some((from, to)) = text.split_once('-') { return (from == to).then(|| from.parse().ok()).flatten(); }
    let (address, mask) = text.split_once('/').map_or((text, None), |(a, m)| (a, Some(m)));
    let ip: IpAddr = address.parse().ok()?;
    match (ip, mask) {
        (_, None) | (IpAddr::V4(_), Some("32" | "255.255.255.255")) | (IpAddr::V6(_), Some("128")) => Some(ip),
        _ => None,
    }
}

fn on_the_tailnet(ip: IpAddr) -> Option<&'static str> {
    match ip {
        IpAddr::V4(v4) => (v4.octets()[0] == 100 && (64..128).contains(&v4.octets()[1])).then_some(TAILNET[0]),
        IpAddr::V6(v6) => (v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0]).then_some(TAILNET[1]),
    }
}

#[derive(Debug, PartialEq)]
enum Reach {
    Nobody,
    Networks(Vec<String>),
    Anyone,
}

fn reached_at(local: &str, cards: &[Card]) -> Reach {
    if local.is_empty() || local == "*" { return Reach::Anyone; }
    let mut networks: Vec<String> = Vec::new();
    let mut itself_only = true;
    for part in local.split(',') {
        let Some(ip) = one_address(part.trim()) else { return Reach::Anyone };
        if ip.is_loopback() { continue; }
        itself_only = false;
        let network = match (on_the_tailnet(ip), ip) {
            (Some(tailnet), _) => tailnet.to_string(),
            (None, IpAddr::V4(v4)) => match cards.iter().filter_map(|card| card.net.as_ref()).find(|net| net.holds(v4)) {
                Some(net) => net.network(),
                None => return Reach::Anyone,
            },
            (None, IpAddr::V6(_)) => return Reach::Anyone,
        };
        if !networks.contains(&network) { networks.push(network); }
    }
    if itself_only { Reach::Nobody } else { Reach::Networks(networks) }
}

fn wide_rules(rows: &Value, cards: &[Card]) -> Vec<Value> {
    let mut rules: Vec<Value> = Vec::new();
    for row in rows_of(rows) {
        let remote = row["remote"].as_str().unwrap_or("").trim();
        let remote = match reached_at(row["local"].as_str().unwrap_or("").trim(), cards) {
            Reach::Nobody => continue,
            Reach::Networks(networks) if remote.is_empty() || remote == "*" => networks.join(","),
            _ if remote.is_empty() => "*".to_string(),
            _ => remote.to_string(),
        };
        let rule = json!({ "name": row["name"].as_str().unwrap_or(""), "remote": remote, "wide": true });
        if !rules.contains(&rule) { rules.push(rule); }
    }
    rules
}

fn live_rules(rows: &Value, program: &Path) -> Vec<Value> {
    let program = program.to_string_lossy().to_lowercase();
    let mut rules: Vec<Value> = Vec::new();
    for row in rows_of(rows) {
        if row["program"].as_str().map(str::to_lowercase).as_deref() != Some(program.as_str()) { continue; }
        let rule = json!({ "name": row["name"].as_str().unwrap_or(""), "remote": row["remote"].as_str().unwrap_or("") });
        if !rules.contains(&rule) { rules.push(rule); }
    }
    rules
}

fn address_ok(text: &str) -> bool {
    let (address, prefix) = text.split_once('/').map_or((text, None), |(a, p)| (a, Some(p)));
    let Ok(ip) = address.parse::<IpAddr>() else { return false };
    match prefix {
        None => true,
        Some(prefix) => prefix.parse::<u8>().is_ok_and(|n| n <= if ip.is_ipv4() { 32 } else { 128 }),
    }
}

fn public_key_ok(line: &str) -> bool {
    use base64::Engine;
    const TYPES: [&str; 7] = ["ssh-ed25519", "ssh-rsa", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521",
        "sk-ssh-ed25519@openssh.com", "sk-ecdsa-sha2-nistp256@openssh.com"];
    if line.len() > 8192 || line.chars().any(char::is_control) { return false; }
    let mut parts = line.split_whitespace();
    let (Some(kind), Some(body)) = (parts.next(), parts.next()) else { return false };
    if !TYPES.contains(&kind) { return false; }
    let Ok(blob) = base64::engine::general_purpose::STANDARD.decode(body) else { return false };
    let Some(length) = blob.get(..4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize) else { return false };
    blob.get(4..4 + length) == Some(kind.as_bytes())
}

fn plan(choice: &Value, cards: &[Card]) -> Result<Value, String> {
    let addresses: Vec<String> = choice["addresses"].as_array().ok_or("Choose who may connect.")?
        .iter().filter_map(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    if addresses.is_empty() { return Err("Choose at least one device that may connect.".into()); }
    if addresses.len() > 64 { return Err("That is more devices than one rule takes. Choose every device on your network instead.".into()); }
    if let Some(bad) = addresses.iter().find(|a| !address_ok(a)) { return Err(format!("{bad} is not an address.")); }
    let others = everyone_but(&addresses);
    let nets: Vec<Option<&CardNet>> = CARDS.iter().map(|kind| cards.iter().find(|card| card.kind.id == kind.id).and_then(|card| card.net.as_ref())).collect();
    let mut through: Vec<Vec<String>> = vec![Vec::new(); CARDS.len()];
    let mut rest: Vec<String> = Vec::new();
    for address in addresses {
        match nets.iter().position(|net| net.is_some_and(|net| net.holds_range(&address))) {
            Some(i) => through[i].push(address),
            None => rest.push(address),
        }
    }
    let addresses = rest;
    let card_rules: Vec<Value> = CARDS.iter().zip(&nets).zip(through).map(|((kind, net), addresses)| json!({
        "rule": kind.rule(), "account": kind.account_rule(), "live": kind.live_rule(), "name": kind.name, "alias": net.map_or("", |net| net.alias.as_str()), "addresses": addresses,
    })).collect();
    let keys: Vec<String> = choice["keys"].as_array().map(|keys| keys.iter().filter_map(Value::as_str)
        .map(|k| k.trim().to_string()).filter(|k| !k.is_empty()).collect()).unwrap_or_default();
    if keys.len() > 16 { return Err("Let in at most 16 keys at a time.".into()); }
    if let Some(bad) = keys.iter().position(|k| !public_key_ok(k)) {
        return Err(format!("Key {} is not a public key. Paste the one line from the .pub file, starting with ssh-ed25519 or ssh-rsa.", bad + 1));
    }
    let studio = std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(json!({ "addresses": addresses, "cards": card_rules, "others": others, "keys": keys, "keysOnly": choice["keysOnly"].as_bool().unwrap_or(false), "user": account(), "studio": studio }))
}

fn quoted(path: &Path) -> Result<String, String> {
    let text = path.to_string_lossy();
    if text.contains(['"', '\'']) { return Err("The temporary folder's path has a quote in it, so the setup cannot be started.".into()); }
    Ok(format!("\"{text}\""))
}

pub fn apply(choice: &Value, dry_run: bool) -> Result<Value, String> {
    let mut plan = plan(choice, &cards())?;
    if let Some(program) = crate::sunshine::kept_program() { plan["sunshine"] = json!(program.to_string_lossy()); }
    run(&plan, dry_run)
}

fn run(plan: &Value, dry_run: bool) -> Result<Value, String> {
    let dir = std::env::temp_dir().join(format!("spalestudio-ssh-host-{}", crate::core::new_uuid()));
    std::fs::create_dir_all(&dir).map_err(|e| format!("The setup could not be prepared: {e}"))?;
    let script = dir.join("host.ps1");
    let plan_file = dir.join("plan.json");
    let result_file = dir.join("result.json");
    std::fs::write(&script, format!("\u{feff}{APPLY_SCRIPT}")).map_err(|e| e.to_string())?;
    std::fs::write(&plan_file, plan.to_string()).map_err(|e| e.to_string())?;
    let run = if dry_run {
        powershell().arg("-File").arg(&script).arg("-Plan").arg(&plan_file).arg("-Result").arg(&result_file).arg("-DryRun").output()
    } else {
        let args = format!("'-NoProfile','-ExecutionPolicy','Bypass','-File',{},'-Plan',{},'-Result',{}",
            format!("'{}'", quoted(&script)?), format!("'{}'", quoted(&plan_file)?), format!("'{}'", quoted(&result_file)?));
        powershell().args(["-Command", &format!("Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList {args}")]).output()
    }.map_err(|_| "PowerShell could not be started.")?;
    let result = std::fs::read_to_string(&result_file).ok();
    let _ = std::fs::remove_dir_all(&dir);
    match result {
        Some(text) => serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| "The setup ran, but its answer could not be read.".into()),
        None => {
            let said = String::from_utf8_lossy(&run.stderr);
            if said.contains("canceled by the user") || said.contains("cancelled by the user") {
                Err("Windows did not get permission, so nothing was changed.".into())
            } else {
                Err(format!("The setup did not finish. {}", said.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim()))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_and_ranges_pass() {
        for good in ["100.64.10.30", "100.64.0.0/10", "fd7a:115c:a1e0::/48", "fd7a:115c:a1e0::1"] { assert!(address_ok(good), "{good}"); }
        for bad in ["", "desk", "100.64.0.0/33", "1.2.3.4; rm", "1.2.3.4/-1", "*", "Any", "1.2.3.4,5.6.7.8"] { assert!(!address_ok(bad), "{bad}"); }
    }

    #[test]
    fn a_public_key_must_be_what_it_says() {
        let good = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA alex@example";
        assert!(public_key_ok(good));
        assert!(public_key_ok(good.rsplit_once(' ').unwrap().0), "the comment is optional");
        assert!(!public_key_ok(&good.replacen("ssh-ed25519", "ssh-rsa", 1)), "a key that claims another type");
        assert!(!public_key_ok("ssh-ed25519 notbase64!!"));
        assert!(!public_key_ok("-----BEGIN OPENSSH PRIVATE KEY-----"));
        assert!(!public_key_ok(&format!("{good}\nssh-ed25519 AAAA")));
        assert!(!public_key_ok("command=\"x\" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), "no options in front");
    }

    #[test]
    fn the_plan_is_checked_and_names_this_account_itself() {
        assert!(plan(&json!({ "addresses": [] }), &[]).is_err());
        assert!(plan(&json!({ "addresses": ["100.64.10.30", "not an ip"] }), &[]).unwrap_err().contains("not an address"));
        assert!(plan(&json!({ "addresses": TAILNET, "keys": ["nope"] }), &[]).unwrap_err().contains("Key 1"));
        let p = plan(&json!({ "addresses": TAILNET, "keys": [], "keysOnly": true, "user": { "admin": false, "profile": "C:\\elsewhere" } }), &[]).unwrap();
        assert_eq!(p["user"]["profile"], std::env::var("USERPROFILE").unwrap_or_default(), "the account is read here, never taken from the window");
        assert_eq!(p["addresses"], json!(TAILNET));
        assert_eq!(p["cards"], json!([
            { "rule": "SpaleStudio Competition SSH Oray", "account": "SpaleStudio Competition card Oray", "live": "SpaleStudio Competition Sunshine Oray", "name": "Oray", "alias": "", "addresses": [] },
            { "rule": "SpaleStudio Competition SSH StarVPN", "account": "SpaleStudio Competition card StarVPN", "live": "SpaleStudio Competition Sunshine StarVPN", "name": "StarVPN", "alias": "", "addresses": [] },
        ]));
        assert!(p.get("sunshine").is_none(), "Sunshine is named by apply, from what is on this computer, never by the window");
    }

    fn oray_net() -> CardNet {
        CardNet { alias: "Ethernet 3".into(), address: Ipv4Addr::new(172, 16, 1, 5), prefix: 16, near: Vec::new(), list: None }
    }
    fn star_net() -> CardNet {
        CardNet { alias: "StarVPN".into(), address: Ipv4Addr::new(10, 26, 0, 7), prefix: 24, near: Vec::new(), list: None }
    }
    fn on(kind: &'static CardKind, net: CardNet) -> Card { Card { kind, installed: true, net: Some(net) } }
    fn read(kind: &'static CardKind, rows: &Value) -> (bool, Option<CardNet>) {
        let card = cards_from(rows).into_iter().find(|card| card.kind.id == kind.id).unwrap();
        (card.installed, card.net)
    }
    fn rule_of<'a>(plan: &'a Value, name: &str) -> &'a Value {
        plan["cards"].as_array().unwrap().iter().find(|card| card["name"] == name).unwrap()
    }

    #[test]
    fn a_card_is_known_by_its_name() {
        assert!(ORAY.is("以太网 3", "OrayBoxVPN Virtual Ethernet Adapter"));
        assert!(ORAY.is("Ethernet 4", "OrayBoxVpnEnt Virtual Ethernet Adapter"));
        assert!(ORAY.is("oray_vnc", ""));
        assert!(STARVPN.is("StarVPN", "Wintun Tunnel"), "as a signed-in client 6.1.4 names it");
        assert!(STARVPN.is("StarVPN Wintun", "StarVPN Wintun Tunnel"));
        assert!(STARVPN.is("stars0", "Wintun Userspace Tunnel"));
        assert!(STARVPN.is("星空组网", "Wintun Userspace Tunnel"));
        for (alias, description) in [("Tailscale", "Tailscale Tunnel"), ("Ethernet", "Realtek Gaming GbE Family Controller"), ("Wi-Fi", "Intel(R) Wi-Fi 6 AX201 160MHz")] {
            assert!(!ORAY.is(alias, description) && !STARVPN.is(alias, description), "{alias} / {description}");
        }
        assert!(!STARVPN.is("Ethernet 2", "OrayBoxVpnEnt Virtual Ethernet Adapter") && !ORAY.is("StarVPN Wintun", "StarVPN Wintun Tunnel"));
        assert_eq!((ORAY.rule(), STARVPN.rule()), ("SpaleStudio Competition SSH Oray".to_string(), "SpaleStudio Competition SSH StarVPN".to_string()));
        assert_eq!((ORAY.account_rule(), STARVPN.account_rule()), ("SpaleStudio Competition card Oray".to_string(), "SpaleStudio Competition card StarVPN".to_string()));
    }

    #[test]
    fn orays_network_is_there_only_while_its_client_is_signed_in() {
        let card = |up: bool, address: &str| json!({ "alias": "Ethernet 3", "description": "OrayBoxVPN Virtual Ethernet Adapter", "up": up,
            "ips": [{ "address": address, "prefix": 16 }], "near": ["172.16.3.40", "224.0.0.22x"] });
        let (installed, net) = read(&ORAY, &json!([{ "alias": "Ethernet", "description": "Realtek", "up": true, "ips": [{ "address": "192.168.1.9", "prefix": 24 }], "near": [] }, card(true, "172.16.1.5")]));
        let net = net.expect("signed in");
        assert!(installed);
        assert_eq!((net.alias.as_str(), net.network().as_str()), ("Ethernet 3", "172.16.0.0/16"));
        assert_eq!(net.near, vec![Ipv4Addr::new(172, 16, 3, 40)], "what is not an address is left out");
        assert!(net.holds(Ipv4Addr::new(172, 16, 200, 1)) && !net.holds(Ipv4Addr::new(172, 17, 0, 1)));
        assert!(read(&ORAY, &card(true, "172.16.1.5")).1.is_some());
        let alone = json!({ "alias": "Ethernet 3", "description": "OrayBoxVPN Virtual Ethernet Adapter", "up": true, "ips": { "address": "172.16.2.9", "prefix": 32 }, "near": null });
        assert_eq!(read(&ORAY, &alone).1.map(|net| net.network()), Some("172.16.0.0/16".to_string()));
        assert_eq!(read(&ORAY, &json!([card(false, "172.16.1.5")])), (true, None));
        assert_eq!(read(&ORAY, &json!([card(true, "169.254.7.7")])), (true, None));
        assert_eq!(read(&ORAY, &json!([card(true, "8.8.8.8")])), (true, None));
        assert_eq!(read(&ORAY, &json!([])), (false, None));
        assert_eq!(read(&ORAY, &Value::Null), (false, None));
        assert_eq!(read(&STARVPN, &json!([card(true, "172.16.1.5")])), (false, None));
        assert_eq!(card_status(&Card { kind: &ORAY, installed: true, net: None }), json!({ "installed": true, "running": false }));
        assert_eq!(card_status(&on(&ORAY, oray_net()))["network"], "172.16.0.0/16");
    }

    #[test]
    fn starvpn_is_installed_without_its_card_and_on_once_the_card_is_there() {
        assert_eq!(read(&STARVPN, &json!({ "program": "starvpn" })), (true, None));
        assert_eq!(read(&ORAY, &json!({ "program": "starvpn" })), (false, None));
        let card = |address: &str, prefix: u8| json!({ "alias": "StarVPN Wintun", "description": "StarVPN Wintun Tunnel", "up": true,
            "ips": [{ "address": address, "prefix": prefix }], "near": [] });
        let net = read(&STARVPN, &json!([{ "program": "starvpn" }, card("10.26.0.7", 24)])).1.expect("connected");
        assert_eq!((net.alias.as_str(), net.network().as_str()), ("StarVPN Wintun", "10.26.0.0/24"));
        assert_eq!(read(&STARVPN, &card("10.26.0.7", 32)).1.map(|net| net.network()), Some("10.26.0.0/24".to_string()));
        assert!(read(&STARVPN, &card("100.66.1.3", 24)).1.is_some() && read(&STARVPN, &card("198.18.0.9", 16)).1.is_some());
        assert_eq!(read(&STARVPN, &card("203.0.113.138", 24)), (true, None));
        let both = json!([card("10.26.0.7", 24), { "alias": "Ethernet 2", "description": "OrayBoxVpnEnt Virtual Ethernet Adapter", "up": true, "ips": [{ "address": "172.16.1.5", "prefix": 16 }], "near": [] }]);
        assert_eq!(cards_from(&both).iter().map(|card| card.net.as_ref().map(CardNet::network)).collect::<Vec<_>>(),
            vec![Some("172.16.0.0/16".to_string()), Some("10.26.0.0/24".to_string())]);
    }

    fn star_answer() -> Value {
        let device = |name: &str, ip: &str, os: &str, mode: &str, status: u8| json!({ "MAC": "02:00:00:00:00:01", "clientId": 1, "desc": "",
            "goos": os, "hostname": name, "linkMode": mode, "name": name, "networking_ip": ip, "osType": os, "status": status });
        json!({ "code": 0, "message": "", "data": [{ "id": 0, "name": "默认分组", "list": [
            device("Example", "192.168.50.3", "windows", "local", 2),
            device("phone", "192.168.50.1", "android", "offline", 1),
            device("desk", "192.168.50.2", "windows", "p2p_ipv4", 2),
        ] }] })
    }
    fn star_live() -> CardNet {
        CardNet { alias: "StarVPN".into(), address: Ipv4Addr::new(192, 168, 50, 3), prefix: 24, near: Vec::new(), list: None }
    }

    #[test]
    fn starvpns_own_list_names_this_computer_and_the_others() {
        let net = star_live();
        let list = starvpn_list(&star_answer(), &net).expect("a list");
        assert_eq!(list.me, "Example", "this computer is the one with the card's own address");
        assert_eq!(list.devices, vec![
            CardDevice { name: "desk".into(), address: Ipv4Addr::new(192, 168, 50, 2), os: "windows".into(), online: true },
            CardDevice { name: "phone".into(), address: Ipv4Addr::new(192, 168, 50, 1), os: "android".into(), online: false },
        ], "the ones that are on come first");
        assert_eq!(starvpn_list(&json!({ "code": 401, "message": "no" }), &net), None);
        assert_eq!(starvpn_list(&json!({ "code": 0 }), &net), None);
        let alone = json!({ "code": 0, "data": [{ "list": [{ "name": "Example", "networking_ip": "192.168.50.3" }] }] });
        assert_eq!(starvpn_list(&alone, &net), Some(CardList { me: "Example".into(), devices: Vec::new() }));
    }

    #[test]
    fn only_a_device_on_the_cards_own_network_is_taken_from_the_list() {
        let net = star_live();
        let row = |name: &str, ip: &str| json!({ "name": name, "hostname": "host", "networking_ip": ip, "osType": "linux", "status": 2 });
        let answer = json!({ "code": 0, "data": [{ "list": [
            row("elsewhere", "192.168.0.10"), row("public", "8.8.8.8"), row("no address", ""), row("", "192.168.50.9"),
            row("twice", "192.168.50.9"), row("  a\tb\n", "192.168.50.20/24"), row(&"x".repeat(200), "192.168.50.21"),
        ] }, { "list": null }, { "list": [row("second group", "192.168.50.30")] }] });
        let list = starvpn_list(&answer, &net).unwrap();
        let named: Vec<(&str, String)> = list.devices.iter().map(|d| (d.name.as_str(), d.address.to_string())).collect();
        assert_eq!(named.len(), 4, "{named:?}");
        assert!(named.contains(&("host", "192.168.50.9".into())), "no name of its own: the computer's name; the same address once: {named:?}");
        assert!(named.contains(&("ab", "192.168.50.20".into())), "one line, and an address written with its size: {named:?}");
        assert!(named.contains(&("second group", "192.168.50.30".into())), "{named:?}");
        assert_eq!(list.devices.iter().map(|d| d.name.chars().count()).max(), Some(64), "a name is at most 64 characters");
        assert!(list.devices.iter().all(|d| d.online));
        let off = json!({ "code": 0, "data": [{ "list": [{ "name": "a", "networking_ip": "192.168.50.9", "status": 1 }] }] });
        assert!(!starvpn_list(&off, &net).unwrap().devices[0].online);
    }

    #[test]
    fn starvpns_client_says_how_wide_its_network_is() {
        let me = Ipv4Addr::new(192, 168, 50, 3);
        let info = |lan: &str| json!({ "code": 0, "data": { "lanAddr": lan, "clientName": "Example" } });
        assert_eq!(starvpn_prefix(&info("192.168.50.3/24"), me), Some(24));
        assert_eq!(starvpn_prefix(&info("192.168.50.3/16"), me), Some(16));
        assert_eq!(starvpn_prefix(&info("192.168.50.4/24"), me), None, "another address than the card's is not this network");
        for bad in ["192.168.50.3", "192.168.50.3/32", "192.168.50.3/0", "192.168.50.3/x", ""] { assert_eq!(starvpn_prefix(&info(bad), me), None, "{bad}"); }
        assert_eq!(starvpn_prefix(&json!({ "code": 0 }), me), None);
    }

    #[test]
    fn a_listed_network_shows_its_devices_in_the_shape_of_tailscales() {
        let mut net = star_live();
        let bare = card_status(&on(&STARVPN, net.clone()));
        assert_eq!(bare, json!({ "installed": true, "running": true, "alias": "StarVPN", "address": "192.168.50.3", "network": "192.168.50.0/24" }));
        net.list = starvpn_list(&star_answer(), &net);
        let status = card_status(&on(&STARVPN, net));
        assert_eq!(status["name"], "Example");
        assert_eq!(status["peers"], json!([
            { "name": "desk", "dns": "", "ips": ["192.168.50.2"], "os": "windows", "online": true },
            { "name": "phone", "dns": "", "ips": ["192.168.50.1"], "os": "android", "online": false },
        ]));
        assert!(card_status(&on(&ORAY, oray_net())).get("peers").is_none());
    }

    #[test]
    fn the_script_that_reads_the_cards_names_every_network() {
        let script = card_rows_script();
        assert!(script.contains("-notmatch 'oray|pgy|starvpn|stars|星空'"), "{script}");
        assert!(script.contains("{ [ordered]@{ program = 'starvpn' } }") && script.contains("Get-Service 'stars-service'"), "{script}");
        assert!(!script.contains('#'), "nothing is left to fill in: {script}");
    }

    #[test]
    fn a_card_networks_addresses_get_a_rule_of_their_own() {
        let choice = json!({ "addresses": ["100.64.0.0/10", "172.16.0.0/16", "172.16.3.40", "172.16.9.0/24", "172.16.0.0/12", "172.17.0.9", "fd7a:115c:a1e0::/48"] });
        let oray = [on(&ORAY, oray_net())];
        let p = plan(&choice, &oray).unwrap();
        assert_eq!(rule_of(&p, "Oray"), &json!({ "rule": "SpaleStudio Competition SSH Oray", "account": "SpaleStudio Competition card Oray", "live": "SpaleStudio Competition Sunshine Oray", "name": "Oray", "alias": "Ethernet 3", "addresses": ["172.16.0.0/16", "172.16.3.40", "172.16.9.0/24"] }));
        assert_eq!(p["addresses"], json!(["100.64.0.0/10", "172.16.0.0/12", "172.17.0.9", "fd7a:115c:a1e0::/48"]), "a range wider than Oray's network is not Oray's");
        assert_eq!(rule_of(&p, "StarVPN")["addresses"], json!([]), "StarVPN is not on: nothing is let in through it");
        let only = plan(&json!({ "addresses": ["172.16.0.0/16"] }), &oray).unwrap();
        assert_eq!((only["addresses"].clone(), rule_of(&only, "Oray")["addresses"].clone()), (json!([]), json!(["172.16.0.0/16"])));
        let off = plan(&choice, &[Card { kind: &ORAY, installed: true, net: None }]).unwrap();
        assert_eq!(rule_of(&off, "Oray"), &json!({ "rule": "SpaleStudio Competition SSH Oray", "account": "SpaleStudio Competition card Oray", "live": "SpaleStudio Competition Sunshine Oray", "name": "Oray", "alias": "", "addresses": [] }));
        assert_eq!(off["addresses"].as_array().map(Vec::len), Some(7));
    }

    #[test]
    fn tailscale_oray_and_starvpn_together_each_get_their_own_rule() {
        let both = [on(&ORAY, oray_net()), on(&STARVPN, star_net())];
        let p = plan(&json!({ "addresses": ["100.64.0.0/10", "fd7a:115c:a1e0::/48", "172.16.0.0/16", "10.26.0.0/24", "10.26.0.9", "10.26.1.9"] }), &both).unwrap();
        assert_eq!(p["addresses"], json!(["100.64.0.0/10", "fd7a:115c:a1e0::/48", "10.26.1.9"]), "an address next to StarVPN's network is an ordinary one");
        assert_eq!(rule_of(&p, "Oray")["addresses"], json!(["172.16.0.0/16"]));
        assert_eq!(rule_of(&p, "StarVPN"), &json!({ "rule": "SpaleStudio Competition SSH StarVPN", "account": "SpaleStudio Competition card StarVPN", "live": "SpaleStudio Competition Sunshine StarVPN", "name": "StarVPN", "alias": "StarVPN", "addresses": ["10.26.0.0/24", "10.26.0.9"] }));
    }

    #[test]
    fn who_may_reach_sunshine_is_read_from_the_rules_for_its_own_program() {
        let here = Path::new(r"C:\Program Files\Sunshine\sunshine.exe");
        let row = |name: &str, remote: &str, program: &str| json!({ "name": name, "remote": remote, "program": program });
        let rows = json!([
            row("Sunshine", "*", r"C:\Program Files\Sunshine\sunshine.exe"), row("Sunshine", "*", r"c:\program files\sunshine\SUNSHINE.EXE"),
            row("SpaleStudio Competition Sunshine", "100.64.10.30/255.255.255.255", r"C:\Program Files\Sunshine\sunshine.exe"),
            row("Other", "*", r"D:\Other\sunshine.exe"),
        ]);
        assert_eq!(live_rules(&rows, here), vec![
            json!({ "name": "Sunshine", "remote": "*" }), json!({ "name": "SpaleStudio Competition Sunshine", "remote": "100.64.10.30/255.255.255.255" }),
        ]);
        assert_eq!(live_rules(&row("Sunshine", "*", r"C:\Program Files\Sunshine\sunshine.exe"), here).len(), 1);
        assert_eq!(live_rules(&Value::Null, here), Vec::<Value>::new());
        assert_eq!((ORAY.live_rule(), STARVPN.live_rule()), ("SpaleStudio Competition Sunshine Oray".to_string(), "SpaleStudio Competition Sunshine StarVPN".to_string()));
        assert!(APPLY_SCRIPT.contains(&format!("$live = '{LIVE_RULE}'")), "the script's own rule is the one the networks' rules are named after");
        assert!(APPLY_SCRIPT.contains(&format!("$liveOthers = '{LIVE_OTHERS}'")) && STATUS_SCRIPT.contains(&format!("-eq '{LIVE_OTHERS}'")), "the rule that blocks is read by the name it is made with");
        assert!(others_blocked(&json!([r"c:\program files\sunshine\SUNSHINE.exe"]), here));
        assert!(others_blocked(&json!(r"C:\Program Files\Sunshine\sunshine.exe"), here));
        assert!(!others_blocked(&json!([r"D:\Other\sunshine.exe"]), here) && !others_blocked(&json!([]), here) && !others_blocked(&Value::Null, here));
    }

    fn blocked(ranges: &[String], address: &str) -> bool {
        let number = |text: &str| match text.parse::<IpAddr>().unwrap() { IpAddr::V4(ip) => (4, u128::from(u32::from(ip))), IpAddr::V6(ip) => (6, u128::from(ip)) };
        let wanted = number(address);
        ranges.iter().any(|range| {
            let (from, to) = match range.split_once('-') { Some((a, b)) => (number(a), number(b)), None => (number(range), number(range)) };
            from.0 == wanted.0 && from.1 <= wanted.1 && wanted.1 <= to.1
        })
    }

    #[test]
    fn everyone_who_was_not_chosen_is_named_and_nobody_who_was() {
        let list = |chosen: &[&str]| everyone_but(&chosen.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let devices = ["100.64.10.30", "100.64.25.116", "100.64.142.56", "fd7a:115c:a1e0::10:ad1f", "fd7a:115c:a1e0::20:39", "fd7a:115c:a1e0::30:75"];
        let others = list(&devices);
        for chosen in devices { assert!(!blocked(&others, chosen), "{chosen} was chosen: {others:?}"); }
        for other in ["100.64.10.29", "100.64.10.31", "100.64.126.7", "192.168.1.20", "8.8.8.8", "0.0.0.0", "255.255.255.255", "126.255.255.255", "128.0.0.0",
            "fd7a:115c:a1e0::10:ad1e", "fd7a:115c:a1e0::10:ad20", "fe80::1", "::", "::2", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"] {
            assert!(blocked(&others, other), "{other} was not chosen: {others:?}");
        }
        for own in ["127.0.0.1", "127.255.255.255", "::1"] { assert!(!blocked(&others, own), "{own}: {others:?}"); }
        assert_eq!(&others[..2], ["0.0.0.0-100.64.10.29", "100.64.10.31-100.64.25.115"]);
        let around = list(&TAILNET);
        assert_eq!(around, ["0.0.0.0-100.63.255.255", "100.128.0.0-126.255.255.255", "128.0.0.0-255.255.255.255",
            "::-::", "::2-fd7a:115c:a1df:ffff:ffff:ffff:ffff:ffff", "fd7a:115c:a1e1::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"]);
        assert!(!blocked(&around, "100.64.0.0") && !blocked(&around, "100.127.255.255") && !blocked(&around, "fd7a:115c:a1e0:ffff::1"));
        assert_eq!(list(&["10.0.0.0/8", "10.1.2.3", "9.255.255.255", "9.255.255.253"])[..3], ["0.0.0.0-9.255.255.252", "9.255.255.254", "11.0.0.0-126.255.255.255"]);
        assert_eq!(list(&["0.0.0.0/0", "::/0"]), Vec::<String>::new());
        assert_eq!(list(&[]), ["0.0.0.0-126.255.255.255", "128.0.0.0-255.255.255.255", "::-::", "::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"]);
        assert_eq!(gaps(vec![(5, 9), (0, 2), (7, 20)], 20), vec![(3, 4)]);
        assert_eq!(gaps(vec![(u128::MAX - 1, u128::MAX)], u128::MAX), vec![(0, u128::MAX - 2)]);
        let p = plan(&json!({ "addresses": ["100.64.10.30", "172.16.3.40"] }), &[on(&ORAY, oray_net())]).unwrap();
        let others: Vec<String> = p["others"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert!(!blocked(&others, "100.64.10.30") && !blocked(&others, "172.16.3.40") && blocked(&others, "172.16.3.41") && blocked(&others, "100.64.126.7"));
    }

    #[test]
    fn a_rule_that_opens_every_port_is_said_as_who_it_lets_in() {
        let star = [on(&STARVPN, CardNet { alias: "StarVPN".into(), address: Ipv4Addr::new(192, 168, 50, 3), prefix: 24, near: Vec::new(), list: None })];
        let row = |name: &str, remote: &str, local: &str| json!({ "name": name, "remote": remote, "local": local });
        let rows = json!([
            row("Allow StarVPN", "192.168.50.0/255.255.255.0", "*"),
            row("Tailscale-In", "*", "fd7a:115c:a1e0::40:23/128"),
            row("Tailscale-In", "*", "100.64.104.34/255.255.255.255"),
            row("loopback", "*", "127.0.0.1/255.255.255.255"),
        ]);
        assert_eq!(wide_rules(&rows, &star), vec![
            json!({ "name": "Allow StarVPN", "remote": "192.168.50.0/255.255.255.0", "wide": true }),
            json!({ "name": "Tailscale-In", "remote": "fd7a:115c:a1e0::/48", "wide": true }),
            json!({ "name": "Tailscale-In", "remote": "100.64.0.0/10", "wide": true }),
        ], "a rule for this computer talking to itself lets nobody in");
        assert_eq!(wide_rules(&row("Star", "*", "192.168.50.3-192.168.50.3"), &star), vec![json!({ "name": "Star", "remote": "192.168.50.0/24", "wide": true })]);
        assert_eq!(wide_rules(&row("Star", "*", "192.168.50.3"), &[]), vec![json!({ "name": "Star", "remote": "*", "wide": true })]);
        assert_eq!(wide_rules(&row("All", "*", "*"), &star), vec![json!({ "name": "All", "remote": "*", "wide": true })]);
        assert_eq!(wide_rules(&row("All", "", ""), &star), vec![json!({ "name": "All", "remote": "*", "wide": true })]);
        assert_eq!(reached_at("192.168.1.0/255.255.255.0", &star), Reach::Anyone);
        assert_eq!(reached_at("10.0.0.5", &star), Reach::Anyone);
        assert_eq!(reached_at("100.64.104.34,fd7a:115c:a1e0::40:23,127.0.0.1", &star), Reach::Networks(vec!["100.64.0.0/10".into(), "fd7a:115c:a1e0::/48".into()]));
        assert_eq!(reached_at("127.0.0.1,::1", &star), Reach::Nobody);
        assert_eq!(wide_rules(&row("Office", "10.1.0.0/255.255.0.0", "100.64.104.34"), &star), vec![json!({ "name": "Office", "remote": "10.1.0.0/255.255.0.0", "wide": true })]);
        assert_eq!(wide_rules(&Value::Null, &star), Vec::<Value>::new());
        assert_eq!(one_address("100.64.104.34/32"), Some("100.64.104.34".parse().unwrap()));
        assert_eq!(one_address("100.64.104.0/255.255.255.0"), None);
        assert_eq!(one_address("fd7a:115c:a1e0::1-fd7a:115c:a1e0::9"), None);
    }

    #[cfg(windows)]
    #[test]
    #[ignore]
    fn live_setup_said_dry_on_this_computer() {
        println!("LIVE dry {}", apply(&json!({ "addresses": TAILNET, "keys": [], "keysOnly": false }), true).unwrap());
    }

    #[cfg(windows)]
    #[test]
    fn the_setup_script_keeps_sunshine_to_the_same_devices() {
        let plan = |sunshine: &str| json!({ "addresses": ["100.64.10.30"], "cards": [
            { "rule": "SpaleStudio Competition SSH Oray", "account": "SpaleStudio Competition card Oray", "live": "SpaleStudio Competition Sunshine Oray", "name": "Oray", "alias": "Ethernet 3", "addresses": ["172.16.0.0/16"] },
            { "rule": "SpaleStudio Competition SSH StarVPN", "account": "SpaleStudio Competition card StarVPN", "live": "SpaleStudio Competition Sunshine StarVPN", "name": "StarVPN", "alias": "", "addresses": [] },
        ], "others": ["0.0.0.0-100.64.10.29", "100.64.10.31-126.255.255.255"], "keys": [], "keysOnly": false, "user": account(), "studio": "", "sunshine": sunshine });
        let result = run(&plan(r"C:\SpaleStudio no such folder 7f3a\sunshine.exe"), true).unwrap();
        assert_eq!(result["ok"], true, "{result}");
        let log = result["log"].to_string();
        assert!(log.contains("Would: Sunshine's own rule lets in only: 100.64.10.30."), "{log}");
        assert!(log.contains("Would: Through Oray, Sunshine's own rule lets in only: 172.16.0.0/16."), "{log}");
        assert!(log.contains("Would: Sunshine is closed to every address that was not chosen"), "{log}");
        assert!(!log.contains("Through StarVPN, Sunshine"), "a network that is off lets nobody reach it: {log}");
        assert!(!log.contains("reach Sunshine"), "no rule is for a program nobody has, so none is turned off: {log}");
        assert!(!log.contains("Sunshine was left as it was"), "{log}");
        let log = run(&plan(""), true).unwrap()["log"].to_string();
        assert!(!log.contains("Sunshine"), "{log}");
    }

    #[cfg(windows)]
    #[test]
    fn the_setup_script_lets_a_card_network_in_through_its_own_card() {
        let plan = |studio: &str| json!({ "addresses": [], "cards": [
            { "rule": "SpaleStudio Competition SSH Oray", "account": "SpaleStudio Competition card Oray", "name": "Oray", "alias": "Ethernet 3", "addresses": ["172.16.0.0/16"] },
            { "rule": "SpaleStudio Competition SSH StarVPN", "account": "SpaleStudio Competition card StarVPN", "name": "StarVPN", "alias": "StarVPN", "addresses": ["10.26.0.0/24", "10.26.0.9"] },
        ], "keys": [], "keysOnly": false, "user": account(), "studio": studio });
        let result = run(&plan(""), true).unwrap();
        assert_eq!(result["ok"], true, "{result}");
        let log = result["log"].to_string();
        assert!(log.contains("Would: Through Oray, port 22 lets in only: 172.16.0.0/16."), "{log}");
        assert!(log.contains("Would: Through StarVPN, port 22 lets in only: 10.26.0.0/24, 10.26.0.9."), "{log}");
        assert!(!log.contains("Port 22 lets in only"), "{log}");
        assert!(!log.contains("which account to sign in with"), "without SpaleStudio's own path nothing may ask it: {log}");
        let own = std::env::current_exe().unwrap().to_string_lossy().into_owned();
        let log = run(&plan(&own), true).unwrap()["log"].to_string();
        assert!(log.contains("Would: Through Oray, your other computers can see which account to sign in with here."), "{log}");
        assert!(log.contains("Would: Through StarVPN, your other computers can see which account to sign in with here."), "{log}");
        assert!(!log.contains("Would: Your other computers can see"), "the tailnet's own rule is for the tailnet's addresses only: {log}");
    }

    #[test]
    fn a_client_is_looked_for_by_its_folder_without_starting_anything() {
        let _ = (ORAY.maybe_here(), STARVPN.maybe_here());
        let nowhere = CardKind { id: "none", name: "None", words: &[], program: "", usual_prefix: 24, folder: "SpaleStudio no such client 7f3a" };
        assert!(!nowhere.maybe_here());
    }

    #[test]
    #[ignore]
    fn live_status_on_this_computer() {
        println!("LIVE {}", status().unwrap());
        println!("CARDS {:?}", cards());
    }

    #[cfg(windows)]
    #[test]
    fn the_setup_script_runs_dry_and_says_what_it_would_do() {
        let key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA test";
        let result = apply(&json!({ "addresses": ["100.64.10.30"], "keys": [key], "keysOnly": false }), true).unwrap();
        assert_eq!(result["ok"], true, "{result}");
        let log = result["log"].to_string();
        assert!(log.contains("Would: The SSH server starts with Windows"), "{log}");
        assert!(log.contains("Would: Port 22 lets in only: 100.64.10.30."), "{log}");
        assert!(log.contains("Would: Your other computers can see which account to sign in with here."), "{log}");
    }
}
