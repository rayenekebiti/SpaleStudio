import type { TraySettings } from '../../shared/spale-settings-types';

// "Keep running as a server" is not a setting of its own: it is three tray settings moved together (start at
// sign-in, start with no window, stay running when the window is closed), and the tray they all need to come
// back to the window. It reads as on only when all of them are.

export function keepsRunningAsServer(tray: TraySettings): boolean {
  return tray.enabled && tray.startOnStartup && tray.startMinimized && tray.minimizeToTrayOnClose;
}

/** What turning the switch on or off sets. Off leaves the tray icon as it is: it was a setting before the switch. */
export function serverSwitch(on: boolean): Partial<TraySettings> {
  return on
    ? { enabled: true, startOnStartup: true, startMinimized: true, minimizeToTrayOnClose: true }
    : { startOnStartup: false, startMinimized: false, minimizeToTrayOnClose: false };
}
