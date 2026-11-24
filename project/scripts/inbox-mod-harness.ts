import { tick, fresh, type Engine, type Bus } from '../claude-mod/spale-root-inbox/hooks/register';

async function main() {
  await new Promise<void>(resolve => process.stdin.once('data', () => resolve()));
  process.stdin.destroy();
  const bus: Bus = { url: process.env.SPALE_BUS_URL ?? '', token: process.env.SPALE_BUS_TOKEN ?? '', agent: process.env.SPALE_AGENT_ID ?? '' };
  const submitted: string[] = [];
  let records: Record<string, never> | undefined;
  let version = 0;
  const api: Engine = {
    env: { get: async name => process.env[name] },
    clock: { every: () => ({}) },
    http: {
      fetch: async (url, init) => {
        const r = await fetch(url, { method: init?.method, headers: init?.headers, body: init?.body });
        return { ok: r.ok, status: r.status, text: await r.text() };
      },
    },
    state: {
      get: async () => ({ value: records, version }),
      set: async (_ref, value, options) => {
        if (options?.ifVersion !== undefined && options.ifVersion !== version) return { isSet: false, version };
        records = value as never; version++;
        return { isSet: true, version };
      },
    },
    prompt: { submit: async ({ text }) => { submitted.push(text); return { text }; } },
  };
  const mod = fresh();
  const ticks = Number(process.env.INBOX_TICKS ?? '4');
  for (let i = 0; i < ticks && !mod.stopped; i++) {
    await tick(api, bus, mod);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  process.stdout.write(JSON.stringify({ submitted, stopped: mod.stopped }) + '\n');
}

main().catch(error => { process.stdout.write(JSON.stringify({ error: String(error) }) + '\n'); process.exit(1); });
