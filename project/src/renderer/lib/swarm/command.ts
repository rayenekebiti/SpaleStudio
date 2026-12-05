import { codexTerminalCommand } from '../codex-terminal-launch';
import { getAgentCli } from '../../../shared/agent-clis';
import type { AgentCli } from '../../../shared/agent-clis';
import type { AgentCliCapabilities, CliOptionCapability } from '../../../shared/types';
import type { SwarmAgentConfig, SwarmApprovalMode, SwarmLaunchMode } from './types';
import { promptFileInstruction } from './prompts';

export type ShellType = 'powershell' | 'cmd' | 'wsl' | 'posix';

const IS_WINDOWS = typeof navigator !== 'undefined' ? /Windows/i.test(navigator.userAgent) : (typeof process !== 'undefined' && process.platform === 'win32');

export function detectShellType(shell: string | undefined): ShellType {
  const s = (shell || '').toLowerCase();
  if (s.includes('powershell') || s.includes('pwsh')) return 'powershell';
  if (s.includes('cmd.exe') || s.endsWith('\\cmd') || s === 'cmd') return 'cmd';
  if (s.endsWith('wsl.exe') || s.endsWith('/wsl') || s.endsWith('\\wsl') || s === 'wsl') return 'wsl';
  if (!s && IS_WINDOWS) return 'cmd';
  return 'posix';
}

function plainDashes(s: string): string {
  return s.replace(/–/g, '--').replace(/—/g, '--');
}

export function quoteArg(text: string, shell: ShellType): string {
  switch (shell) {
    case 'powershell':
      return `'${text.replace(/'/g, "''")}'`;
    case 'cmd':
      return `"${text.replace(/\n/g, ' ').replace(/"/g, '""').replace(/%/g, '%%')}"`;
    case 'posix':
    case 'wsl':
    default:
      return `'${text.replace(/'/g, "'\\''")}'`;
  }
}

function binOf(command: string, fallback: string): string {
  return command.trim().split(/\s+/)[0] || fallback;
}

