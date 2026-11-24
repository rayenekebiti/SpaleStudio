export interface WslLaunchPlan {
  planId: string;
  revision: string;
  provider: 'claude' | 'codex' | 'opencode';
  distro: string;
  path: string;
  linuxPath: string;
  providerPath: string;
  providerHash: string;
  nodePath: string | null;
  nodeHash: string | null;
  permissionMode: string;
  modelFlag: boolean;
  effortFlag: boolean;
  userId?: string;
  home?: string;
  host?: string;
  distroIdentity?: { id: string; name: string; baseIdentity: string; defaultUid?: number | null; version?: number | null };
  helpRevision?: string;
  permissions?: string;
  expiresInSeconds?: number;
}

export interface WslSwarmChoices {
  agentType: WslLaunchPlan['provider'];
  label: string;
  autoApprove: false;
  launchMode: 'normal';
  model?: string;
  effort?: string;
}
export interface WslSwarmLaunchInput {
  plan: WslLaunchPlan;
  config: WslSwarmChoices;
  root: string;
  scopeId: string;
  workspaceId: string;
  promptFile: { path: string; sha256: string };
  helpersRevision: string;
}
export interface WslPrepareRequest {
  planId: string;
  expectedRevision: string;
  model?: string;
  effort?: string;
  swarm: {
    root: string;
    workspaceId: string;
    scopeId: string;
    label: string;
    helpersRevision: string;
    promptFile: { path: string; sha256: string };
  };
}
export interface WslTerminalEnvelope {
  wslLaunch: Record<string, unknown>;
  launch: { file: string; args: string[] };
  env?: Record<string, string>;
  reviewedSwarm?: Record<string, unknown>;
  publicReview: Record<string, unknown>;
}
type NativePrepare = (request: WslPrepareRequest) => Promise<unknown>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const closed = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).every(key => keys.includes(key));
const bounded = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,95}$/.test(v);
const planKeys = ['planId', 'revision', 'provider', 'distro', 'path', 'linuxPath', 'providerPath', 'providerHash', 'nodePath', 'nodeHash', 'permissionMode', 'modelFlag', 'effortFlag'];
const planMetadataKeys = ['userId', 'home', 'host', 'distroIdentity', 'helpRevision', 'permissions', 'expiresInSeconds'];

