import type { useAndroidStore } from '../../stores/android-store';

type DeviceLabelState = Pick<ReturnType<typeof useAndroidStore.getState>,
  'activeOwnerScope' | 'emulatorOwnerStates' | 'devices' | 'avdOwners'>;

const cleanName = (name?: string): string =>
  name?.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() ?? '';
const avdLabel = (name?: string): string => cleanName(name).replace(/_/g, ' ');

export function emulatorSidebarLabel(state: DeviceLabelState, scope: string): string {
  const idle = 'Emulator';
  const owner = state.emulatorOwnerStates[scope];
  if (state.activeOwnerScope !== scope || !owner || owner.previewManuallyStopped) return idle;
  const boot = owner.emulatorBoot;
  if (boot?.status === 'failed') return idle;
  const belongsElsewhere = (avdName?: string) =>
    !!avdName && !!state.avdOwners[avdName] && state.avdOwners[avdName] !== scope;
  if (boot && (boot.status === 'starting' || boot.status === 'booting')) {
    const name = avdLabel(boot.avdName);
    return name && !belongsElsewhere(boot.avdName) ? `Emulator · ${name}` : idle;
  }
  const device = state.devices.find(d => d.id === owner.selectedDeviceId && d.status === 'online');
  if (!device) return idle;
  if (device.type === 'physical') {
    const name = cleanName(device.name) || cleanName(device.model);
    return name ? `Phone · ${name}` : 'Phone';
  }
  const avdName = device.avdName || (boot?.deviceId === device.id ? boot.avdName : undefined);
  if (belongsElsewhere(avdName)) return idle;
  const name = avdLabel(avdName) || cleanName(device.name) || cleanName(device.model);
  return name ? `Emulator · ${name}` : idle;
}
