import { useEffect } from 'react';
import { useRunnerStore } from '../stores/runner-store';

export function useRunnerFeed(): void {
  useEffect(() => {
    const unsub = window.spalestudio.onTerminalData((id, data) => {
      useRunnerStore.getState().feedTerminalOutput(id, data);
    });
    return unsub;
  }, []);
}
