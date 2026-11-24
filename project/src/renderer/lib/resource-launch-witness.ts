import type { TerminalCreateOptions } from '../../shared/types';

export function freezeQueuedLaunch(payload: TerminalCreateOptions): TerminalCreateOptions {
  const snapshot = JSON.parse(JSON.stringify(payload)) as TerminalCreateOptions;
  const freeze = (value: unknown): void => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  freeze(snapshot);
  return snapshot;
}
