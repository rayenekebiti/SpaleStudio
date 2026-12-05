import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { SwarmMessage, SwarmRecord } from '../../lib/swarm/types';
import { historyCall, historyProject } from '../../lib/swarm/history';
import { useToastStore } from '../../stores/toast-store';

export function SwarmMessageCopy({ message, swarm }: { message: SwarmMessage; swarm?: Pick<SwarmRecord, 'projectId' | 'workspaceId'> }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      let text = message.content;
      if (message.historyLarge) {
        if (!swarm) throw new Error('Open saved message history to copy the full message.');
        const result = await historyCall('message', { projectId: historyProject(swarm.projectId), workspaceId: swarm.workspaceId, id: message.id });
        const full = result.message as SwarmMessage | null;
        if (!full || full.id !== message.id || typeof full.content !== 'string') throw new Error('The full saved message is unavailable.');
        text = full.content;
      }
      await window.spalestudio.clipboardWriteText(text);
      clearTimeout(timer.current);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), 1600);
    } catch (error) {
      useToastStore.getState().addToast('error', error instanceof Error ? error.message : 'Could not copy this message.');
    } finally { setBusy(false); }
  };
  return <button type="button" className="ssc-message-action" title={copied ? 'Copied' : 'Copy message'}
    aria-label={copied ? 'Copied' : 'Copy message'} disabled={busy}
    onClick={event => { event.stopPropagation(); void copy(); }}>
    {copied ? <Check size={13} /> : <Copy size={13} />}
  </button>;
}
