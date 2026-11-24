import React, { useEffect, useState } from 'react';
import './automation-section.css';
import { appCall, automationCatalogue, type AutomationStatus } from '../../lib/automation';
import { useProjectStore } from '../../stores/project-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useSwarmStore } from '../../stores/swarm-store';
import { internalOperationAllowed, withinRoot } from '../../lib/automation-contract';

const AREA_DETAILS:Record<string,{label:string;scope:string;detail:string}>={
  resources:{label:'Resources',scope:'Queued launches in the approved project',detail:'Supported reads of a queued main-window launch or a resident terminal message in the approved project, each after action-time approval to disclose its private command or message. No resource or access policy changes.'},
  studio:{label:'Studio',scope:'Workspace overview',detail:'Current project status and open workspace metadata.'},
  projects:{label:'Projects',scope:'Approved folder and open rows',detail:'Project files and recent projects in the approved folder; names and layout metadata of open workspace rows.'},
  spaces:{label:'Spaces',scope:'Current project',detail:'Saved Spaces, their layout and configured agent slots in the current project.'},
  swarm:{label:'Swarm',scope:'Approved project',detail:'Swarm agents, goals, tasks, messages and workflow state in the approved project.'},
  terminals:{label:'Terminals',scope:'Approved project',detail:'Terminal metadata and supported transcript reads for sessions in the approved project. Transcripts can contain private user and agent text.'},
  files:{label:'Files',scope:'Approved folder',detail:'File names and supported file contents inside the approved folder. Protected paths remain blocked.'},
  editor:{label:'Editor',scope:'Approved folder',detail:'Open files, including unsaved editor text, selections and supported viewer state inside the approved folder.'},
  git:{label:'Git',scope:'Approved repositories',detail:'Repository status, changes, diffs and history in the approved folder.'},
  memory:{label:'Memory',scope:'Project content and known trusted-hub metadata',detail:'Memory notes in the approved root and metadata for already-trusted registered sources. Broader bounded source discovery requires a separate native approval; it never adds folder trust.'},
  chat:{label:'Chat',scope:'Approved project',detail:'Saved chat messages, drafts, attachment metadata and provider/model choices for chats in the approved project.'},
  assist:{label:'Assist',scope:'App-wide conversation',detail:'SpaleAssist keeps one conversation across projects. Reads include that conversation and reviewed current-project context; choosing a project folder does not restrict the conversation history.'},
  agents:{label:'Saved agents',scope:'Project profiles and saved metadata',detail:'Saved profile metadata, plus project-owned profile prompts, legacy conversations and memory.'},
  notes:{label:'Notes',scope:'App-wide, all projects',detail:'All notes and notebooks on this computer, including supported reads of open, unsaved note drafts.'},
  study:{label:'Study',scope:'App-wide timer and history',detail:'Shared timer and stopwatch state, labels, settings and saved Study sessions across projects.'},
  board:{label:'Board',scope:'App-wide board data',detail:'Board cards and supported board state, including content outside the selected project.'},
  snippets:{label:'Snippets',scope:'App-wide, all projects',detail:'Saved snippet text across projects.'},
  history:{label:'History',scope:'Commands and reviewed profile archives',detail:'Command history spans every project and may contain private text. Ordinary provider/Studio history and input logs stay within the approved project. Selected-source metadata and one exact outside-project provider transcript page require separate native approval.'},
  reports:{label:'Reports',scope:'App technical history and crash logs',detail:'Local technical history and pending crash logs may contain private content. Reading them never sends anything.'},
  skills:{label:'Skills',scope:'Project copies and private sources',detail:'Skill catalogue, approved project instructions and private source skills across projects. Fixed installed-source metadata is available; reading or adopting its content needs separate exact native approval.'},
  integrations:{label:'Integrations',scope:'App-wide status',detail:'Supported hook, MCP-client and extension status. Reading this area does not grant an integration additional permissions.'},
  settings:{label:'Settings',scope:'App and named OS-user preferences',detail:'Named preferences affect the whole app. Separately reviewed global Git preferences affect other repositories; the two supported OS shortcut changes affect this Windows user. They do not press a key or start a handler.'},
  account:{label:'Permissions',scope:'Permission metadata',detail:'Trusted-folder metadata and provider-key presence. Key values are never returned and these reads do not create credentials.'},
  notifications:{label:'Notifications',scope:'App-wide history',detail:'Supported notification history and read state, which may refer to work in other projects.'},
  system:{label:'System',scope:'Machine and app status',detail:'Supported memory, resource, usage, game-mode and network-mode status.'},
  android:{label:'Android',scope:'Devices, toolchain and build configuration',detail:'Device/toolchain information and nonsecret app-wide build preset metadata. Device reads can include screen or file metadata outside the project folder. Signing secrets are excluded.'},
  browser:{label:'Browser',scope:'Current browser workspace',detail:'Supported tab and navigation information from the current browser workspace, including page addresses.'},
  media:{label:'Media',scope:'App-wide library and playback',detail:'Supported media library, playlist and playback metadata across projects.'},
  runner:{label:'Build and run',scope:'Approved project',detail:'Supported build targets, reviewed launch plans and current run-task state in the approved project.'},
  routines:{label:'Routines',scope:'Approved project targets',detail:'Saved routine definitions and run state whose Space or Swarm target is inside the approved project.'},
  layout:{label:'Window layout',scope:'Reviewed project workspace owners',detail:'Panel, window and workspace ownership metadata. Closing or transferring panels requires exact review and preserves unsaved work.'},
};
const areaLabel=(domain:string)=>AREA_DETAILS[domain]?.label??domain;

