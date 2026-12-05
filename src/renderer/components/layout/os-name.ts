export type OsName = 'Windows' | 'macOS' | 'Linux';

export interface UaData {
  platform?: string | null;
}

export function osName(
  platform?: string | null,
  uaData?: UaData | null,
): OsName | null {
  const hint = (uaData?.platform ?? '').trim().toLowerCase();
  if (hint) {
    if (hint === 'windows') return 'Windows';
    if (hint === 'macos' || hint === 'mac os x' || hint === 'mac os') return 'macOS';
    if (hint === 'linux') return 'Linux';
    return null;
  }

  const p = (platform ?? '').trim().toLowerCase();
  if (!p) return null;
  if (p.startsWith('win')) return 'Windows';
  if (p.startsWith('mac')) return 'macOS';
  if (p === 'linux' || p.startsWith('linux x86') || p.startsWith('linux i6') || p.startsWith('x11')) return 'Linux';
  return null;
}
