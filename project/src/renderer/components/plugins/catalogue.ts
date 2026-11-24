import raw from './catalogue.json';
import type { PluginInput } from './plugin-configuration';



export const PLUGIN_MARKS = [
  'tasks', 'monitor', 'notes', 'payments', 'repo', 'docs', 'browser', 'database',
] as const;
export type PluginMarkKind = (typeof PLUGIN_MARKS)[number];

export const PLUGIN_LOGOS = [
  'cloudflare', 'github', 'linear', 'notion', 'sentry', 'shopify', 'slack', 'stripe', 'supabase', 'vercel',
  'x', 'apollo', 'vidiq', 'higgsfield', 'fal', 'youtube', 'revenuecat', 'gmail', 'resend',
  'metaads', 'googleads', 'blender', 'unreal', 'unity', 'quickbooks',
] as const;
export type PluginLogoKind = (typeof PLUGIN_LOGOS)[number];

export type ConnectKind = 'oauth' | 'key' | 'none';

export const ALLOWED_LAUNCHERS = ['npx', 'uvx', 'node', 'python'] as const;
export type Launcher = (typeof ALLOWED_LAUNCHERS)[number];

export interface RemoteTransport {
  kind: 'http' | 'sse';
  url: string;
  loopback?: true;
}

export interface LocalTransport {
  kind: 'stdio';
  launcher: string;
  package: string;
  version: string;
  args: string[];
  source?: string;
  env?: Record<string, string>;
}

export type PluginTransport = RemoteTransport | LocalTransport;

export interface PluginKeySpec {
  name: string;
  label: string;
  where: 'env' | 'header';
  field: string;
  prefix?: 'Bearer ';
  help: string;
}

export interface Plugin {
  id: string;
  name: string;
  vendor: string;
  server: string;
  mark: PluginMarkKind;
  logo?: PluginLogoKind;
  summary: string;
  docs: string;
  connect: ConnectKind;
  note?: string;
  key?: PluginKeySpec;
  transport: PluginTransport;
  setup?: string[];
  inputs?: PluginInput[];
}

export interface RejectedEntry {
  id: string;
  reason: string;
}

export interface CatalogueRead {
  plugins: Plugin[];
  rejected: RejectedEntry[];
}


const SECRET_OPEN = '${spale:secret:';

export function secretRef(keyName: string): string {
  return `${SECRET_OPEN}${keyName}}`;
}

export function secretRefName(text: string): string | null {
  if (text.startsWith('Bearer ')) text = text.slice('Bearer '.length);
  if (!text.startsWith(SECRET_OPEN) || !text.endsWith('}')) return null;
  const name = text.slice(SECRET_OPEN.length, -1);
  return name.length > 0 && !name.includes('}') ? name : null;
}