export function AutomationSection() {
  const [status,setStatus]=useState<AutomationStatus>({enabled:false});
  const [name,setName]=useState('My automation client');
  const [durationMinutes,setDurationMinutes]=useState<5|15|60>(60);
  const [internalHistoryKey,setInternalHistoryKey]=useState('');
  const terminalSessions=useTerminalStore(s=>s.sessions);
  const swarms=useSwarmStore(s=>s.swarms);
  const [root,setRoot]=useState(useFileExplorerStore.getState().rootPath ?? '');
  const [domains,setDomains]=useState<string[]>(['studio','swarm']);
  const [mutations,setMutations]=useState<string[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [copied,setCopied]=useState(false);
  const refresh=async()=>setStatus(await appCall('automationStatus'));
  useEffect(()=>{void refresh().catch(e=>setError(String(e)));const t=setInterval(()=>void refresh().catch(()=>{}),1500);return()=>clearInterval(t);},[]);
  const run=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError('');try{await fn();await refresh();}catch(e){setError(String(e));}finally{setBusy(false);}};
  const toggleDomain=(d:string)=>{setDomains(old=>old.includes(d)?old.filter(x=>x!==d):[...old,d]);setMutations(old=>old.filter(n=>automationCatalogue.operations.find(o=>o.name===n)?.domain!==d));};
  const choices=automationCatalogue.operations.filter(o=>o.effect==='mutate' && domains.includes(o.domain) && (!internalHistoryKey || internalOperationAllowed(o)));
  const shownDomains=status.enabled?status.domains??[]:domains;
  const shownMutations=status.enabled?status.mutations??[]:mutations;
  const selectedChanges=automationCatalogue.operations.filter(o=>o.effect==='mutate'&&shownMutations.includes(o.name));
  const readChoices=automationCatalogue.operations.filter(o=>o.effect==='read'&&domains.includes(o.domain));
  const internalConnection=status.enabled?!!status.internalTarget:!!internalHistoryKey;
  const needsConfirmation=(operation:typeof automationCatalogue.operations[number])=>(internalConnection&&operation.effect==='mutate')||('confirmation' in operation&&operation.confirmation==='always');
  const approvalLabel=(operation:typeof automationCatalogue.operations[number])=>needsConfirmation(operation)?'Asks every time':'Allowed';
  const internalCandidates=[...new Map([
    ...terminalSessions.filter(t=>t.historyKey&&['claude','codex'].includes(t.cliId??'')&&withinRoot(t.cwd,root)).map(t=>[t.historyKey!,{key:t.historyKey!,label:`${t.name} (${t.cliId})`} ] as const),
    ...Object.values(swarms).filter(s=>withinRoot(s.rootPath,root)).flatMap(s=>s.agents.filter(a=>a.historyKey&&['claude','codex'].includes(a.agentType)).map(a=>[a.historyKey!,{key:a.historyKey!,label:`${s.name} / ${a.label} (${a.agentType})`}] as const)),
  ]).values()];
  const groups=domains.map(d=>({domain:d,ops:choices.filter(o=>o.domain===d)})).filter(g=>g.ops.length);
  const askCount=selectedChanges.filter(needsConfirmation).length;
  const eligible=!!status.eligibility?.eligible;
  const canEnable=!busy && eligible && !!domains.length && !!root && !!name && !(!!internalHistoryKey&&!internalCandidates.some(c=>c.key===internalHistoryKey));
  const endsAt=status.expiresAt?new Date(status.expiresAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'';

  return <div className="settings-section agent-access">
    <header className="aa-head">
      <div className="aa-head-text">
        <h3>Agent Access</h3>
        <p>Let one app or agent you approve use SpaleStudio for a limited time. It is off until you turn it on.</p>
      </div>
      <span role="status" className={`aa-pill ${status.enabled?'is-on':status.enabling?'is-waiting':''}`}>
        {status.enabled?'On':status.enabling?'Waiting for approval':'Off'}
      </span>
    </header>

    {status.eligibility && !eligible && <p className="aa-notice">Agent Access is unavailable. {status.eligibility.reason}</p>}
    {!status.eligibility && <p className="aa-quiet">Checking access…</p>}

    {status.enabled ? <>
      <section className="aa-card aa-live" aria-label="Active access">
        <div className="aa-live-top">
          <div className="aa-live-who">
            <strong>{status.name}</strong>
            <span>{status.connections ?? 0} connected · ends {endsAt}</span>
          </div>
          <button type="button" className="btn btn-secondary" onClick={()=>void run(()=>appCall('automationDisable'))}>Stop and revoke access</button>
        </div>
        <dl className="aa-facts">
          <div><dt>Folder</dt><dd className="aa-path">{status.rootPath}</dd></div>
          <div><dt>Reads</dt><dd>{status.domains?.map(areaLabel).join(', ')}</dd></div>
          <div><dt>Changes</dt><dd>{selectedChanges.length?`${selectedChanges.length} selected, ${askCount} ask every time`:'None (read only)'}</dd></div>
        </dl>
        {selectedChanges.length>0&&<details className="aa-more"><summary>Approved changes ({selectedChanges.length})</summary>
          <ul className="aa-ops-plain">{selectedChanges.map(o=><li key={o.name}><span>{o.description}</span><code>{o.name}</code><span className={`aa-badge ${needsConfirmation(o)?'is-ask':''}`}>{approvalLabel(o)}</span></li>)}</ul>
        </details>}
        <details className="aa-more"><summary>What each read area includes</summary>
          <ul className="aa-areas-plain" aria-label="Active read scopes">{shownDomains.map(d=><li key={d}><strong>{areaLabel(d)}</strong> {AREA_DETAILS[d]?.detail??'See this area’s supported operation descriptions.'}</li>)}</ul>
        </details>
        {status.internalTarget
          ? <p className="aa-hint">Internal agent: {status.internalTarget.label}. Ask it to use the spalestudio_session tools. Every internal-agent change opens a native confirmation, and this grant covers one launch of that agent; a restart needs a new grant.</p>
          : <div className="aa-copy">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>void run(async()=>{const config=await appCall('automationConnectionConfig');await appCall('clipboardWriteText',JSON.stringify({mcpServers:{spalestudio:config}},null,2));setCopied(true);})}>{copied?'Session config copied':'Copy MCP session config'}</button>
            <p className="aa-hint">It holds a temporary access token. Give it only to {status.name}. Node.js is required.</p>
          </div>}
      </section>
      <section className="aa-recent" aria-label="Recent automation activity">
        <h4>Recent activity</h4>
        {status.recent?.length ? <ol>{status.recent.slice(-12).reverse().map((r,i)=><li key={`${r.at}-${i}`}><time>{new Date(r.at).toLocaleTimeString()}</time><code>{r.operation}</code><span className="aa-badge">{r.status}</span></li>)}</ol>
          : <p className="aa-quiet">Nothing yet.</p>}
      </section>
    </> : <>
      <ol className="aa-steps">
        <li className="aa-step">
          <h4>Who connects</h4>
          <div className="aa-fields">
            <label className="aa-field"><span>Name</span><input value={name} maxLength={80} onChange={e=>setName(e.target.value)} disabled={busy}/></label>
            <label className="aa-field"><span>Connect</span>
              <select aria-label="Connect client" value={internalHistoryKey} disabled={busy} onChange={e=>{setInternalHistoryKey(e.target.value);setMutations(old=>old.filter(n=>!e.target.value || internalOperationAllowed(automationCatalogue.operations.find(o=>o.name===n)!)));}}>
                <option value="">External app / MCP client</option>
                {internalCandidates.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </label>
          </div>
          <p className="aa-hint">{internalHistoryKey
            ? 'This agent connects on its next launch. Every internal-agent change opens a native confirmation showing the exact action, and the grant covers that one launch.'
            : 'You copy a session config into that app. Anyone holding it can use this access until it ends. Claude and Codex agents already in this folder can also be picked here.'}</p>
        </li>

        <li className="aa-step">
          <h4>Where and for how long</h4>
          <div className="aa-fields">
            <label className="aa-field aa-field-wide"><span>Project folder</span><input value={root} onChange={e=>setRoot(e.target.value)} disabled={busy}/></label>
            <label className="aa-field"><span>Duration</span>
              <select aria-label="Access duration" value={durationMinutes} disabled={busy} onChange={e=>setDurationMinutes(Number(e.target.value) as 5|15|60)}><option value={5}>5 minutes</option><option value={15}>15 minutes</option><option value={60}>60 minutes</option></select>
            </label>
          </div>
          <p className="aa-hint">Access also ends when you stop it, change project, or close SpaleStudio. No network port is opened.</p>
        </li>

        <li className="aa-step">
          <h4>What it can read <span className="aa-count">{domains.length} selected</span></h4>
          <div className="aa-areas">{automationCatalogue.domains.map(d=><label key={d} className="aa-area" title={AREA_DETAILS[d]?.detail}>
            <input type="checkbox" checked={domains.includes(d)} disabled={busy} onChange={()=>toggleDomain(d)}/>
            <span><span className="aa-area-name">{areaLabel(d)}</span><span className="aa-area-scope">{AREA_DETAILS[d]?.scope??'Supported app operations'}</span></span>
          </label>)}</div>
          <details className="aa-more"><summary>What the selected areas include</summary>
            <ul className="aa-areas-plain" aria-label="Selected read scopes">{shownDomains.map(d=><li key={d}><strong>{areaLabel(d)}</strong> {AREA_DETAILS[d]?.detail??'See this area’s supported operation descriptions.'}</li>)}</ul>
            <p className="aa-hint">Areas marked app-wide are not limited by the folder. Reads that return broader content still ask first.</p>
          </details>
          <details className="aa-more"><summary>Read operations ({readChoices.length})</summary>
            <ul className="aa-ops-plain">{readChoices.map(o=><li key={o.name}><span>{o.description}</span><code>{o.name}</code>{'confirmation' in o&&o.confirmation==='always'&&<span className="aa-badge is-ask">Asks every time</span>}</li>)}</ul>
          </details>
        </li>

        <li className="aa-step">
          <h4>What it can change <span className="aa-count">{mutations.length?`${mutations.length} selected`:'read only'}</span></h4>
          <p className="aa-hint">{internalConnection?'Every internal-agent change opens a native confirmation showing the exact operation and arguments.':'Pick each change on its own. "Asks every time" shows you the exact action before it runs.'} Launches and messages can use provider credits.</p>
          {groups.length ? <div className="aa-groups">{groups.map(g=><details key={g.domain} className="aa-group" open={g.ops.some(o=>mutations.includes(o.name))||undefined}>
            <summary>{areaLabel(g.domain)} <span className="aa-count">{g.ops.filter(o=>mutations.includes(o.name)).length}/{g.ops.length}</span></summary>
            <div className="aa-ops">{g.ops.map(o=><label key={o.name} className="aa-op">
              <input type="checkbox" checked={mutations.includes(o.name)} disabled={busy} onChange={()=>setMutations(old=>old.includes(o.name)?old.filter(n=>n!==o.name):[...old,o.name])}/>
              <span className="aa-op-text"><span>{o.description}</span><code>{o.name}</code></span>
              <span className={`aa-badge ${needsConfirmation(o)?'is-ask':''}`}>{approvalLabel(o)}</span>
            </label>)}</div>
          </details>)}</div> : <p className="aa-quiet">The selected areas have no changes to grant.</p>}
          {mutations.length>0&&<p className="aa-hint">{mutations.length} change{mutations.length===1?'':'s'} selected, {selectedChanges.filter(needsConfirmation).length} ask every time.</p>}
          <details className="aa-more"><summary>Good to know</summary>
            <p className="aa-hint">Folder trust, provider permission modes, sign-in, credentials and network exposure keep their own controls. Provider permissions and tool approvals still apply. Global Git and OS shortcut changes need their own selected operation and a native review.</p>
          </details>
        </li>
      </ol>

      <div className="aa-actions">
        <button type="button" className="btn btn-primary" disabled={!canEnable} onClick={()=>void run(()=>appCall('automationEnable',{name,rootPath:root,projectId:useProjectStore.getState().currentProject?.metadata.id,domains,mutations,internalHistoryKey,durationMinutes}))}>{busy?'Waiting for approval…':'Enable selected access'}</button>
        {busy && <button type="button" className="btn btn-secondary" onClick={()=>void appCall('automationDisable').then(refresh)}>Cancel enable request</button>}
      </div>
    </>}
    {error && <p role="alert" className="aa-error">{error}</p>}
  </div>;
}
