import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keepsRunningAsServer, serverSwitch } from '../src/renderer/lib/server-switch';
import type { TraySettings } from '../src/shared/spale-settings-types';

const off: TraySettings = { enabled: true, minimizeToTrayOnClose: false, startOnStartup: false, startMinimized: false, detailedNotifications: false };
const turned = (tray: TraySettings, on: boolean): TraySettings => ({ ...tray, ...serverSwitch(on) });

// On is the three settings and the tray they need, all at once, and nothing else changes.
const on = turned(off, true);
assert.deepEqual(on, { ...off, minimizeToTrayOnClose: true, startOnStartup: true, startMinimized: true });
assert.equal(keepsRunningAsServer(on), true);
assert.equal(keepsRunningAsServer(turned({ ...off, enabled: false }, true)), true, 'the tray comes on with it');
// It reads as on only when every one of them is.
for (const key of ['enabled', 'minimizeToTrayOnClose', 'startOnStartup', 'startMinimized'] as const) {
  assert.equal(keepsRunningAsServer({ ...on, [key]: false }), false, `${key} off`);
}
// Off turns the three off again and leaves the tray icon as it was.
assert.deepEqual(turned(on, false), { ...on, minimizeToTrayOnClose: false, startOnStartup: false, startMinimized: false });
assert.equal(keepsRunningAsServer(turned(on, false)), false);

// The switch stands with the tray settings it moves.
const section = readFileSync('src/renderer/components/settings/SystemSection.tsx', 'utf8');
assert.match(section, /label="Keep running as a server"[\s\S]*on=\{keepsRunningAsServer\(tray\)\}[\s\S]*setTray\(serverSwitch\(!keepsRunningAsServer\(tray\)\)\)/);
assert.ok(section.indexOf('label="Keep running as a server"') > section.indexOf('label="Start minimized"'));

console.log('server switch: three tray settings and the tray, moved together, on only when all are');
