import * as fsx from './fs';
import { joinPath } from './scope';

export const CLAIM_LEASE_MS = 120_000;

const CLAIM_FILE = /^(.+\.json)\.claim-(\d+)-\d+$/;

export function appClaimName(file: string, now = Date.now()): string {
  return `${file}.claim-${now}-0`;
}

export async function restoreStaleClaims(dir: string, names: string[], now = Date.now()): Promise<string[]> {
  const restored: string[] = [];
  for (const name of names) {
    const held = CLAIM_FILE.exec(name);
    if (!held || now - Number(held[2]) < CLAIM_LEASE_MS) continue;
    if (await fsx.rename(joinPath(dir, name), held[1])) restored.push(held[1]);
  }
  return restored;
}
