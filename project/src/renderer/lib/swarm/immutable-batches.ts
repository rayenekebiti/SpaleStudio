export async function orderImmutableKeys(input: {
  keys: string[];
  alive: () => boolean;
  unseen: (keys: string[]) => Promise<string[]>;
  read: (keys: string[]) => Promise<Array<string | null>>;
  timestamp: (text: string) => number | null;
  remembered: (key: string) => void;
}): Promise<string[]> {
  const rows: Array<{ key: string; at: number }> = [];
  for (let offset = 0; offset < input.keys.length && input.alive(); offset += 32) {
    const candidates = input.keys.slice(offset, offset + 32);
    const unseen = new Set(await input.unseen(candidates));
    if (!input.alive()) return [];
    for (const key of candidates) if (!unseen.has(key)) input.remembered(key);
    const keys = candidates.filter(key => unseen.has(key));
    if (!keys.length) continue;
    const texts = await input.read(keys);
    if (!input.alive()) return [];
    for (let i = 0; i < keys.length; i++) {
      if (texts[i] == null) continue;
      try { const at = input.timestamp(texts[i]!); if (at !== null) rows.push({ key: keys[i], at }); }
      catch { }
    }
  }
  return rows.sort((a,b) => a.at-b.at).map(row => row.key);
}

export async function deliverImmutableBatches<T>(input: {
  keys: string[];
  alive: () => boolean;
  unseen: (keys: string[]) => Promise<string[]>;
  read: (keys: string[]) => Promise<Array<string | null>>;
  parse: (text: string) => T | null;
  compare: (a: T, b: T) => number;
  deliver: (values: T[]) => Promise<boolean | void>;
  commit?: () => Promise<void>;
  acknowledge: (keys: string[]) => Promise<void>;
  remembered: (key: string) => void;
}): Promise<boolean> {
  let delivered = false;
  for (let offset = 0; offset < input.keys.length && input.alive(); offset += 32) {
    const candidates = input.keys.slice(offset, offset + 32);
    const unseen = new Set(await input.unseen(candidates));
    if (!input.alive()) break;
    for (const key of candidates) if (!unseen.has(key)) input.remembered(key);
    const keys = candidates.filter(key => unseen.has(key));
    if (!keys.length) continue;
    const texts = await input.read(keys);
    if (!input.alive()) break;
    const parsed: Array<{ key: string; value: T }> = [];
    for (let i = 0; i < keys.length; i++) {
      if (texts[i] === null || texts[i] === undefined) continue;
      try { const value = input.parse(texts[i]!); if (value !== null) parsed.push({ key: keys[i], value }); }
      catch { }
    }
    if (!parsed.length) continue;
    parsed.sort((a, b) => input.compare(a.value, b.value));
    if (await input.deliver(parsed.map(row => row.value)) === false || !input.alive()) break;
    await input.commit?.();
    if (!input.alive()) break;
    await input.acknowledge(parsed.map(row => row.key));
    for (const row of parsed) input.remembered(row.key);
    delivered = true;
  }
  return delivered;
}
