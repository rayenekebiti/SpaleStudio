import { emulatorCrashEvent } from '../../android/emulator-events';
import { useAndroidStore, type AndroidDevice } from '../../../stores/android-store';
import { raise } from '../centre';
import {
  emulatorCrashPhrase,
  emulatorGonePhrase,
  emulatorReadyPhrase,
  emulatorUnauthorizedPhrase,
} from '../phrasing';


const seen = new Map<string, AndroidDevice['status']>();

function label(d: AndroidDevice): string {
  return d.avdName || d.model || d.name || d.id;
}

function watchable(d: AndroidDevice): boolean {
  return d.type === 'emulator' || d.type === 'physical';
}

export function wireEmulatorNotifications(): () => void {
  const unsubs: Array<() => void> = [];

  const bridge = window.spalestudio;
  if (bridge?.onAndroidEmulatorCrash) {
    unsubs.push(
      bridge.onAndroidEmulatorCrash((name: unknown, detail: unknown, launchId?: unknown) => {
        const event = emulatorCrashEvent(name, detail, launchId);
        if (!event) return;
        const { avdName, error } = event;
        if (!useAndroidStore.getState().reportEmulatorCrash(avdName, error, event.launchId)) return;
        const phrase = emulatorCrashPhrase(error);
        raise({
          source: 'emulator',
          kind: phrase.kind,
          subject: avdName || 'emulator',
          actor: avdName || 'The emulator',
          predicate: phrase.predicate,
          body: phrase.body,
          target: { surface: 'emulator', entityId: avdName },
        });
      }),
    );
  }

  const scan = (devices: AndroidDevice[], first: boolean): void => {
    const live = new Set<string>();
    for (const d of devices) {
      if (!watchable(d)) continue;
      live.add(d.id);
      const prev = seen.get(d.id);
      seen.set(d.id, d.status);
      if (first || prev === undefined) continue;
      if (prev === d.status) continue;

      if (d.status === 'online' && prev === 'booting') {
        const phrase = emulatorReadyPhrase();
        raise({
          source: 'emulator',
          kind: phrase.kind,
          subject: d.id,
          actor: label(d),
          predicate: phrase.predicate,
          target: { surface: 'emulator', entityId: d.id },
        });
      } else if (d.status === 'unauthorized') {
        const phrase = emulatorUnauthorizedPhrase();
        raise({
          source: 'emulator',
          kind: phrase.kind,
          subject: d.id,
          actor: label(d),
          predicate: phrase.predicate,
          body: phrase.body,
          target: { surface: 'emulator', entityId: d.id },
        });
      }
    }

    for (const [id, status] of seen) {
      if (live.has(id)) continue;
      seen.delete(id);
      if (first) continue;
      if (status !== 'online') continue;
      const phrase = emulatorGonePhrase();
      raise({
        source: 'emulator',
        kind: phrase.kind,
        subject: id,
        actor: id,
        predicate: phrase.predicate,
        target: { surface: 'emulator', entityId: id },
      });
    }
  };

  scan(useAndroidStore.getState().devices, true);

  let lastDevices = useAndroidStore.getState().devices;
  unsubs.push(
    useAndroidStore.subscribe((s) => {
      if (s.devices === lastDevices) return;
      lastDevices = s.devices;
      scan(s.devices, false);
    }),
  );

  return () => { for (const u of unsubs) u(); };
}
