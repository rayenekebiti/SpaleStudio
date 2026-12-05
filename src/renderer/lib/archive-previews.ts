import { useFileExplorerStore } from '../stores/file-explorer-store';
import { ArchivePreviewCache, loadArchivePreview } from './archive-preview-cache';

export const archivePreviews = new ArchivePreviewCache(source =>
  loadArchivePreview(source, path => window.spalestudio.archiveList(path)));

const unsubscribe = useFileExplorerStore.subscribe((state, previous) => {
  if (state.openFiles !== previous.openFiles) archivePreviews.retain(state.openFiles);
});

if (import.meta.hot) import.meta.hot.dispose(() => {
  unsubscribe();
  archivePreviews.clear();
});
