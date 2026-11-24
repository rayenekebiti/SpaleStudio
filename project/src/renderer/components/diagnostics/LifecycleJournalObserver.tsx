import { useLayoutEffect } from 'react';
import { observeLifecycle, type LifecycleSources } from '../../lib/observe-lifecycle';
export function LifecycleJournalObserver({sources:s}: {sources:LifecycleSources}):null {
 useLayoutEffect(()=>observeLifecycle(s,import.meta.env.DEV?window:undefined,window),[s.rows,s.terminals,s.dock,s.floating,s.project,s.destination,s.launch,s.settings,s.swarm,s.terminalCloses]);
 return null;
}
