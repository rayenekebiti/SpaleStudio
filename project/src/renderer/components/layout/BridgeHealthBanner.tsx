import React, { useEffect, useState } from 'react';
import { startBridgeWatchdog, useBridgeHealthStore } from '../../stores/bridge-health-store';

export const BridgeHealthBanner: React.FC = () => {
  const dead = useBridgeHealthStore((s) => s.dead);
  const since = useBridgeHealthStore((s) => s.since);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { startBridgeWatchdog(); }, []);
  useEffect(() => {
    if (!dead) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [dead]);
  if (!dead) return null;
  const secs = since ? Math.max(0, Math.round((now - since) / 1000)) : 0;
  return (
    <div className="bridge-banner" role="alert">
      <b>SpaleStudio's shell has stopped answering</b>
      <span>
        Nothing you do here reaches the terminals, the agents or the files until it does.
        Checking the connection automatically. If this continues, close SpaleStudio and open it again.
        {secs > 0 ? ` Silent for ${secs}s.` : ''}
      </span>
      <style>{`
        .bridge-banner { display: flex; align-items: baseline; gap: 12px; margin: 0; padding: 8px 14px 8px 12px; border-left: 3px solid var(--danger); background: var(--bg-secondary); color: var(--text-primary); font-size: 13px; line-height: 1.5; }
        .bridge-banner b { flex: 0 0 auto; font-weight: 600; color: var(--danger-text, var(--danger)); }
        .bridge-banner span { flex: 1; min-width: 0; color: var(--text-secondary); }
      `}</style>
    </div>
  );
};
