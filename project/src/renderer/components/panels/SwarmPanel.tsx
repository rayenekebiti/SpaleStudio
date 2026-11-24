import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePanelLifecycleBlocker } from '../../lib/panel-lifecycle-owners';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useProjectStore } from '../../stores/project-store';
import { swarmDraftKey } from '../../lib/swarm-wizard-drafts';
import { stepStage, useStageStore, resolveSwarmStage, legacySwarmStageScope, resolveLegacySwarmStage } from '../../stores/stage-store';
import { SWARM_SETUP_STEPS } from '../../lib/workspace-wizard-steps';
import { useWorkspaceTypeReturn } from '../../lib/workspace-wizard-navigation';
import { useSwarmStore, currentSwarmWorkspaceId } from '../../stores/swarm-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useDockStore } from '../../stores/dock-store';
import { swarmController } from '../../lib/swarm/controller';
import type { SwarmCreateRequest } from '../../lib/swarm/types';
import { SwarmChooser } from '../swarm/SwarmChooser';
import { SwarmWizard } from '../swarm/SwarmWizard';
import { SwarmView } from '../swarm/SwarmView';
import { SwarmChoiceDialog } from '../swarm/SwarmChoiceDialog';
import { SwarmLaunchScreen, type LaunchProgress } from '../swarm/SwarmLaunchScreen';
import { onSwarmEvent } from '../../lib/swarm/swarm-events';
import {useRestoredSwarmViews,restoredSwarmKey} from '../../lib/automation-restored-views';


export interface SwarmPopoutTarget { rowKey: string; scope: string | null }
export const SwarmPanel:React.FC<{reviewedRestore?:boolean;restoreViewsToken?:string;popout?:SwarmPopoutTarget}>=({reviewedRestore,restoreViewsToken,popout})=>{
  const project=useProjectStore(s=>s.currentProject?.metadata.id);
  const activeScope=useOpenWorkspacesStore(s=>s.entries.find(e=>e.key===s.activeKey)?.swarmWorkspaceId);
  const selected=popout?popout.scope??undefined:activeScope;
  const views=useRestoredSwarmViews(s=>s.views);
  const held=selected?views[restoredSwarmKey(project,selected)]:Object.values(views).find(v=>v.projectId===project&&v.token===restoreViewsToken);
  if(held&&!held.released)return <div style={{padding:24,overflow:'auto',height:'100%'}}><h2>{held.record.name||'Restored Swarm'}</h2><p>{held.record.goal}</p><p>Saved view. Agents are stopped; use swarm_restored_resume_plan and swarm_restored_resume to review and resume selected conversations.</p><table><thead><tr><th>Agent</th><th>Provider</th><th>Model</th></tr></thead><tbody>{held.record.agents.map(a=><tr key={a.id}><td>{a.label}</td><td>{a.agentType}</td><td>{a.model||'Saved default'}</td></tr>)}</tbody></table>{held.record.tasks.map(t=><p key={t.id}>{t.title} — {t.status}</p>)}</div>;
  if(reviewedRestore&&!held)return <div style={{padding:24}}>The immutable restored Swarm view is unavailable. Review and restore it again; cached state has not been opened.</div>;
  return <OrdinarySwarmPanel reviewedScope={held?.record.workspaceId} popout={popout}/>;
};
const OrdinarySwarmPanel: React.FC<{reviewedScope?:string;popout?:SwarmPopoutTarget}> = ({reviewedScope,popout}) => {
  const projectId = useProjectStore(s => s.currentProject?.metadata.id ?? null);
  const activeRow = useOpenWorkspacesStore(s => s.entries.find(e => e.key === (popout ? popout.rowKey : s.activeKey)));
  const onBackToType = useWorkspaceTypeReturn(activeRow?.key, projectId);
  const selected = reviewedScope??(activeRow?.contents.includes('swarm') ? activeRow.swarmWorkspaceId ?? null : undefined);
  const retained = useRef<{ projectId: string | null; scope?: string | null; rowKey?: string }>({ projectId });
  if (retained.current.projectId !== projectId) retained.current = { projectId };
  if (selected !== undefined) { retained.current.scope = selected; retained.current.rowKey = activeRow?.key; }
  const scope = retained.current.scope ?? undefined;
  if (!reviewedScope&&activeRow && !activeRow.contents.includes('swarm')
    && !window.spalestudio?.isFloatingWindow?.()) return null;
  return <SwarmPanelContent key={`${projectId ?? ''}/${scope ?? `legacy:${retained.current.rowKey ?? ''}`}`} scope={scope} legacyOwnerKey={!scope ? retained.current.rowKey : undefined} ownerRowKey={popout?.rowKey} onBackToType={onBackToType} />;
};

