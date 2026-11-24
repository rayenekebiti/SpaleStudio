import type { AutomationContext } from './automation-extended';

export async function executeFilesGit({ job, active, call }: AutomationContext): Promise<unknown> {
  switch (job.operation) {
    case 'archive_inspect': case 'archive_extract': case 'file_import_binary':
    case 'file_import_begin': case 'file_import_chunk': case 'file_import_status':
    case 'file_import_finish': case 'file_import_cancel':
    case 'git_clone': case 'git_clone_checkout': case 'git_remote_add': case 'git_remote_remove':
    case 'git_transport_plan': case 'git_clone_reviewed':
    case 'git_checkout_plan': case 'git_checkout_reviewed':
    case 'git_worktree_plan': case 'git_worktree_create_reviewed':
    case 'git_submodules_plan': case 'git_submodule_materialize':
    case 'git_worktrees': case 'git_worktree_create': case 'git_commit_details':
    case 'git_history_comparison':
      await active();
      return call('automationNativeExecute', job.sessionId, job.requestId);
    default: throw Error('Unsupported bounded file/Git operation.');
  }
}
