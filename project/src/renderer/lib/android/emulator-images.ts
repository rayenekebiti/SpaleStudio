export interface SystemImageInput {
  id: string;
  apiLevel: string | number;
  installed: boolean;
  abi?: string;
  tag?: string;
  arch?: string;
  variant?: string;
}

export interface SystemImage extends SystemImageInput {
  arch: string;
  variant: string;
}

export interface DeviceProfile {
  id: string;
  name?: string;
  category?: string;
  manufacturer?: string;
  screenSize?: string;
}

export function normalizeSystemImage(image: SystemImageInput): SystemImage {
  return { ...image, arch: image.arch ?? image.abi ?? '', variant: image.variant ?? image.tag ?? '' };
}

type ImageCategory = 'standard' | 'wear' | 'tv' | 'automotive';

function imageCategory(value: string): ImageCategory {
  if (/automotive/i.test(value)) return 'automotive';
  if (/wear/i.test(value)) return 'wear';
  if (/(?:^|[^a-z])tv(?:$|[^a-z])/i.test(value)) return 'tv';
  return 'standard';
}

export function filterImagesForProfile(images: SystemImage[], profile?: DeviceProfile | string): SystemImage[] {
  const profileText = typeof profile === 'string' ? profile : [profile?.id, profile?.name, profile?.category].filter(Boolean).join(' ');
  const category = imageCategory(profileText);
  return images.filter(image => imageCategory(image.variant ?? image.tag ?? '') === category);
}

export function sortSystemImages(images: SystemImage[], compatibleArchs?: readonly string[]): SystemImage[] {
  const group = (image: SystemImage) => (compatibleArchs && !compatibleArchs.includes(image.arch) ? 2 : 0) + (image.installed ? 0 : 1);
  const api = (image: SystemImage) => Number.parseInt(String(image.apiLevel), 10) || 0;
  return [...images].sort((a, b) => group(a) - group(b) || api(b) - api(a) || a.id.localeCompare(b.id));
}

export async function withEmulatorDataTimeout<T>(query: () => Promise<T>, label: string, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(query),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out. Please retry.`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
