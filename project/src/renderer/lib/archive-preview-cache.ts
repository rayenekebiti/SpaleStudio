import type JSZip from 'jszip';

export interface ArchiveEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  compressed: number;
  modified: string;
}

export interface ArchiveSource {
  path: string;
  content: string;
  modifiedAt: number;
}

export interface ArchivePreview {
  entries: ArchiveEntry[];
  readBase64?: (path: string) => Promise<string>;
  release: () => void;
}

const keyOf = (path: string) => path.replace(/\\/g, '/').toLowerCase();
const sameSource = (a: ArchiveSource, b: ArchiveSource) =>
  a.content === b.content && a.modifiedAt === b.modifiedAt;

export function safeEntryPath(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (!parts.length || normalized.startsWith('/') || normalized.includes(':')
    || parts.some(part => part === '..' || part === '.' || part.includes('\0'))) {
    throw new Error('The archive contains an unsafe file path.');
  }
  return parts.join('/');
}

export async function extractZipPreview(
  archivePath: string, preview: ArchivePreview, destination: string, only: string | null,
  io: {
    archiveExtractFile: (archive: string, entry: string, destination: string) => Promise<{ success: boolean; error?: string }>;
    fsWriteFileBase64: (path: string, data: string) => Promise<{ success: boolean; error?: string }>;
  },
): Promise<void> {
  const entries = only === null ? preview.entries : preview.entries.filter(entry => entry.path === only);
  if (only !== null && entries.length === 0) throw new Error('That file is no longer in the archive.');
  const paths = entries.map(entry => safeEntryPath(entry.path));
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const path = only === null ? paths[i] : paths[i].split('/').pop()!;
    const result = entry.isDir
      ? await io.archiveExtractFile(archivePath, entry.path, destination)
      : await io.fsWriteFileBase64(destination + '/' + path, await preview.readBase64!(entry.path));
    if (!result.success) throw new Error(result.error || 'Could not extract the file.');
  }
}

export class ArchivePreviewCache {
  private entries = new Map<string, { source: ArchiveSource; promise: Promise<ArchivePreview> }>();

  constructor(private load: (source: ArchiveSource) => Promise<ArchivePreview>,
    private maxEntries = 8, private maxContentChars = 64 * 1024 * 1024) {}

  get(source: ArchiveSource): Promise<ArchivePreview> {
    const key = keyOf(source.path);
    const existing = this.entries.get(key);
    if (existing && sameSource(existing.source, source)) {
      this.entries.delete(key);
      this.entries.set(key, existing);
      return existing.promise;
    }
    this.drop(key);
    const entry = { source, promise: Promise.resolve().then(() => this.load(source)) };
    this.entries.set(key, entry);
    void entry.promise.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    while (this.entries.size > 1 && (this.entries.size > this.maxEntries
      || [...this.entries.values()].reduce((n, e) => n + e.source.content.length, 0) > this.maxContentChars)) {
      this.drop(this.entries.keys().next().value!);
    }
    return entry.promise;
  }

  retain(files: readonly ArchiveSource[]): void {
    const open = new Map(files.map(file => [keyOf(file.path), file]));
    for (const [key, entry] of this.entries) {
      const source = open.get(key);
      if (!source || !sameSource(entry.source, source)) this.drop(key);
    }
  }

  clear(): void { for (const key of this.entries.keys()) this.drop(key); }

  private drop(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    void entry.promise.then(preview => preview.release(), () => {});
  }
}

export async function loadArchivePreview(
  source: ArchiveSource,
  list: (path: string) => Promise<ArchiveEntry[]>,
): Promise<ArchivePreview> {
  if (!source.path.toLowerCase().endsWith('.zip')) {
    return { entries: await list(source.path), release() {} };
  }
  const Zip = (await import('jszip')).default;
  const zip = await Zip.loadAsync(source.content, { base64: true });
  const entries: ArchiveEntry[] = [];
  zip.forEach((path, file) => {
    const data = (file as JSZip.JSZipObject & { _data?: { uncompressedSize?: number; compressedSize?: number } })._data;
    entries.push({ path, name: file.name.split('/').filter(Boolean).pop() || file.name,
      isDir: file.dir, size: data?.uncompressedSize ?? 0, compressed: data?.compressedSize ?? 0,
      modified: file.date?.toISOString() || '' });
  });
  const decoded = new Map<string, Promise<string>>();
  const budget = 16 * 1024 * 1024;
  let retained = 0, released = false;
  return {
    entries,
    readBase64(path) {
      const file = zip.file(path);
      if (!file) return Promise.reject(new Error('That file is no longer in the archive.'));
      const cached = decoded.get(path);
      if (cached) return cached;
      const bytes = entries.find(entry => entry.path === path)?.size ?? 0;
      const result = file.async('base64');
      if (!released && bytes <= budget - retained) {
        retained += bytes;
        decoded.set(path, result);
        void result.catch(() => { if (decoded.get(path) === result) { decoded.delete(path); retained -= bytes; } });
      }
      return result;
    },
    release() { released = true; decoded.clear(); retained = 0; },
  };
}
