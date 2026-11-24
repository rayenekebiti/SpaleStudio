import type { ITerminalOptions } from '@xterm/xterm';

const ON_WINDOWS = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);

export const PTY_HOST: NonNullable<ITerminalOptions['windowsPty']> = ON_WINDOWS
  ? { backend: 'conpty', buildNumber: 21376 }
  : {};
