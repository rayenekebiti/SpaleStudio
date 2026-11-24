export function emulatorCrashEvent(name: unknown, error?: unknown, launchId?: unknown): { avdName: string; error: string; launchId?: string } | null {
  const event = name && typeof name === 'object'
    ? name as { avdName?: unknown; error?: unknown; launchId?: unknown }
    : { avdName: name, error, launchId };
  if (typeof event.avdName !== 'string' || !event.avdName.trim()) return null;
  return {
    avdName: event.avdName,
    error: typeof event.error === 'string' ? event.error : 'The emulator stopped unexpectedly.',
    ...(typeof event.launchId === 'string' && event.launchId.trim() ? { launchId: event.launchId } : {}),
  };
}
