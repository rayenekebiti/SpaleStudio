import type { SwarmRecord } from './types';
import { basename, joinPath, swarmPaths, swarmScopeOf } from './scope';
import { classifyMessageLink } from './message-links';

export const MAX_CHAT_IMAGES = 10;
export const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_CHAT_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const MIMES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif' };

export interface ChatImageDraft {
  id: string;
  name: string;
  size: number;
  mime: string;
  file?: File;
  sourcePath?: string;
}

export function chatImageMime(name: string, type?: string): string | undefined {
  return MIMES[name.split('.').pop()?.toLowerCase() ?? ''] ?? Object.values(MIMES).find(m => m === type);
}

export function validateChatImages(images: readonly Pick<ChatImageDraft, 'size'>[]): void {
  if (images.length > MAX_CHAT_IMAGES) throw new Error(`Attach up to ${MAX_CHAT_IMAGES} images per message.`);
  if (images.some(i => !Number.isSafeInteger(i.size) || i.size <= 0)) throw new Error('An image is empty or has an invalid size.');
  if (images.reduce((n, i) => n + i.size, 0) > MAX_CHAT_IMAGE_BYTES) throw new Error('Images in one message must fit within 20 MiB.');
}

export function chatImageFileName(image: Pick<ChatImageDraft, 'id' | 'mime'>): string {
  const extension = Object.keys(MIMES).find(ext => MIMES[ext] === image.mime);
  if (!extension || !/^[\w-]{1,100}$/.test(image.id)) throw new Error('Invalid image attachment.');
  return `pasted-${image.id}.${extension}`;
}

export function draftChatImage(file: File): ChatImageDraft {
  const mime = chatImageMime(file.name, file.type);
  if (!mime) throw new Error(`Unsupported image: ${file.name}. Use PNG, JPEG, GIF, WebP, BMP or AVIF.`);
  const image = { id: `${Date.now()}-${crypto.randomUUID()}`, name: file.name, size: file.size, mime, file };
  validateChatImages([image]);
  return image;
}

export async function pickChatImage(path: string): Promise<ChatImageDraft> {
  const mime = chatImageMime(path);
  if (!mime) throw new Error(`Unsupported image: ${basename(path)}.`);
  const stat = await window.spalestudio.fsStat(path);
  if (!stat.exists || !stat.isFile) throw new Error(`Image not found: ${path}`);
  const image = { id: `${Date.now()}-${crypto.randomUUID()}`, name: basename(path), size: stat.size, mime, sourcePath: path };
  validateChatImages([image]);
  return image;
}

export function chatImageBody(paths: readonly string[], text: string): string {
  return [...paths.map(path => `Slika: ${path}`), text.trim()].filter(Boolean).join('\n');
}

export function chatImagePaths(body: string): string[] {
  const paths: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^\s*Slika:\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    const link = classifyMessageLink(match[1]);
    if (link?.kind === 'path' && !link.line && chatImageMime(link.path) && !paths.includes(link.path)) paths.push(link.path);
    if (paths.length === MAX_CHAT_IMAGES) break;
  }
  return paths;
}

export async function saveChatImages(swarm: SwarmRecord, images: readonly ChatImageDraft[]): Promise<string[]> {
  validateChatImages(images);
  const folder = joinPath(swarmPaths(swarm.rootPath, swarmScopeOf(swarm)).swarm, 'images');
  const paths: string[] = [];
  let bytesSoFar = 0;
  for (const image of images) {
    let base64: string;
    let size: number;
    if (image.file) {
      const bytes = new Uint8Array(await image.file.arrayBuffer());
      size = bytes.length;
      let binary = '';
      for (let i = 0; i < size; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      base64 = btoa(binary);
    } else if (image.sourcePath) {
      const stat = await window.spalestudio.fsStat(image.sourcePath);
      if (!stat.isFile || stat.size > MAX_CHAT_IMAGE_BYTES - bytesSoFar) throw new Error(`Image changed or is too large: ${image.name}`);
      const read = await window.spalestudio.fsReadFile(image.sourcePath);
      if (read.encoding !== 'base64') throw new Error(`Could not read image bytes: ${image.name}`);
      base64 = read.content;
      size = Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
    } else throw new Error(`Image has no source: ${image.name}`);
    bytesSoFar += size;
    if (size <= 0 || bytesSoFar > MAX_CHAT_IMAGE_BYTES) throw new Error('Images in one message must fit within 20 MiB.');
    const path = joinPath(folder, chatImageFileName(image));
    const result = await window.spalestudio.fsWriteFileBase64(path, base64);
    if (!result.success) throw new Error(result.error || `Could not save ${image.name}`);
    paths.push(path);
  }
  return paths;
}

export function chatImageMessageText(body: string): string {
  const paths = new Set(chatImagePaths(body));
  return body.split(/\r?\n/).filter(line => !chatImagePaths(line).some(path => paths.has(path))).join('\n');
}

async function chatImageClipboardPng(path: string): Promise<Blob> {
  const mime = chatImageMime(path);
  if (!mime) throw new Error('This image format cannot be copied.');
  const stat = await window.spalestudio.fsStat(path);
  if (!stat.exists || !stat.isFile) throw new Error('Image is no longer available.');
  validateChatImages([stat]);
  const file = await window.spalestudio.fsReadFile(path);
  if (file.encoding !== 'base64' || file.content.length > Math.ceil(MAX_CHAT_IMAGE_BYTES / 3) * 4) throw new Error('Could not read the image bytes.');
  validateChatImages([file]);
  const bytes = Uint8Array.from(atob(file.content), ch => ch.charCodeAt(0));
  validateChatImages([{ size: bytes.length }]);
  const blob = new Blob([bytes], { type: mime });
  if (mime === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 32 * 1024 * 1024) throw new Error('Image is too large to copy. Open it to use another application.');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not prepare the image for copying.');
    context.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(png => {
      if (png) resolve(png);
      else reject(new Error('Could not convert the image to PNG.'));
    }, 'image/png'));
  } finally {
    bitmap.close(); canvas.width = 0; canvas.height = 0;
  }
}

export async function copyChatImage(path: string): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error('Image copying is not available in this window.');
  const png = chatImageClipboardPng(path);
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch (error) {
    void png.catch(() => undefined);
    throw error;
  }
}

export async function copyChatImagePath(path: string): Promise<void> {
  if (window.spalestudio.clipboardWriteText) {
    const result: unknown = await window.spalestudio.clipboardWriteText(path);
    if (result === false) throw new Error('The clipboard refused the path.');
  } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(path);
  else throw new Error('Path copying is not available in this window.');
}
