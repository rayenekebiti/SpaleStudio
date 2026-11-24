import type { AutomationContext } from './automation-extended';
import { useRunnerStore } from '../stores/runner-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useSettingsStore } from '../stores/settings-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useTrustStore } from '../stores/trust-store';
import { withinRoot } from './automation-contract';
import { sameRunSource, runTaskRevision } from './runner-source';

function checked(result:any) {
  if(result==null||result===false||result.error||result.ok===false) throw Error(result?.error||'The application refused this runner action.');
  return result;
}
export async function executeRunnerControls({job,active,call}:AutomationContext):Promise<unknown> {
  const {operation:name,input:a,rootPath:root}=job;
  const native=()=>call('automationNativeExecute',job.sessionId,job.requestId).then(checked);
  switch(name) {
    case 'runner_saved_targets': case 'resource_queue_read': case 'resource_queue_start':
      await active();return native();
    case 'runner_saved_target_add': case 'runner_saved_target_remove': {
      await active();const result=await native();
      await useSettingsStore.getState().loadSettings();
      if(name==='runner_saved_target_add')useRunnerStore.getState().addConfig(result.target);
      else useRunnerStore.getState().removeConfig(a.id);
      return result;
    }
    case 'runner_restart_plan': case 'runner_restart': {
      const exact=async()=>{
        const task=useRunnerStore.getState().tasks.find(t=>t.id===a.id);
        if(!task||!withinRoot(task.cwd,root)||!task.sourceTarget)throw Error('This task has no retained supported source target. Review a fresh runner_plan instead.');
        if(!sameRunSource(task.sourceTarget,{path:a.path,target:a.target}))throw Error('Restart target does not match the selected task source.');
        const terminal=useTerminalStore.getState().sessions.find(t=>t.id===task.terminalId);
        if(task.status==='running'&&!terminal)throw Error('The running task no longer has its original terminal.');
        if(terminal&&!withinRoot(terminal.cwd,root))throw Error('The task terminal moved outside this project.');
        const revision=await runTaskRevision(task,terminal);
        if(useRunnerStore.getState().tasks.find(t=>t.id===a.id)!==task || useTerminalStore.getState().sessions.find(t=>t.id===task.terminalId)!==terminal)throw Error('The selected task changed during revision validation.');
        if(name==='runner_restart'&&revision!==a.expectedTaskRevision)throw Error('The selected task changed; review its restart plan again.');
        return {task,terminal,revision};
      };
      const before=await exact();
      await call('automationCheckPaths',job.sessionId,job.requestId,[before.task.cwd,...(before.terminal?[before.terminal.cwd]:[])]);
      await active();
      if(name==='runner_restart_plan') {
        const plan=await native();const after=await exact();
        if(before.revision!==after.revision)throw Error('The task changed while planning its restart.');
        return {id:a.id,taskRevision:after.revision,plan,stopRequired:after.task.status==='running'};
      }
      if(useTrustStore.getState().isReadOnly(a.path))throw Error('Run permission has not been granted for this folder.');
      if(useFileExplorerStore.getState().hasUnsavedFiles())throw Error('Save or close dirty editors before restarting. Automation never saves unrelated buffers.');
      const approved=await exact();await active();
      if(useRunnerStore.getState().tasks.find(t=>t.id===a.id)!==approved.task || useTerminalStore.getState().sessions.find(t=>t.id===approved.task.terminalId)!==approved.terminal)throw Error('The selected task changed before close; request its restart plan again.');
      let stopped=false;
      if(approved.task.status==='running'&&approved.terminal) {
        await useTerminalStore.getState().closeSessionAndWait(approved.terminal.id);
        if(useTerminalStore.getState().sessions.some(t=>t.id===approved.terminal!.id))throw Error('The old task did not close; no replacement was launched.');
        useRunnerStore.setState(s=>({tasks:s.tasks.map(t=>t.id===a.id?{...t,status:'stopped' as const,endedAt:Date.now()}:t)}));
        stopped=true;
      }
      try {
        await active();
        if(useFileExplorerStore.getState().hasUnsavedFiles())throw Error('An editor became dirty while closing the old task.');
        const result=checked(await call('automationRunnerStart',job.sessionId,job.requestId));
        if(!result.session?.id||!result.plan)throw Error('Native restart did not create a replacement task.');
        const taskId=useRunnerStore.getState().adoptApprovedRun(result.plan,result.session);
        return {restarted:a.id,oldTaskStopped:stopped,taskId,terminalId:result.session.id,accepted:true};
      } catch(error) {
        throw Error(`${stopped?'The selected old task was stopped; no replacement launch was confirmed. ':''}${error instanceof Error?error.message:String(error)}`);
      }
    }
    default: throw Error('Unsupported runner control.');
  }
}
