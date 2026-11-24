import { clearProjectExplorerResources } from '../stores/file-explorer-store';
import { clearProjectGitResources } from '../stores/git-store';

export async function cleanupProjectRendererResources(): Promise<void> {
  await Promise.all([clearProjectExplorerResources(), clearProjectGitResources()]);
}
