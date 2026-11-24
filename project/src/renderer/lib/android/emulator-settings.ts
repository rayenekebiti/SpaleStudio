export interface EmulatorSettings {
  ramMb: number;
  cpuCores: number;
  gpuMode: string;
  gpuAdapter: string;
  profile: string;
}

export const DEFAULT_EMULATOR_SETTINGS: EmulatorSettings = {
  ramMb: 2048, cpuCores: 2, gpuMode: 'auto', gpuAdapter: 'auto', profile: 'custom',
};

const GPU_MODES = new Set(['auto', 'host', 'software', 'lavapipe', 'swiftshader', 'swangle', 'swiftshader_indirect', 'angle_indirect', 'off']);
export const isSoftwareEmulatorMode = (mode: string) => !['auto', 'host', 'off'].includes(mode);

export interface EmulatorGpuAdapter {
  id: string;
  name: string;
  vendorId: number;
  deviceType: 'integrated' | 'discrete' | 'other';
}

const adapterName = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || /[\p{Cc}]/u.test(name) || new TextEncoder().encode(name).length > 256) return null;
  return name;
};

export function readEmulatorGpuAdapters(value: unknown): { adapters: EmulatorGpuAdapter[]; error: string | null } {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const error = typeof record.error === 'string' && record.error.trim() ? record.error : null;
  if (!Array.isArray(record.adapters)) return { adapters: [], error: error || 'Graphics adapters could not be detected.' };
  const adapters: EmulatorGpuAdapter[] = [];
  for (const item of record.adapters) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const name = adapterName(a.name);
    if (!name || /^[0-9]/.test(name) || name.toLowerCase() === 'auto' || a.id !== name || typeof a.vendorId !== 'number' || !Number.isSafeInteger(a.vendorId) || a.vendorId < 0 || a.vendorId > 0xffffffff) continue;
    adapters.push({ id: name, name, vendorId: a.vendorId, deviceType: a.deviceType === 'integrated' || a.deviceType === 'discrete' ? a.deviceType : 'other' });
  }
  return { adapters: adapters.filter(a => adapters.filter(b => b.name.toLowerCase().includes(a.name.toLowerCase())).length === 1), error };
}
const integer = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) ? Math.max(min, Math.min(max, value)) : fallback;

export function normalizeEmulatorSettings(value: unknown): EmulatorSettings {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    ramMb: integer(record.ramMb, 2048, 512, 65536),
    cpuCores: integer(record.cpuCores, 2, 1, 64),
    gpuMode: typeof record.gpuMode === 'string' && GPU_MODES.has(record.gpuMode) ? record.gpuMode : 'auto',
    gpuAdapter: adapterName(record.gpuAdapter) || 'auto',
    profile: typeof record.profile === 'string' && record.profile.length <= 64 && /^[a-zA-Z0-9-]+$/.test(record.profile) ? record.profile : 'custom',
  };
}

export function loadEmulatorPreferences(value: unknown): EmulatorSettings {
  if (value && typeof value === 'object' && typeof (value as { error?: unknown }).error === 'string') {
    throw new Error((value as { error: string }).error || 'The saved emulator settings could not be loaded.');
  }
  return normalizeEmulatorSettings(value);
}

export function emulatorHardwareLimits(hardware: { totalRamMb?: number; cpuCores?: number } | null) {
  const total = hardware?.totalRamMb;
  const ramMb = typeof total === 'number' && Number.isFinite(total) && total > 0
    ? Math.max(1024, Math.min(65536, Math.floor((total - 4096) / 512) * 512)) : 16384;
  return { ramMb, cpuCores: integer(hardware?.cpuCores, 8, 1, 64) };
}

export function emulatorSettingPercent(value: number, min: number, max: number): number {
  return max > min ? Math.max(0, Math.min(100, (value - min) / (max - min) * 100)) : 0;
}

export async function saveEmulatorPreferences(
  settings: EmulatorSettings,
  save: (settings: EmulatorSettings) => Promise<unknown>,
): Promise<EmulatorSettings> {
  const requested = normalizeEmulatorSettings(settings);
  const result = await save(requested) as { ok?: boolean; settings?: unknown; error?: unknown } | null;
  if (result?.ok !== true) {
    throw new Error(typeof result?.error === 'string' && result.error.trim()
      ? result.error : 'The emulator settings could not be saved. Try again.');
  }
  const persisted = normalizeEmulatorSettings(result.settings ?? requested);
  if (requested.gpuAdapter !== 'auto' && (!result.settings || persisted.gpuAdapter !== requested.gpuAdapter)) {
    throw new Error('The emulator did not confirm the selected graphics adapter. Reload settings and try again.');
  }
  return persisted;
}