const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const VERSION = /^[0-9][A-Za-z0-9.+-]{0,31}$/;
const SHELL_META = /[&|;<>^`$(){}[\]!"'\\%\s\x00-\x1f]/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v : null;
}

function readTransport(v: unknown, fail: (why: string) => null, inputs: PluginInput[] = []): PluginTransport | null {
  if (!isRecord(v)) return fail('no transport');
  const kind = v.kind;

  if (kind === 'http' || kind === 'sse') {
    const url = text(v.url);
    if (!url) return fail('no url');
    let parsed: URL;
    try { parsed = new URL(url); } catch { return fail('invalid url'); }
    if (parsed.username || parsed.password || parsed.hash) return fail('url contains credentials or a fragment');
    const loopback = v.loopback === true && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/mcp$/.test(url) && Number(parsed.port) <= 65535;
    if (parsed.protocol !== 'https:' && !loopback) return fail('url is not https: ' + url);
    if (v.loopback !== undefined && !loopback) return fail('loopback requires the literal 127.0.0.1 MCP endpoint');
    return { kind, url, ...(loopback ? { loopback: true as const } : {}) };
  }

  if (kind === 'stdio') {
    const launcher = v.launcher;
    const selectedHost = launcher === 'configured-host' && inputs.some(i => i.target === 'command');
    if (typeof launcher !== 'string' || (!(ALLOWED_LAUNCHERS as readonly string[]).includes(launcher) && !selectedHost)) {
      return fail(`launcher is not on the allowlist: ${String(launcher)}`);
    }
    const pkg = text(v.package);
    if (!pkg) return fail('no package');
    const version = text(v.version);
    if (!version) return fail('no version — a local server must be pinned');
    if (selectedHost ? version !== 'host' : !VERSION.test(version)) return fail(`version is not an exact version: ${version}`);
    if (!Array.isArray(v.args) || v.args.some((a) => typeof a !== 'string')) return fail('args must be strings');
    const args = v.args as string[];
    for (const a of args) {
      if (a.length === 0) return fail('an empty argument');
      if (SHELL_META.test(a)) return fail(`argument means something to a shell: ${a}`);
    }
    let source: string | undefined;
    if (v.source !== undefined) {
      if (typeof v.source !== 'string' || !/^git\+https:\/\/(?:github\.com|projects\.blender\.org)\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:@|#)[a-f0-9]{40}(?:#subdirectory=mcp)?$/.test(v.source)) return fail('source must be an HTTPS repository pinned to a full commit');
      source = v.source;
      const expected = launcher === 'npx' && pkg === '@qboapi/qbo-mcp-server'
        ? ['-y', '--package', source, 'qbo-mcp-server']
        : launcher === 'uvx' && pkg === 'blender-mcp'
          ? ['--with', 'mcp==1.30.0', '--from', source, 'blender-mcp'] : null;
      if (!expected || JSON.stringify(args) !== JSON.stringify(expected)) return fail('source pin is not in the approved argv');
    }
    if ((launcher === 'npx' || launcher === 'uvx') && !source && !args.includes(pkg + '@' + version)) {
      return fail(`the pinned ${pkg}@${version} is not in the argv`);
    }
    const env: Record<string, string> = {};
    if (v.env !== undefined) {
      if (!isRecord(v.env)) return fail('env must be a map');
      for (const [field, value] of Object.entries(v.env)) {
        if (!FIELD.test(field) || /^(?:PATH|NODE_OPTIONS|PYTHONPATH|PYTHONHOME|LD_PRELOAD|DYLD_)/i.test(field)
          || typeof value !== 'string' || /[\x00-\x1f]/.test(value) || value.includes('$' + '{')) return fail('unsafe launch environment');
        env[field] = value;
      }
    }
    return { kind, launcher, package: pkg, version, args, ...(source ? { source } : {}), ...(Object.keys(env).length ? { env } : {}) };
  }

  return fail(`unknown transport: ${String(kind)}`);
}

function readKey(v: unknown, server: string, fail: (why: string) => null): PluginKeySpec | null {
  if (!isRecord(v)) return fail('no key block');
  const name = text(v.name);
  if (name !== `pluginKey:${server}`) return fail(`key name must be pluginKey:${server}`);
  const label = text(v.label);
  const help = text(v.help);
  const field = text(v.field);
  if (!label) return fail('key has no label');
  if (!help) return fail('key has no help');
  if (!field || !FIELD.test(field)) return fail(`key field is not a plain name: ${String(v.field)}`);
  if (v.where !== 'env' && v.where !== 'header') return fail(`key goes nowhere known: ${String(v.where)}`);
  if (v.prefix !== undefined && (v.prefix !== 'Bearer ' || v.where !== 'header' || field !== 'Authorization')) {
    return fail('key prefix must be Bearer for an Authorization header');
  }
  return { name, label, where: v.where, field, help, ...(v.prefix === 'Bearer ' ? { prefix: v.prefix } : {}) };
}

export function readCatalogue(doc: unknown): CatalogueRead {
  const plugins: Plugin[] = [];
  const rejected: RejectedEntry[] = [];
  if (!isRecord(doc) || !Array.isArray(doc.plugins)) {
    return { plugins, rejected: [{ id: '', reason: 'the catalogue has no plugins array' }] };
  }

  const seenIds = new Set<string>();
  const seenServers = new Set<string>();

  for (const entry of doc.plugins) {
    const idText = isRecord(entry) && typeof entry.id === 'string' ? entry.id : '';
    let why: string | null = null;
    const fail = (reason: string): null => { why ??= reason; return null; };

    const read = (): Plugin | null => {
      if (!isRecord(entry)) return fail('not an object') as null;
      if (!SLUG.test(idText)) return fail(`id is not a slug: ${idText}`) as null;
      if (seenIds.has(idText)) return fail('a second entry with this id') as null;

      const server = text(entry.server);
      if (!server || !SLUG.test(server)) return fail(`server name is not a slug: ${String(entry.server)}`) as null;
      if (seenServers.has(server)) return fail(`a second entry writing the server "${server}"`) as null;

      const name = text(entry.name);
      const vendor = text(entry.vendor);
      const summary = text(entry.summary);
      const docs = text(entry.docs);
      if (!name) return fail('no name') as null;
      if (!vendor) return fail('no vendor') as null;
      if (!summary) return fail('no summary') as null;
      if (!docs || !docs.startsWith('https://')) return fail(`docs link is not https: ${String(entry.docs)}`) as null;

      const mark = entry.mark;
      if (typeof mark !== 'string' || !(PLUGIN_MARKS as readonly string[]).includes(mark)) {
        return fail(`unknown mark: ${String(mark)}`) as null;
      }

      let logo: PluginLogoKind | undefined;
      if (entry.logo !== undefined) {
        if (typeof entry.logo !== 'string' || !(PLUGIN_LOGOS as readonly string[]).includes(entry.logo)) {
          return fail(`unknown logo: ${String(entry.logo)}`) as null;
        }
        logo = entry.logo as PluginLogoKind;
      }

      const connect = entry.connect;
      if (connect !== 'oauth' && connect !== 'key' && connect !== 'none') {
        return fail(`unknown connect: ${String(connect)}`) as null;
      }

      const inputs: PluginInput[] = [];
      if (entry.inputs !== undefined) {
        if (!Array.isArray(entry.inputs) || entry.inputs.length > 4) return fail('invalid setup fields');
        const seen = new Set<string>();
        for (const input of entry.inputs) {
          if (!isRecord(input) || typeof input.id !== 'string' || !SLUG.test(input.id) || seen.has(input.id)
            || !text(input.label) || !text(input.help) || !['file', 'identifier'].includes(String(input.kind))
            || !['command', 'env'].includes(String(input.target))) return fail('invalid setup field');
          seen.add(input.id);
          if (input.target === 'command' && (idText !== 'unity' || input.kind !== 'file'
            || JSON.stringify(input.fileNames) !== JSON.stringify(['relay_win.exe', 'relay_mac_arm64', 'relay_mac_x64', 'relay_linux']))) return fail('unapproved host executable');
          if (input.target === 'env') {
            const fields = idText === 'googleads' ? { project: ['GOOGLE_PROJECT_ID', 'identifier'], credentials: ['GOOGLE_APPLICATION_CREDENTIALS', 'file'] }
              : idText === 'quickbooks' ? { tokens: ['QUICKBOOKS_TOKEN_STORE_PATH', 'file'] } : {};
            const expected = (fields as Record<string, string[]>)[input.id];
            if (!expected || input.field !== expected[0] || input.kind !== expected[1]) return fail('unapproved setup environment');
          }
          inputs.push(input as unknown as PluginInput);
        }
      }
      const transport = readTransport(entry.transport, fail, inputs);
      if (!transport) return null;
      if (inputs.length && transport.kind !== 'stdio') return fail('setup fields require a local server');
      if (transport.kind !== 'stdio' && transport.loopback && connect !== 'none') return fail('loopback endpoints cannot receive cloud credentials');

      let key: PluginKeySpec | undefined;
      if (connect === 'key') {
        const parsed = readKey(entry.key, server, fail);
        if (!parsed) return null;
        if (parsed.where === 'header' && transport.kind === 'stdio') return fail('a local server cannot take a header') as null;
        if (parsed.where === 'env' && transport.kind !== 'stdio') return fail('a remote server cannot take an env var') as null;
        key = parsed;
      } else if (entry.key !== undefined) {
        return fail('a key block on an entry that says it needs no key') as null;
      }

      const setup = entry.setup;
      if (setup !== undefined && (!Array.isArray(setup) || setup.some(s => !text(s)))) return fail('invalid setup steps');
      const note = typeof entry.note === 'string' && entry.note.trim() ? entry.note : undefined;
      return {
        id: idText, name, vendor, server, mark: mark as PluginMarkKind, logo,
        summary, docs, connect, note, key, transport, ...(setup ? { setup: setup as string[] } : {}), ...(inputs.length ? { inputs } : {}),
      };
    };

    const plugin = read();
    if (plugin) {
      seenIds.add(plugin.id);
      seenServers.add(plugin.server);
      plugins.push(plugin);
    } else {
      rejected.push({ id: idText, reason: why ?? 'refused' });
    }
  }

  return { plugins, rejected };
}

const loaded = readCatalogue(raw as unknown);

export const CATALOGUE: readonly Plugin[] = Object.freeze(loaded.plugins);

export const CATALOGUE_REJECTED: readonly RejectedEntry[] = Object.freeze(loaded.rejected);