const SwarmPanelContent: React.FC<{ scope?: string; legacyOwnerKey?: string; ownerRowKey?: string; onBackToType?: () => void }> = ({ scope, legacyOwnerKey, ownerRowKey, onBackToType }) => {
  const gridWorkspaceId = useEnhancedWorkspaceStore((s) => s.currentWorkspaceId);
  const workspaceId = scope ?? gridWorkspaceId ?? currentSwarmWorkspaceId();
  const projectId = useProjectStore(s => s.currentProject?.metadata.id ?? null);
  const stageScope = scope ?? (legacyOwnerKey ? legacySwarmStageScope(legacyOwnerKey) : undefined);
  const publishWizardStage = useCallback((label:string,fromChooser:boolean) => {
    if (!stageScope || projectId !== (useProjectStore.getState().currentProject?.metadata.id ?? null)) return;
    const rows = useOpenWorkspacesStore.getState();
    const row = rows.entries.find(row=>row.key===(ownerRowKey ?? rows.activeKey));
    if (scope ? row?.swarmWorkspaceId !== scope : row?.key !== legacyOwnerKey) return;
    useStageStore.getState().setSwarmStage(projectId,stageScope,{view:'wizard',label,fromChooser});
  }, [scope,stageScope,legacyOwnerKey,ownerRowKey,projectId]);
  const hydrated = useSwarmStore((s) => s.hydrated);
  const view = useSwarmStore((s) => s.view);
  const openedWorkspaceId = useSwarmStore((s) => s.openedWorkspaceId);
  const foreignScopedView = useOpenWorkspacesStore(s => !scope && !!openedWorkspaceId
    && s.entries.some(e => e.contents.includes('swarm') && e.swarmWorkspaceId === openedWorkspaceId));
  const openSwarm = useSwarmStore((s) => (s.openedWorkspaceId && !foreignScopedView && (!scope || scope === s.openedWorkspaceId) ? s.swarms[s.openedWorkspaceId] ?? null : null));
  const scopedRecordExists = useSwarmStore(s => !!scope && !!s.swarms[scope]);
  const initialized = useRef(false);
  const [contextReady, setContextReady] = useState(!scope);
  const openRequested = useSwarmStore((s) => s.openRequested);
  const [chooserVisited, setChooserVisited] = useState(false);
  const isActive = useDockStore((s) => {
    if (ownerRowKey) return true;
    try {
      const node = s.model.getNodeById('dock_spale_swarm') as { isVisible?: () => boolean } | undefined;
      return node?.isVisible?.() ?? true;
    } catch { return true; }
  });

  const [startup, setStartup] = useState<{ ready: boolean; error?: string }>({ ready: false });
  useEffect(() => {
    let active = true;
    void swarmController.start().then(
      () => { if (active) setStartup({ ready: true }); },
      error => { if (active) setStartup({ ready: false, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!hydrated || (scope && !startup.ready)) return;
    if (scope) {
      const store = useSwarmStore.getState();
      if (openRequested) store.consumeOpenRequest();
      if (!initialized.current) {
        initialized.current = true;
        if (store.swarms[scope]) store.openSaved(scope);
        else {
          const prior = resolveSwarmStage(projectId,scope,Object.keys(store.swarms).length > 0,false);
          if (prior?.view === 'wizard') {
            setChooserVisited(prior.fromChooser === true);
            store.showWizard();
          } else store.openPanel();
        }
        setContextReady(true);
        return;
      }
      const live = useSwarmStore.getState();
      if (live.view === null || (live.view === 'swarm' && live.openedWorkspaceId !== scope)) {
        if (live.swarms[scope]) live.openSaved(scope);
        else live.showWizard();
        setContextReady(true);
      }
      return;
    }
    if (legacyOwnerKey && !initialized.current) {
      initialized.current = true;
      const store = useSwarmStore.getState();
      if (!(view === 'swarm' && openSwarm && !foreignScopedView)) {
        const prior = resolveLegacySwarmStage(projectId,legacyOwnerKey,false);
        if (prior?.view === 'wizard') {
          setChooserVisited(prior.fromChooser === true);
          store.showWizard();
        } else store.openPanel();
      }
      return;
    }
    if (foreignScopedView && view === 'swarm') {
      const store = useSwarmStore.getState();
      if (store.swarms[workspaceId]) store.openSaved(workspaceId);
      else store.openPanel();
      return;
    }
    if (openRequested) {
      useSwarmStore.getState().consumeOpenRequest();
      useSwarmStore.getState().openPanel();
      return;
    }
    if (view === null) useSwarmStore.getState().openPanel();
  }, [hydrated, startup.ready, openRequested, view, scope, legacyOwnerKey, openSwarm, openedWorkspaceId, foreignScopedView, workspaceId, projectId]);

  useEffect(() => {
    if (!startup.ready || view !== 'swarm' || !openedWorkspaceId || foreignScopedView || (scope && openedWorkspaceId !== scope)) return;
    void swarmController.attach(openedWorkspaceId, { resumeSessions: true });
  }, [startup.ready, view, openedWorkspaceId, scope, foreignScopedView]);

  const [launching, setLaunching] = useState(false);
  const [preparing, setPreparing] = useState<LaunchProgress | null>(null);
  usePanelLifecycleBlocker(launching||preparing?'Wait for the current Swarm launch to finish before hiding its view.':null);
  useEffect(() => {
    if (!preparing) return undefined;
    return onSwarmEvent((e) => {
      if (e.type !== 'preparing' || e.workspaceId !== workspaceId) return;
      setPreparing((p) => {
        if (!p) return p;
        const state = e.state === 'start' ? 'running' : e.state;
        const failedAt = state === 'failed' ? (p.failedAt ?? Date.now()) : p.failedAt;
        if (e.step === 'spawn' && e.agentId) {
          return { ...p, failedAt, spawn: { ...p.spawn, [e.agentId]: { label: e.label ?? e.agentId, state, detail: e.detail } } };
        }
        return { ...p, failedAt, steps: { ...p.steps, [e.step]: { state, detail: e.detail } } };
      });
    });
  }, [preparing !== null, workspaceId]);
  const create = useCallback(async (req: SwarmCreateRequest) => {
    setLaunching(true);
    setPreparing({ startedAt: Date.now(), steps: {}, spawn: {}, createDone: false });
    try {
      await swarmController.createSwarm(workspaceId, req);
      setPreparing((p) => (p ? { ...p, createDone: true, createDoneAt: Date.now() } : p));
    } catch (e) {
      setPreparing((p) => (p ? { ...p, createDone: true, createDoneAt: Date.now(), failedAt: p.failedAt ?? Date.now(), failed: e instanceof Error ? e.message : String(e) } : p));
      throw e;
    } finally {
      setLaunching(false);
    }
  }, [workspaceId]);
  useEffect(() => {
    if (!preparing) return undefined;
    const now = Date.now();
    const failed = !!preparing.failed || Object.values(preparing.steps).some((s) => s?.state === 'failed');
    let endIn: number | null = null;
    if (failed) endIn = 4_000 - (now - (preparing.failedAt ?? now));
    else if (!preparing.createDone) endIn = null;
    else if (!openSwarm) endIn = 0;
    else {
      const launched = openSwarm.agents.filter((a) => a.status !== 'standby');
      const settled = launched.every((a) => a.status !== 'spawning');
      const nothingLaunched = launched.every((a) => !a.sessionId && a.status === 'idle');
      if (settled && !nothingLaunched) endIn = 0;
      else if (nothingLaunched) endIn = 5_000 - (now - preparing.startedAt);
      else endIn = 20_000 - (now - (preparing.createDoneAt ?? preparing.startedAt));
    }
    if (endIn === null) return undefined;
    if (endIn <= 0) { setPreparing(null); return undefined; }
    const t = setTimeout(() => setPreparing((p) => (p ? { ...p } : p)), endIn + 50);
    return () => clearTimeout(t);
  }, [preparing, openSwarm]);
  useEffect(() => { if (launching && view === 'swarm' && openSwarm) setLaunching(false); }, [launching, view, openSwarm]);

  useEffect(() => {
    const st = useStageStore.getState();
    if (view === 'chooser' && contextReady) {
      setChooserVisited(true);
      const label = stepStage('Start', 1, SWARM_SETUP_STEPS.length);
      st.setStage('swarm', label);
      const rows = useOpenWorkspacesStore.getState();
      const row = rows.entries.find(row=>row.key===(ownerRowKey ?? rows.activeKey));
      if (stageScope && (scope ? row?.swarmWorkspaceId === scope : row?.key === legacyOwnerKey)
        && projectId === (useProjectStore.getState().currentProject?.metadata.id ?? null)) {
        st.setSwarmStage(projectId,stageScope,{view:'chooser',label});
      }
    }
    else if (view === 'swarm') {
      st.setStage('swarm', null);
      if (stageScope && openSwarm && (!scope || openSwarm.workspaceId === scope)) st.setSwarmStage(projectId,stageScope,null);
    }
    return () => { if (view === 'chooser') st.setStage('swarm', null); };
  }, [view, contextReady, scope, stageScope, legacyOwnerKey, ownerRowKey, projectId, openSwarm?.workspaceId]);

  if (!startup.ready || !hydrated || view === null || !contextReady || (foreignScopedView && view === 'swarm') || (scope && scopedRecordExists && !openSwarm && !launching)) {
    return <div role={startup.error ? 'alert' : 'status'} style={{ height: '100%', display: 'grid', placeContent: 'center', padding: 24, background: 'var(--bg-primary)', color: 'var(--text-secondary)' }}>
      {startup.error ? `Could not open SpaleSwarm: ${startup.error}` : 'Loading saved swarms...'}
    </div>;
  }
  if (view === 'wizard' || (scope && !scopedRecordExists && view !== 'chooser') || (launching && !(view === 'swarm' && openSwarm))) {
    return (
      <SwarmWizard
        draftKey={swarmDraftKey(scope)}
        onStageChange={publishWizardStage}
        onCreateSwarm={create}
        replacesWorkspaceId={workspaceId}
        fromChooser={chooserVisited}
        onReturnToChooser={() => useSwarmStore.getState().showChooser()}
        onCancel={chooserVisited ? () => useSwarmStore.getState().showChooser() : onBackToType}
      />
    );
  }
  if (view === 'swarm' && openSwarm) {
    return (
      <div className="ssv-panel">
        <div className={`ssv-panel-view${preparing ? ' is-preparing' : ''}`} aria-hidden={!!preparing || undefined} {...(preparing ? { inert: '' } as object : {})}>
          <SwarmView swarm={openSwarm} isActive={isActive && !preparing} />
          <SwarmChoiceDialog swarm={openSwarm} active={isActive && !preparing} />
        </div>
        {preparing && <div className="ssv-launch-overlay"><SwarmLaunchScreen swarm={openSwarm} progress={preparing} onOpenAnyway={() => setPreparing(null)} /></div>}
      </div>
    );
  }
  return (
    <SwarmChooser
      onBack={onBackToType}
      onNew={() => { setChooserVisited(true); useSwarmStore.getState().showWizard(); }}
      onOpen={(ws) => {
        if (!useSwarmStore.getState().swarms[ws]
          || !useOpenWorkspacesStore.getState().ensureSwarmWorkspaceRow(ws)) return;
        useSwarmStore.getState().openSaved(ws);
      }}
    />
  );
};