function windowsPath(value: unknown): string {
  if (!bounded(value, 4096) || !/^[A-Za-z]:[\\/]/.test(value)) throw Error('WSL launches require an approved absolute Windows drive path.');
  const path = value.replaceAll('\\', '/').replace(/\/+$/, '');
  if (path.slice(2).split('/').slice(1).some(part => !part || part === '.' || part === '..' || /[<>:"|?*]|[ .]$/.test(part))) throw Error('WSL Windows paths must be canonical.');
  return path;
}
function linuxPath(value: unknown): string {
  if (!bounded(value, 4096) || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) throw Error('The native WSL plan needs a canonical Linux path.');
  if (value !== '/' && (value.endsWith('/') || value.slice(1).split('/').some(part => !part || part === '.' || part === '..'))) throw Error('The native WSL plan needs a canonical Linux path.');
  return value;
}
function sameWindowsPath(a: string, b: string): boolean { return windowsPath(a).toLowerCase() === windowsPath(b).toLowerCase(); }

export function validateWslLaunchPlan(value: unknown): WslLaunchPlan {
  if (!object(value) || !closed(value, [...planKeys, ...planMetadataKeys]) || planKeys.some(key => !Object.hasOwn(value, key))) throw Error('Use the complete native WSL launch plan.');
  if (!bounded(value.planId, 128) || !hash(value.revision) || !hash(value.providerHash)
    || !['claude', 'codex', 'opencode'].includes(String(value.provider)) || !bounded(value.distro, 128)
    || value.distro.startsWith('-') || /[\\/:]/.test(value.distro) || typeof value.modelFlag !== 'boolean' || typeof value.effortFlag !== 'boolean') throw Error('Invalid native WSL launch identity.');
  windowsPath(value.path); linuxPath(value.linuxPath); linuxPath(value.providerPath);
  if (value.nodePath === null) { if (value.nodeHash !== null) throw Error('Invalid native WSL Node identity.'); }
  else { linuxPath(value.nodePath); if (!hash(value.nodeHash)) throw Error('Invalid native WSL Node identity.'); }
  if (value.userId !== undefined && (typeof value.userId !== 'string' || !/^[1-9][0-9]{0,9}$/.test(value.userId) || Number(value.userId) > 0xffffffff)) throw Error('WSL automation requires the reviewed normal Linux user.');
  if (value.home !== undefined) linuxPath(value.home);
  if (value.host !== undefined) windowsPath(value.host);
  if (value.helpRevision !== undefined && !hash(value.helpRevision)) throw Error('Invalid WSL help revision.');
  if (value.permissions !== undefined && !bounded(value.permissions, 8192)) throw Error('Invalid WSL permission disclosure.');
  if (value.expiresInSeconds !== undefined && (typeof value.expiresInSeconds !== 'number' || !Number.isInteger(value.expiresInSeconds) || value.expiresInSeconds <= 0 || value.expiresInSeconds > 900)) throw Error('Invalid WSL plan lifetime.');
  if (value.distroIdentity !== undefined && (!object(value.distroIdentity) || !closed(value.distroIdentity, ['id', 'name', 'baseIdentity', 'defaultUid', 'version'])
    || !bounded(value.distroIdentity.id, 128) || value.distroIdentity.name !== value.distro || !hash(value.distroIdentity.baseIdentity))) throw Error('WSL distro identity does not match the reviewed plan.');
  if (object(value.distroIdentity)) for (const key of ['defaultUid','version']) {
    const number=value.distroIdentity[key];
    if(number!==undefined&&number!==null&&(typeof number!=='number'||!Number.isInteger(number)||number<0||number>0xffffffff))throw Error('Invalid native WSL registration metadata.');
  }
  const normalModes: Record<string, readonly string[]> = { claude: ['manual', 'default'], codex: ['on-request'], opencode: ['ask'] };
  if (!normalModes[String(value.provider)].includes(String(value.permissionMode))) throw Error('WSL automation supports only explicit normal provider permissions.');
  return structuredClone(value) as unknown as WslLaunchPlan;
}

export function validateWslSwarmChoices(planValue: WslLaunchPlan, value: unknown, root: string): WslSwarmChoices {
  const plan = validateWslLaunchPlan(planValue);
  if (plan.nodePath === null || plan.nodeHash === null) throw Error('WSL Swarm requires the reviewed installed Linux Node runtime.');
  if (!object(value) || !closed(value, ['agentType', 'label', 'autoApprove', 'launchMode', 'model', 'effort'])
    || value.agentType !== plan.provider || value.autoApprove !== false || value.launchMode !== 'normal') throw Error('The WSL launch must keep the reviewed provider and normal permissions. Resume, plan mode and service tiers are not supported.');
  if (!sameWindowsPath(root, plan.path)) throw Error('The WSL launch root changed after review.');
  if (!bounded(value.label, 128) || value.label !== value.label.trim() || /[\\/:<>"|?*]|[ .]$/.test(value.label) || /^(?:\.{1,2}|@|con(?:\.|$)|prn(?:\.|$)|aux(?:\.|$)|nul(?:\.|$)|com[1-9](?:\.|$)|lpt[1-9](?:\.|$))/i.test(value.label)) throw Error('Invalid reviewed WSL Swarm identity.');
  for (const key of ['model', 'effort'] as const) {
    const choice = value[key];
    if (choice !== undefined && choice !== '' && (!identifier(choice) || !plan[key === 'model' ? 'modelFlag' : 'effortFlag'])) throw Error(`The WSL provider did not advertise a valid ${key} option.`);
  }
  return structuredClone(value) as unknown as WslSwarmChoices;
}

export function renderWslGeneratedPath(planValue: WslLaunchPlan, reference: string, absolute = false): string {
  const plan = validateWslLaunchPlan(planValue), root = windowsPath(plan.path);
  if (!bounded(reference, 4096)) throw Error('Invalid app-generated WSL path reference.');
  let relative: string;
  if (/^[A-Za-z]:[\\/]/.test(reference)) {
    const path = windowsPath(reference);
    if (path.toLowerCase() !== root.toLowerCase() && !path.toLowerCase().startsWith(root.toLowerCase() + '/')) throw Error('WSL reference is outside the reviewed root.');
    relative = path.slice(root.length).replace(/^\//, '');
  } else {
    relative = reference.replaceAll('\\', '/');
    if (relative.startsWith('/') || relative.includes(':') || relative.split('/').some(part => !part || part === '.' || part === '..')) throw Error('WSL references must be relative paths inside the reviewed root.');
  }
  return absolute ? plan.linuxPath.replace(/\/$/, '') + (relative ? '/' + relative : '') || '/' : relative || '.';
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}
function validateEnvelope(value: unknown): WslTerminalEnvelope {
  if (!object(value) || !closed(value, ['wslLaunch', 'launch', 'env', 'reviewedSwarm', 'publicReview'])
    || !object(value.wslLaunch) || !object(value.launch) || !closed(value.launch, ['file', 'args'])
    || !bounded(value.launch.file, 4096) || !Array.isArray(value.launch.args) || value.launch.args.length > 128
    || !value.launch.args.every(arg => typeof arg === 'string' && arg.length <= 65536 && !arg.includes('\0'))
    || !object(value.publicReview) || (value.reviewedSwarm !== undefined && !object(value.reviewedSwarm))) throw Error('The native WSL launch envelope is incomplete.');
  if (value.env !== undefined && (!object(value.env) || Object.keys(value.env).length > 32 || Object.entries(value.env).some(([key, val]) => !/^[A-Z][A-Z0-9_]*$/.test(key) || typeof val !== 'string' || val.length > 65536 || val.includes('\0')))) throw Error('Invalid native WSL environment.');
  let nodes = 0;
  const inspect = (item: unknown, depth = 0): void => {
    if (++nodes > 4096 || depth > 16) throw Error('Native WSL launch envelope exceeds review bounds.');
    if (Array.isArray(item)) { item.forEach(child => inspect(child, depth + 1)); return; }
    if (!object(item)) return;
    for (const [key, child] of Object.entries(item)) {
      if (/token|secret|password|credential|api[_-]?key|authorization/i.test(key) && child !== null && typeof child !== 'boolean') throw Error('WSL launch preparation must not return credentials.');
      inspect(child, depth + 1);
    }
  };
  inspect(value);
  return freeze(structuredClone(value)) as unknown as WslTerminalEnvelope;
}

export async function prepareWslSwarmLaunch(input: WslSwarmLaunchInput, nativePrepare?: NativePrepare): Promise<WslTerminalEnvelope> {
  if (!object(input) || !closed(input as unknown as Record<string, unknown>, ['plan', 'config', 'root', 'scopeId', 'workspaceId', 'promptFile', 'helpersRevision'])) throw Error('Unexpected WSL launch input.');
  const plan = validateWslLaunchPlan(input.plan), config = validateWslSwarmChoices(plan, input.config, input.root);
  if (!bounded(input.workspaceId, 128) || !/^[a-f0-9]{14}$/.test(input.scopeId) || !hash(input.helpersRevision)) throw Error('Invalid reviewed WSL Swarm identity.');
  if (!object(input.promptFile) || !closed(input.promptFile, ['path', 'sha256']) || !hash(input.promptFile.sha256)) throw Error('The WSL prompt needs its exact file and SHA-256.');
  windowsPath(input.promptFile.path);
  const prompt = renderWslGeneratedPath(plan, input.promptFile.path);
  if (!new RegExp('^\\.spalecontest/swarms/' + input.scopeId + '/prompt-[A-Za-z0-9_-]+\\.md$').test(prompt)) throw Error('The WSL prompt must belong to the reviewed Swarm scope.');
  const request: WslPrepareRequest = freeze({ planId: plan.planId, expectedRevision: plan.revision,
    ...(config.model ? { model: config.model } : {}), ...(config.effort ? { effort: config.effort } : {}),
    swarm: { root: plan.path, workspaceId: input.workspaceId, scopeId: input.scopeId, label: config.label,
      helpersRevision: input.helpersRevision, promptFile: { path: input.promptFile.path, sha256: input.promptFile.sha256 } } });
  const prepare = nativePrepare ?? (window.spalestudio as unknown as { wslPrepareLaunch?: NativePrepare }).wslPrepareLaunch;
  if (!prepare) throw Error('This app version does not support reviewed WSL launches.');
  return validateEnvelope(await prepare(request));
}
