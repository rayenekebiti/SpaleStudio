import { useCallback, useEffect, useState } from 'react';
import { probeAgentClis } from '../../lib/install-agent-cli';
import { useCliInstallStore } from '../../stores/cli-install-store';

export function useAgentAvailability(): Record<string, boolean> | null {
  const [available, setAvailable] = useState<Record<string, boolean> | null>(null);
  const installs = useCliInstallStore((s) => s.installs);

  const refresh = useCallback(() => {
    let cancelled = false;
    void probeAgentClis().then((map) => { if (!cancelled) setAvailable(map); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => refresh(), [refresh]);

  const settled = Object.values(installs).filter((i) => i.phase === 'done').length;
  useEffect(() => {
    if (settled > 0) refresh();
  }, [settled, refresh]);

  return available;
}
