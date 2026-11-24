import type { FolderProbe } from './folder-rules';
import type { PickerFolder, PickerListing } from '../../shared/types';

export type { PickerFolder };

const api = () => window.spalestudio;

export async function listFoldersIn(dir: string): Promise<PickerFolder[] | null> {
  const a = api();
  if (!a?.pickerListFolders) return null;
  let listing: PickerListing;
  try {
    listing = await a.pickerListFolders(dir);
  } catch {
    return null;
  }
  if (!listing || !listing.ok) return null;
  return listing.folders ?? [];
}

export async function probeFolder(path: string): Promise<FolderProbe> {
  const value = path.trim();
  if (!value) return 'missing';
  const a = api();
  if (a?.pickerListFolders) {
    try {
      const listing = await a.pickerListFolders(value);
      return listing?.ok ? 'folder' : 'missing';
    } catch {
      return 'missing';
    }
  }
  try {
    const st = await a?.fsStat(value);
    return st?.exists && st.isDirectory ? 'folder' : 'missing';
  } catch {
    return 'missing';
  }
}