export function guardCommand(bin: string, command: string, installHint: string, shell: ShellType): string {
  const mark = shell === 'cmd' ? '[Spale^Studio]' : shell === 'powershell' ? '[Spale`Studio]' : '[Spale""Studio]';
  const resolvedPath = /[\\/]/.test(bin);
  switch (shell) {
    case 'powershell':
      if (resolvedPath) return `if (Get-Command ${quoteArg(bin, shell)} -ErrorAction SilentlyContinue) { ${command}; if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { Write-Host "${mark} CLI exited with code $LASTEXITCODE" -ForegroundColor Red } } else { Write-Host "${mark} ERROR: CLI is not installed." -ForegroundColor Red }`;
      return `if (Get-Command ${quoteArg(bin, shell)} -ErrorAction SilentlyContinue) { ${command}; if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { Write-Host "${mark} '${bin}' exited with code $LASTEXITCODE" -ForegroundColor Red } } else { Write-Host "${mark} ERROR: '${bin}' CLI is not installed." -ForegroundColor Red; Write-Host "To add it, run: ${installHint.replace(/"/g, '`"')}" -ForegroundColor Yellow }`;
    case 'cmd':
      if (resolvedPath) return `if exist ${quoteArg(bin, shell)} (${command} || call echo ${mark} CLI exited with code %^errorlevel%) else (echo ${mark} ERROR: CLI is not installed. To add it, run: ${installHint})`;
      return `where ${bin} >nul 2>&1 && (${command} || call echo ${mark} '${bin}' exited with code %^errorlevel%) || (echo ${mark} ERROR: '${bin}' CLI is not installed. To add it, run: ${installHint})`;
    case 'wsl':
      return `if command -v ${resolvedPath ? quoteArg(bin, shell) : bin} >/dev/null 2>&1; then ${command} || echo "${mark} CLI exited with code $?"; else echo "${mark} ERROR: CLI is not installed in this WSL distro. Inside WSL, run: ${installHint}"; fi`;
    case 'posix':
    default:
      return `if command -v ${resolvedPath ? quoteArg(bin, shell) : bin} >/dev/null 2>&1; then ${command} || echo "${mark} CLI exited with code $?"; else echo "${mark} ERROR: CLI is not installed. To add it, run: ${installHint}"; fi`;
  }
}

function executableCommand(bin: string, path: string | undefined, shell: ShellType): string {
  if (!path) return bin;
  const quoted = quoteArg(path, shell);
  if ((shell === 'cmd' || shell === 'powershell') && /\.ps1$/i.test(path)) return `powershell.exe -NoProfile -ExecutionPolicy Bypass -File ${quoted}`;
  if (shell === 'powershell') return `& ${quoted}`;
  return quoted;
}

export function envPreamble(env: Record<string, string>, binDir: string, shell: ShellType, extraDirs: string[] = []): string {
  const entries = Object.entries(env);
  const dirs = [binDir, ...extraDirs.filter((d) => d && d !== binDir)].filter(Boolean);
  switch (shell) {
    case 'powershell': {
      const sets = entries.map(([k, v]) => `$env:${k}=${quoteArg(v, 'powershell')}`);
      if (dirs.length) sets.push(`$env:PATH=${dirs.map((d) => quoteArg(d, 'powershell')).join(" + ';' + ")} + ';' + $env:PATH`);
      return `${sets.join('; ')}; `;
    }
    case 'cmd': {
      const sets = entries.map(([k, v]) => (v.includes('"')
        ? `set ${k}=${v.replace(/[&|<>^]/g, (c) => `^${c}`)}`
        : `set "${k}=${v}"`));
      if (dirs.length) sets.push(`set "PATH=${dirs.join(';')};%PATH%"`);
      return `${sets.join(' && ')} && `;
    }
    case 'wsl':
    case 'posix':
    default: {
      const sets = entries.map(([k, v]) => `export ${k}=${quoteArg(v, 'posix')}`);
      if (dirs.length) sets.push(`export PATH=${dirs.map((d) => quoteArg(d, 'posix')).join(':')}:"$PATH"`);
      return `${sets.join('; ')}; `;
    }
  }
}

function baseCommand(command: string, cli: AgentCli | undefined, managedUpdates = false, cliVersion?: string): string {
  let out = plainDashes(command);
  if (cli?.id === 'codex') out = codexTerminalCommand(out, cliVersion);
  if (cli?.id === 'codex' && managedUpdates && !out.includes('check_for_update_on_startup=')) out += ' -c check_for_update_on_startup=false';
  if (cli?.defaultArgs) out += ` ${plainDashes(cli.defaultArgs)}`;
  return out;
}

function withModeFlags(base: string, cli: AgentCli | undefined, autoApprove: boolean, launchMode: SwarmLaunchMode, caps?: AgentCliCapabilities | null, approvalMode?: SwarmApprovalMode): string {
  if (launchMode === 'plan') return cli?.planModeFlag ? `${base} ${cli.planModeFlag}` : base;
  const listed = (flag: string) => cli?.id !== 'claude' || !caps?.permissionModes?.length || caps.permissionModes.includes(flag.split(/\s+/).pop() ?? '');
  if (!autoApprove && approvalMode === 'auto' && cli?.autoModeFlag && listed(cli.autoModeFlag)) return `${base} ${cli.autoModeFlag}`;
  if (!autoApprove && approvalMode === 'edits' && cli?.acceptEditsFlag && listed(cli.acceptEditsFlag)) return `${base} ${cli.acceptEditsFlag}`;
  if (!autoApprove && approvalMode === 'edits' && cli?.acceptEditsEnv) return base;
  if (autoApprove && cli?.autoApproveFlag) {
    const flags = cli.id === 'codex'
      ? cli.autoApproveFlag.split(/\s+/).filter(flag => flag !== '--dangerously-bypass-hook-trust').join(' ')
      : cli.autoApproveFlag;
    return `${base} ${flags}`;
  }
  if (!autoApprove && cli?.id === 'claude') {
    const modes = caps?.permissionModes ?? [];
    const mode = modes.includes('manual') ? 'manual' : modes.includes('default') ? 'default' : 'manual';
    return `${base} --permission-mode ${mode}`;
  }
  if (!autoApprove && cli?.manualApproveFlag) return `${base} ${cli.manualApproveFlag}`;
  return base;
}

function withChoices(base: string, choices: AgentChoices | undefined, shell: ShellType): string {
  if (!choices) return base;
  let out = base;
  const add = (value: string | undefined, cap: CliOptionCapability | null | undefined) => {
    const v = (value ?? '').trim();
    if (!v || !cap || !cap.flag) return;
    if (cap.via === 'env-config') return;
    if (!/^[A-Za-z0-9._:/+-]{1,96}$/.test(v)) return;
    const payload = cap.configKey ? `${cap.configKey}=${v}` : v;
    out += cap.separator === '=' ? ` ${cap.flag}=${quoteArg(payload, shell)}` : ` ${cap.flag} ${quoteArg(payload, shell)}`;
  };
  add(choices.model, choices.caps?.model);
  add(choices.effort, choices.caps?.effort);
  if (choices.serviceTier) {
    const tiers = choices.caps?.serviceTiers?.[choices.model ?? ''] ?? [];
    if (choices.caps?.cli !== 'codex' || !tiers.some(t => t.id === choices.serviceTier) || !/^(fast|priority)$/.test(choices.serviceTier)) {
      throw new Error('The selected service tier is not advertised by the installed CLI for this model.');
    }
    out += ` -c ${quoteArg(`service_tier=${choices.serviceTier}`, shell)} -c ${quoteArg('features.fast_mode=true', shell)}`;
  }
  return out;
}

export interface AgentChoices {
  model?: string;
  effort?: string;
  serviceTier?: string;
  caps?: AgentCliCapabilities | null;
}

export interface BuildCommandInput {
  automationArgs?: string[];
  agentType: string;
  prompt: string;
  shell: ShellType;
  autoApprove: boolean;
  launchMode: SwarmLaunchMode;
  approvalMode?: SwarmApprovalMode;
  promptFilePath?: string;
  promptRelPath?: string;
  choices?: AgentChoices;
  managedUpdates?: boolean;
  cliVersion?: string;
  executablePath?: string;
  binDir?: string;
  writable?: readonly string[];
}

function withCodexNotify(base: string, cli: AgentCli | undefined, binDir: string | undefined, shell: ShellType): string {
  if (cli?.id !== 'codex' || !binDir) return base;
  const script = `${binDir.replace(/\\/g, '/').replace(/\/+$/, '')}/sp-codex-notify.cjs`;
  return `${base} -c ${quoteArg(`notify=['node','${script}']`, shell)}`;
}

function withCodexWritable(base: string, cli: AgentCli | undefined, writable: readonly string[] | undefined, shell: ShellType): string {
  const roots = (writable ?? []).map(dir => dir.replace(/\\/g, '/').replace(/\/+$/, '')).filter(dir => dir && !dir.includes("'"));
  if (cli?.id !== 'codex' || !roots.length) return base;
  return `${base} -c ${quoteArg(`sandbox_workspace_write.writable_roots=[${roots.map(dir => `'${dir}'`).join(',')}]`, shell)}`;
}

export type BuiltCommand =
  | { type: 'single'; command: string }
  | { type: 'two-step'; launchCommand: string; followUpText: string };

export function buildPermissionCommand(input: Omit<BuildCommandInput, 'prompt' | 'launchMode'> & { resolvedCommand?: string }): string {
  const cli = getAgentCli(input.agentType);
  if (!cli) throw new Error('Unknown agent CLI.');
  const base = baseCommand(input.resolvedCommand ?? executableCommand(cli.bin,input.executablePath,input.shell),cli,input.managedUpdates,input.cliVersion);
  const command = withChoices(withModeFlags(base,cli,input.autoApprove,'normal',input.choices?.caps),input.choices,input.shell);
  return guardCommand(input.executablePath ?? cli.bin,command,cli.installHint,input.shell);
}

export function buildAgentCommand(input: BuildCommandInput): BuiltCommand {
  const cli = getAgentCli(input.agentType);
  const bin = cli?.bin ?? input.agentType;
  const base = withCodexWritable(withCodexNotify(withChoices(withModeFlags(baseCommand(executableCommand(bin, input.executablePath, input.shell), cli, input.managedUpdates, input.cliVersion), cli, input.autoApprove, input.launchMode, input.choices?.caps, input.approvalMode), input.choices, input.shell), cli, input.binDir, input.shell), cli, input.writable, input.shell) + (input.automationArgs??[]).map(a=>' '+quoteArg(a,input.shell)).join('');
  const text = input.promptFilePath ? promptFileInstruction(input.promptFilePath, input.promptRelPath) : input.prompt;
  const hint = cli?.installHint ?? `install ${bin}`;
  if (cli?.promptStrategy === 'type-after-launch') {
    return { type: 'two-step', launchCommand: guardCommand(input.executablePath ?? binOf(bin, bin), base, hint, input.shell), followUpText: text };
  }
  const template = cli?.inlineTemplate || '{command} {prompt}';
  const full = template.replace('{command}', base).replace('{prompt}', quoteArg(text, input.shell));
  return { type: 'single', command: guardCommand(input.executablePath ?? binOf(bin, bin), full, hint, input.shell) };
}

export function buildResumeCommand(input: { agentType: string; nativeId?: string | null; autoApprove: boolean; launchMode: SwarmLaunchMode; approvalMode?: SwarmApprovalMode; requireNativeId?: boolean; shell: ShellType; choices?: AgentChoices; managedUpdates?: boolean; cliVersion?: string; executablePath?: string; resolvedCommand?: string; binDir?: string; writable?: readonly string[]; automationArgs?:string[] }): string | null {
  const cli = getAgentCli(input.agentType);
  if (!cli) return null;
  const base = baseCommand(input.resolvedCommand ?? executableCommand(cli.bin, input.executablePath, input.shell), cli, input.managedUpdates, input.cliVersion);
  const id = (input.nativeId || '').trim();
  let cmd: string | null = null;
  if (id && /^[A-Za-z0-9._:-]{1,128}$/.test(id) && cli.resumeTemplate) {
    cmd = plainDashes(cli.resumeTemplate.replace('{command}', base).replace('{id}', id));
  } else {
    if (input.requireNativeId) return null;
    if (cli.continueTemplate) cmd = plainDashes(cli.continueTemplate.replace('{command}', base));
  }
  if (!cmd) return null;
  cmd = withCodexWritable(withCodexNotify(withChoices(withModeFlags(cmd, cli, input.autoApprove, input.launchMode, input.choices?.caps, input.approvalMode), input.choices, input.shell), cli, input.binDir, input.shell), cli, input.writable, input.shell);
  cmd += (input.automationArgs??[]).map(a=>' '+quoteArg(a,input.shell)).join('');
  return guardCommand(input.executablePath ?? cli.bin, cmd, cli.installHint, input.shell);
}

export const accountEnv = (config: SwarmAgentConfig): Record<string, string> =>
  config.accountScope ? { SP_ACCOUNT_SCOPE: config.accountScope } : {};

export function agentEnv(config: SwarmAgentConfig, binDir: string, scopeId: string): Record<string, string> {
  const cli = getAgentCli(config.agentType);
  const plan = config.launchMode === 'plan' && cli?.planModeEnv ? cli.planModeEnv : {};
  const auto = config.launchMode !== 'plan' && config.autoApprove && cli?.autoApproveEnv ? cli.autoApproveEnv : {};
  const edits = config.launchMode !== 'plan' && !config.autoApprove && config.approvalMode === 'edits' && cli?.acceptEditsEnv ? cli.acceptEditsEnv : undefined;
  const manual = edits ?? (config.launchMode !== 'plan' && !config.autoApprove && cli?.manualApproveEnv ? cli.manualApproveEnv : {});
  void binDir;
  const variant: Record<string, string> = config.agentType === 'opencode' && config.effort && config.model
    ? { OPENCODE_CONFIG_CONTENT: JSON.stringify({ agent: { build: { model: config.model, variant: config.effort }, plan: { model: config.model, variant: config.effort } } }) }
    : {};
  return {
    ...plan,
    ...auto,
    ...manual,
    ...variant,
    SWARM_AGENT_NAME: config.label,
    ...(config.resourceNonce ? { SPALE_RESOURCE_NONCE: config.resourceNonce } : {}),
    ...(config.mailToken ? { SWARM_AGENT_TOKEN: config.mailToken } : {}),
    SPALESTUDIO_SWARM_SCOPE_ID: scopeId,
    SPALESTUDIO_FAST_SHELL: '1',
  };
}
