import { secretRef, type Plugin } from './catalogue';
import { pluginForEntry, validInput } from './plugin-configuration';



export interface InstalledEntry {
  name: string;
  enabled: boolean;
  transport: 'stdio' | 'http' | 'sse';
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
}

export type PluginState =
  | 'not-installed' | 'elsewhere' | 'configured' | 'installed' | 'update-available' | 'needs-key' | 'installed-off';
export type PluginAction = 'install' | 'update' | 'remove' | 'add-key' | 'turn-on';

export const STATE_WORD: Record<PluginState, string> = {
  'not-installed': 'Not installed',
  elsewhere: 'Added outside SpaleStudio',
  installed: 'Installed',
  configured: 'Not added to a tool yet',
  'update-available': 'Update available',
  'needs-key': 'Needs a key',
  'installed-off': 'Installed, turned off',
};

export interface ToolView {
  tool: string;
  displayName: string;
  present: boolean;
  servers: readonly InstalledEntry[];
  error?: string | null;
}

export function entryMatches(plugin: Plugin, entry: InstalledEntry): boolean {
  const t = plugin.transport;
  if (t.kind === 'stdio') {
    if (entry.transport !== 'stdio') return false;
    const command = (entry.command ?? '').replace(/\\/g, '/').split('/').pop()?.replace(/\.(?:cmd|exe)$/i, '');
    if (plugin.id === 'unity') return !!plugin.inputs?.some(input => input.target === 'command' && validInput(input, entry.command ?? '')) && entry.args.includes('--mcp');
    if (plugin.id === 'blender' && command === 'blender-mcp') return true;
    if (command !== t.launcher) return false;
    if (t.source) {
      const repo = t.source.split(/[@#](?=[a-f0-9]{40})/)[0];
      return entry.args.some(a => a === t.source || a.startsWith(repo + '#') || a.startsWith(repo + '@'));
    }
    return entry.args.some((a) => a === t.package || a.startsWith(t.package + '@'));
  }
  if (entry.transport === 'stdio') return false;
  const tidy = (url: string): string => url.trim().replace(/\/+$/, '').toLowerCase();
  return tidy(entry.url ?? '') === tidy(t.url);
}

export function isExistingUnrealBridge(entry: InstalledEntry): boolean {
  if (entry.transport !== 'stdio' || !Object.prototype.hasOwnProperty.call(entry.env, 'UNREAL_ENGINE_ROOT')) return false;
  const command = (entry.command ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
  if (!/^python(?:3)?(?:\.exe)?$/i.test(command)) return false;
  const script = (entry.args[0] ?? '').replace(/\\/g, '/');
  return /^(?:[a-z]:\/|\/)/i.test(script) && !/[\x00\r\n]/.test(script) && /\/Unreal-Codex-Bridge\/bridge\.py$/i.test(script);
}

export function installedIn(plugin: Plugin, tools: readonly ToolView[]): string[] {
  return tools.filter(t => t.servers.some(s => entryMatches(plugin, s))).map(t => {
    const active = t.servers.some(s => entryMatches(plugin, s) && s.enabled);
    return active ? t.displayName : `${t.displayName} (turned off)`;
  });
}

export function installedInIds(plugin: Plugin, tools: readonly ToolView[]): string[] {
  return tools.filter((t) => t.servers.some((s) => entryMatches(plugin, s))).map((t) => t.tool);
}

export function ourNameIn(plugin: Plugin, tools: readonly ToolView[]): string[] {
  return tools.filter((t) => t.servers.some((s) => s.name === plugin.server)).map((t) => t.tool);
}

export function listWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function stateLine(state: PluginState, where: readonly string[]): string {
  if (state === 'elsewhere') {
    return where.length === 0
      ? STATE_WORD.elsewhere
      : `Installed for ${listWords(where)}, outside SpaleStudio`;
  }
  if (state === 'installed-off') {
    return where.length === 0
      ? 'Turned off, and in no tool'
      : `Turned off, and ${listWords(where)} still ${where.length === 1 ? 'has' : 'have'} a copy`;
  }
  if (state !== 'installed') return STATE_WORD[state];
  if (where.length === 0) return 'Installed, but no tool has it yet';
  return `Installed for ${listWords(where)}`;
}

export const ACTION_WORD: Record<PluginAction, string> = {
  install: 'Install',
  update: 'Update',
  remove: 'Uninstall',
  'add-key': 'Add key',
  'turn-on': 'Turn on',
};

export interface DiffSecret {
  name: string;
  where: 'env' | 'header';
  field: string;
}

export interface PluginDiff {
  kind: PluginAction;
  server: string;
  before: string | null;
  after: string | null;
  argv: string[] | null;
  url: string | null;
  secret: DiffSecret | null;
  writes: string[];
}

export interface PluginPlan {
  statusLine?: string;
  actionLabel?: string;
  state: PluginState;
  action: PluginAction;
  diff: PluginDiff;
  present: boolean;
}


export function desiredEntry(plugin: Plugin): Record<string, unknown> {
  const t = plugin.transport;
  if (t.kind === 'stdio') {
    const entry: Record<string, unknown> = { command: t.launcher, args: [...t.args] };
    if (t.env) entry.env = { ...t.env };
    if (plugin.key && plugin.key.where === 'env') {
      entry.env = { ...t.env, [plugin.key.field]: secretRef(plugin.key.name) };
    }
    return entry;
  }
  const entry: Record<string, unknown> = { type: t.kind, url: t.url };
  if (plugin.key && plugin.key.where === 'header') {
    entry.headers = { [plugin.key.field]: (plugin.key.prefix ?? '') + secretRef(plugin.key.name) };
  }
  return entry;
}

export function argvOf(plugin: Plugin): string[] | null {
  const t = plugin.transport;
  return t.kind === 'stdio' ? [t.launcher, ...t.args] : null;
}

const UNIT_SEP = '\u001f';

function comparable(entry: {
  transport: string; command: string | null; args: string[];
  env: Record<string, string>; url: string | null; headers: Record<string, string>;
}): string {
  const pairs = (m: Record<string, string>): string =>
    Object.keys(m).sort().map((k) => `${k}=${m[k]}`).join('&');
  if (entry.transport === 'stdio') {
    return `stdio|${entry.command ?? ''}|${entry.args.join(UNIT_SEP)}|${pairs(entry.env)}`;
  }
  return `${entry.transport}|${entry.url ?? ''}|${pairs(entry.headers)}`;
}

function comparableDesired(plugin: Plugin): string {
  const t = plugin.transport;
  if (t.kind === 'stdio') {
    const env: Record<string, string> = plugin.key && plugin.key.where === 'env'
      ? { ...t.env, [plugin.key.field]: secretRef(plugin.key.name) } : { ...t.env };
    return comparable({ transport: 'stdio', command: t.launcher, args: [...t.args], env, url: null, headers: {} });
  }
  const headers: Record<string, string> = plugin.key && plugin.key.where === 'header'
    ? { [plugin.key.field]: (plugin.key.prefix ?? '') + secretRef(plugin.key.name) } : {};
  return comparable({ transport: t.kind, command: null, args: [], env: {}, url: t.url, headers });
}

export function matchesCatalogue(plugin: Plugin, installed: InstalledEntry): boolean {
  return comparable(installed) === comparableDesired(pluginForEntry(plugin, installed));
}

function pretty(entry: unknown): string {
  return JSON.stringify(entry, null, 2);
}

function installedAsWritten(installed: InstalledEntry): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (installed.transport === 'stdio') {
    out.command = installed.command ?? '';
    if (installed.args.length) out.args = installed.args;
    if (Object.keys(installed.env).length) out.env = installed.env;
  } else {
    out.type = installed.transport;
    out.url = installed.url ?? '';
    if (Object.keys(installed.headers).length) out.headers = installed.headers;
  }
  return out;
}

const CANONICAL_FILE = 'SpaleStudio’s mcp.json';

function secretOf(plugin: Plugin): DiffSecret | null {
  return plugin.key ? { name: plugin.key.name, where: plugin.key.where, field: plugin.key.field } : null;
}

function writeLines(
  plugin: Plugin,
  kind: PluginAction,
  present: boolean,
  canChoose: boolean,
  collectsKey: boolean,
): string[] {
  const lines: string[] = [];
  if (kind === 'remove') {
    lines.push(canChoose
      ? `Removes "${plugin.server}" from the tools you leave ticked below, and from nothing else.`
      : `Removes "${plugin.server}" from every MCP tool on this computer that still holds the entry SpaleStudio wrote.`);
    lines.push('Leaves an entry that has been edited since where it is, and says which tool it left it in.');
    lines.push(canChoose
      ? `Keeps "${plugin.server}" in ${CANONICAL_FILE} while any tool still has it, and removes it from there once none does.`
      : `Removes "${plugin.server}" from ${CANONICAL_FILE}.`);
    if (plugin.key) {
      lines.push(canChoose
        ? 'Deletes the stored key from this computer with the last copy.'
        : 'Deletes the stored key from this computer.');
    }
    return lines;
  }
  if (plugin.key && collectsKey) {
    lines.push(`Stores the ${plugin.key.label} encrypted on this computer.`);
  }
  lines.push(present
    ? `Replaces "${plugin.server}" in ${CANONICAL_FILE}.`
    : `Adds "${plugin.server}" to ${CANONICAL_FILE}.`);
  if (kind === 'turn-on') {
    lines.push(`Turns "${plugin.server}" back on there, so it is written out again.`);
  }
  lines.push(canChoose
    ? 'Writes it into the tools you tick below, after backing each one’s config up.'
    : 'Writes it into every MCP tool installed on this computer, after backing each one up.');
  if (plugin.key) {
    lines.push(`Puts the key itself only in those tools’ own configs, as ${plugin.key.field}. ${CANONICAL_FILE} keeps the reference.`);
  }
  lines.push('A tool that gets it has it in every project you open with it: an MCP client either has a server or it does not.');
  if (plugin.transport.kind === 'stdio') {
    lines.push('Starts nothing. The tool runs the command above itself, when it next needs the server.');
  } else {
    lines.push('Connects to nothing. The tool calls the address above itself, when it next needs the server.');
  }
  return lines;
}

function makeDiff(
  plugin: Plugin,
  kind: PluginAction,
  installed: InstalledEntry | null,
  canChoose: boolean,
  collectsKey: boolean,
): PluginDiff {
  const t = plugin.transport;
  return {
    kind,
    server: plugin.server,
    before: installed ? pretty(installedAsWritten(installed)) : null,
    after: kind === 'remove' ? null : pretty(desiredEntry(plugin)),
    argv: argvOf(plugin),
    url: t.kind === 'stdio' ? null : t.url,
    secret: secretOf(plugin),
    writes: writeLines(plugin, kind, installed !== null, canChoose, collectsKey),
  };
}

export function pluginPlan(
  plugin: Plugin,
  installed: InstalledEntry | null,
  keySet: boolean,
  canChoose = true,
  outside = false,
  installedCount?: number,
): PluginPlan {
  plugin = pluginForEntry(plugin, installed);
  const collectsKey = needsKeyFirst(plugin, keySet);
  const diff = (kind: PluginAction, entry: InstalledEntry | null): PluginDiff =>
    makeDiff(plugin, kind, entry, canChoose, kind === 'remove' ? false : collectsKey);

  if (!installed) {
    const state: PluginState = outside ? 'elsewhere' : 'not-installed';
    return { state, action: 'install', present: false, diff: diff('install', null) };
  }
  if (!installed.enabled) {
    return { state: 'installed-off', action: 'turn-on', present: true, diff: diff('turn-on', installed) };
  }
  if (plugin.connect === 'key' && !keySet) {
    return { state: 'needs-key', action: 'add-key', present: true, diff: diff('add-key', installed) };
  }
  if (!matchesCatalogue(plugin, installed)) {
    return { state: 'update-available', action: 'update', present: true, diff: diff('update', installed) };
  }
  if (installedCount === 0) return { state: 'configured', action: 'install', present: true, diff: diff('install', installed) };
  return { state: 'installed', action: 'remove', present: true, diff: diff('remove', installed) };
}

export function removalPlan(plugin: Plugin, installed: InstalledEntry, canChoose = true): PluginDiff {
  return makeDiff(plugin, 'remove', installed, canChoose, false);
}

export function findInstalled(plugin: Plugin, servers: readonly InstalledEntry[]): InstalledEntry | null {
  return servers.find((s) => s.name === plugin.server) ?? null;
}

export function needsKeyFirst(plugin: Plugin, keySet: boolean): boolean {
  return plugin.connect === 'key' && !keySet;
}


export interface ToolChoice {
  tool: string;
  displayName: string;
  chosen: boolean;
  installed?: boolean;
  turnedOff?: boolean;
  disabled?: boolean;
}

export type SyncPlan =
  | { kind: 'to'; tools: string[] }
  | { kind: 'every' };

export function syncPlan(choices: readonly ToolChoice[], canChoose: boolean): SyncPlan {
  if (!canChoose) return { kind: 'every' };
  return { kind: 'to', tools: choices.filter((c) => c.chosen).map((c) => c.tool) };
}

export function canInstall(choices: readonly ToolChoice[], canChoose: boolean): boolean {
  if (!canChoose) return true;
  return choices.length === 0 || choices.some((c) => c.chosen);
}

export function toolChoices(tools: readonly ToolView[], plugin?: Plugin): ToolChoice[] {
  return tools.filter(t => t.present).map(t => {
    const installed = !!plugin && t.servers.some(s => entryMatches(plugin, s));
    return { tool: t.tool, displayName: t.displayName, chosen: !installed && !t.error,
      ...(installed ? { installed: true, disabled: true, turnedOff: !t.servers.some(s => entryMatches(plugin!, s) && s.enabled) } : {}), ...(t.error ? { disabled: true } : {}) };
  });
}

export function removalChoices(plugin: Plugin, tools: readonly ToolView[]): ToolChoice[] {
  const here = new Set(ourNameIn(plugin, tools));
  return tools
    .filter((t) => here.has(t.tool))
    .map((t) => ({ tool: t.tool, displayName: t.displayName, chosen: true }));
}


export function matchesSearch(plugin: Plugin, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = `${plugin.name} ${plugin.vendor} ${plugin.summary}`.toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

export function connectWords(plugin: Plugin): string {
  switch (plugin.connect) {
    case 'oauth': return 'Signs in through your browser';
    case 'key': return 'Needs an API key';
    default: return 'No sign-in';
  }
}

export function placeWords(plugin: Plugin): string {
  return plugin.transport.kind === 'stdio' || plugin.transport.loopback ? 'Runs on this computer' : 'Runs on the vendor’s servers';
}

export function connectLine(plugin: Plugin): string {
  const place = placeWords(plugin);
  return `${connectWords(plugin)} · ${place.charAt(0).toLowerCase()}${place.slice(1)}`;
}
