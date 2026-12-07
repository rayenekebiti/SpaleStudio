import { useEffect, useState } from 'react';
import { useCliInstallStore } from '../stores/cli-install-store';

const FRESH_MS = 60_000;
let known: { at: number; value: Record<string, boolean> } | null = null;
let running: Promise<void> | null = null;
const listeners = new Set<(value: Record<string, boolean>) => void>();

function probe(force: boolean): void {
  if (running || (!force && known && Date.now() - known.at < FRESH_MS)) return;
  running = import('./install-agent-cli').then(({ probeAgentClis }) => probeAgentClis()).then(value => {
    known = { at: Date.now(), value };
    listeners.forEach(listener => listener(value));
  }, () => { }).finally(() => { running = null; });
}

/** Which agent CLIs this computer has, probed once `wanted` turns true and shared by every tile. Null until known. */
export function useInstalledClis(wanted: boolean): Record<string, boolean> | null {
  const [value, setValue] = useState<Record<string, boolean> | null>(() => known?.value ?? null);
  const settled = useCliInstallStore(state => Object.values(state.installs).filter(install => install.phase === 'done').length);
  useEffect(() => {
    if (!wanted) return undefined;
    listeners.add(setValue);
    if (known) setValue(known.value);
    probe(false);
    return () => { listeners.delete(setValue); };
  }, [wanted]);
  useEffect(() => { if (wanted && settled > 0) probe(true); }, [wanted, settled]);
  return value;
}
