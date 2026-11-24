import React, { useEffect, useRef, useState } from 'react';
import type { AgentSpeed as Speed } from '../../../shared/types';
import { speedLabel, speedTitle } from '../../lib/swarm/usage';
import './held-messages.css';

const AFTER_TURN_MS = 1_500;
const WHILE_WORKING_MS = 30_000;

function useAgentSpeed(cli: string, nativeId: string | null | undefined, rootPath: string, busy: boolean): Speed | null {
  const [speed, setSpeed] = useState<Speed | null>(null);
  const read = useRef<() => void>(() => {});
  useEffect(() => {
    setSpeed(null);
    let alive = true;
    read.current = () => {
      if (!nativeId || !window.spalestudio.agentUsageBatch) return;
      void window.spalestudio.agentUsageBatch(rootPath, [{ agentId: 'speed', cli, nativeId, startedAt: Date.now() }]).then(out => {
        const row = out?.agents?.[0];
        if (alive && row && !row.nativeId && row.usage?.speed) setSpeed(row.usage.speed);
      }).catch(() => {});
    };
    read.current();
    return () => { alive = false; read.current = () => {}; };
  }, [cli, nativeId, rootPath]);
  useEffect(() => {
    const timer = busy ? setInterval(() => read.current(), WHILE_WORKING_MS) : setTimeout(() => read.current(), AFTER_TURN_MS);
    return () => { clearInterval(timer as ReturnType<typeof setInterval>); clearTimeout(timer as ReturnType<typeof setTimeout>); };
  }, [busy]);
  return speed;
}

export const AgentSpeed: React.FC<{ cli: string; nativeId?: string | null; rootPath: string; busy: boolean }> = ({ cli, nativeId, rootPath, busy }) => {
  const speed = useAgentSpeed(cli, nativeId, rootPath, busy);
  if (!speed) return null;
  return <span className="agent-speed" title={speedTitle(speed)}>{speedLabel(speed)}</span>;
};
