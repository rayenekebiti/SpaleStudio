interface StartupMessage { v: 1; kind: 'query' | 'presented'; id: string }
interface StartupChannel {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: StartupMessage): void;
  close(): void;
}
interface StartupSyncPorts {
  isPresented(id: string): boolean;
  presented(id: string): void;
}
const validId = (value: unknown): value is string => typeof value === 'string'
  && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const validScope = (value: unknown): value is string => typeof value === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
function message(value: unknown): value is StartupMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 3 && ['v', 'kind', 'id'].every(key => Object.hasOwn(record, key)) && record.v === 1
    && (record.kind === 'query' || record.kind === 'presented') && validId(record.id);
}
function browserChannel(name: string): StartupChannel | undefined {
  if (typeof window === 'undefined' || typeof window.BroadcastChannel !== 'function') return undefined;
  try { return new window.BroadcastChannel(name); } catch { return undefined; }
}
function freshScope(): string | undefined {
  try { return globalThis.crypto?.randomUUID(); } catch { return undefined; }
}
export function createTerminalStartupSync(ports: StartupSyncPorts,
  options: { scope?: string; channel?: (name: string) => StartupChannel | undefined } = {}) {
  let scope = validScope(options.scope) ? options.scope : freshScope();
  let channel: StartupChannel | undefined;
  let disposed = false;
  const send = (kind: StartupMessage['kind'], id: string) => {
    if (!validId(id)) return;
    const target = ensureChannel();
    try { target?.postMessage({ v: 1, kind, id }); } catch { }
  };
  function ensureChannel(): StartupChannel | undefined {
    if (disposed || !scope) return undefined;
    if (channel) return channel;
    try { channel = (options.channel ?? browserChannel)('spale.terminal-startup.v1.' + scope); }
    catch { return undefined; }
    const active = channel;
    if (channel) channel.onmessage = event => {
      if (disposed || channel !== active || !message(event.data)) return;
      const value = event.data;
      if (value.kind === 'query') {
        if (ports.isPresented(value.id)) send('presented', value.id);
      } else ports.presented(value.id);
    };
    return channel;
  }
  const close = () => {
    if (!channel) return;
    channel.onmessage = null;
    try { channel.close(); } catch { }
    channel = undefined;
  };
  return {
    scope: () => scope,
    adoptScope(value: unknown): void {
      if (disposed || !validScope(value) || value === scope) return;
      close(); scope = value;
    },
    request: (id: string) => send('query', id),
    announce: (id: string) => send('presented', id),
    dispose(): void { disposed = true; close(); },
  };
}
