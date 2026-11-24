import './setup-wizard.css';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import React, {
  useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import {
  X, Check, Download, FolderOpen, RefreshCw, WifiOff, AlertTriangle, ArrowLeft, ArrowRight,
} from 'lucide-react';
import { SpaleAppIcon } from '../common/SpaleLogo';
import { useToastStore } from '../../stores/toast-store';
import {
  buildSetupPlan, setupCatalog, defaultSelection, describePlan,
  type SetupEnvironment, type SetupGroup, type SetupItem, type SetupProgress,
  type SetupOutcome, type PlanStep,
} from '../../../shared/setup-plan';
import { pickFolder } from '../common/FolderPicker';
import { SetupAddonsStep } from '../addons/SetupAddonsStep';
import { SetupHookReview } from '../addons/SetupHookReview';
import { HookUninstallDialog } from '../addons/HookUninstallDialog';
import { hookAddonPresentation } from '../../lib/addons/presentation';
import { openAddons } from '../addons/addons-navigation';
import { getHookAddonSnapshot, getHookAddonBusy, subscribeHookAddons, loadHookAddons, installHookAddon, type HookAddonPhase } from '../../lib/addons/service';
import { setupHookCandidates, runSetupHooks, hookSkipConsequence } from '../../../shared/setup-addons';
import { runSetupTools } from '../../lib/run-setup-tools';

interface SetupWizardProps {
  onClose: () => void;
  firstRun?: boolean;
  onBusyChange?: (busy: boolean) => void;
}

type Phase = 'choose' | 'running' | 'done';

type StepId = 'tools' | 'addons' | 'android' | 'review' | 'install' | 'done';

const STEPS: Array<{ id: StepId; label: string }> = [
  { id: 'tools', label: 'Tools' },
  { id: 'addons', label: 'Integrations' },
  { id: 'android', label: 'Android' },
  { id: 'review', label: 'Review' },
  { id: 'install', label: 'Install' },
  { id: 'done', label: 'Done' },
];

const CHOOSE_STEPS: StepId[] = ['tools', 'addons', 'android', 'review'];

const StepHead: React.FC<{ title: string; blurb: string }> = (
  { title, blurb },
) => (
  <div className="setup-step-head">
    <div className="setup-step-head-text">
      <h3 className="setup-step-title">{title}</h3>
      <p className="setup-step-blurb">{blurb}</p>
    </div>
  </div>
);

export const SetupWizard: React.FC<SetupWizardProps> = ({ onClose, firstRun, onBusyChange }) => {
  const { addToast } = useToastStore();
  useSuppressNativeOverlay(true);
  const titleId = useId();

  const [env, setEnv] = useState<SetupEnvironment | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [showExtra, setShowExtra] = useState(false);
  const [phase, setPhase] = useState<Phase>('choose');
  const [step, setStep] = useState<StepId>('tools');
  const [progress, setProgress] = useState<SetupProgress | null>(null);
  const [outcomes, setOutcomes] = useState<SetupOutcome[]>([]);
  const [runList, setRunList] = useState<PlanStep[]>([]);
  const [location, setLocation] = useState('');
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState(false);
  const scanFlight = useRef(false);
  const hookSnapshot = useSyncExternalStore(subscribeHookAddons, getHookAddonSnapshot);
  const [hookChoices, setHookChoices] = useState<Record<string, boolean>>({});
  const hookCandidates = setupHookCandidates(hookSnapshot, chosen);
  const chosenHooks = hookCandidates.filter(id => hookChoices[id] !== false);
  const installFlight = useRef(false);
  const cancelRequested = useRef(false);
  const [stopping, setStopping] = useState(false);
  const hookBusy = useSyncExternalStore(subscribeHookAddons, getHookAddonBusy);
  const hookActionFlight = useRef(false);
  const [hookActionId, setHookActionId] = useState<string | null>(null);
  const [retainedHookIds, setRetainedHookIds] = useState<string[]>([]);
  const [hookPhases, setHookPhases] = useState<Record<string, HookAddonPhase>>({});
  const [hookErrors, setHookErrors] = useState<Record<string, string>>({});
  const [removeHookId, setRemoveHookId] = useState<string | null>(null);
  const hookActionBusy = hookActionId !== null || hookBusy.length > 0;
  const reviewHookIds = [...new Set([...chosenHooks, ...retainedHookIds])];
  const retainHooks = (ids: readonly string[]) => setRetainedHookIds(old => [...new Set([...old, ...ids])]);
  const toggleHook = (id: string) => setHookChoices(prev => ({ ...prev, [id]: !(prev[id] ?? true) }));
  useEffect(() => { onBusyChange?.(phase === 'running' || hookActionBusy); }, [phase, hookActionBusy, onBusyChange]);
  useEffect(() => {
    if (phase !== 'choose') return;
    const refresh = () => { if (document.visibilityState !== 'hidden') void loadHookAddons(); };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [phase, step]);

  const close = useCallback(() => {
    if (installFlight.current || hookActionFlight.current || hookBusy.length || removeHookId) return;
    void window.spalestudio.setupMarkShown?.().catch(() => {});
    onClose();
  }, [onClose, hookBusy.length, removeHookId]);

  const catalog = useMemo(() => setupCatalog(env?.platform ?? 'win32'), [env?.platform]);
  const present = useMemo(
    () => new Set((env?.detected ?? []).filter((d) => d.installed).map((d) => d.id)),
    [env],
  );
  const plan = useMemo(
    () => {
      const result = buildSetupPlan(catalog, env?.detected ?? [], [...chosen, ...(chosenHooks.length ? ['node'] : [])]);
      if (chosenHooks.length && !chosen.has('node')) result.steps = result.steps.map(row => row.item.id === 'node'
        ? { ...row, chosen: false, requiredBy: 'agent hooks' } : row);
      return result;
    },
    [catalog, env, chosen, chosenHooks.join(',')],
  );

  const scan = useCallback(async (keepChoices: boolean) => {
    if (scanFlight.current || hookActionFlight.current || getHookAddonBusy().length) return;
    scanFlight.current = true;
    setScanning(true);
    setScanError(false);
    try {
      const next = await window.spalestudio.setupDetect();
      setEnv(next);
      setLocation(next.locations.androidSdk);
      if (!keepChoices) setChosen(new Set(defaultSelection(setupCatalog(next.platform), next.detected)));
    } catch {
      setScanError(true);
      addToast('error', 'Could not check what is installed on this computer.');
    } finally {
      scanFlight.current = false;
      setScanning(false);
    }
  }, [addToast]);

  useEffect(() => { void scan(false); }, [scan]);

  const current: StepId = phase === 'running' ? 'install' : phase === 'done' ? 'done' : step;

  const goTo = useCallback((next: StepId) => {
    if (phase !== 'choose' || hookActionBusy || removeHookId) return;
    if (!CHOOSE_STEPS.includes(next)) return;
    setStep(next);
  }, [phase, hookActionBusy, removeHookId]);

  const stepBy = useCallback((delta: 1 | -1) => {
    if (phase !== 'choose' || hookActionBusy || removeHookId) return;
    const at = CHOOSE_STEPS.indexOf(step);
    const next = CHOOSE_STEPS[at + delta];
    if (next) setStep(next);
  }, [phase, step, hookActionBusy, removeHookId]);

  const toggle = (id: string) => {
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const chooseFolder = async () => {
    const dir2 = await pickFolder({ title: 'Where new Android tools go', key: 'androidTools' });
    if (!dir2) return;
    const res = await window.spalestudio.setupSetLocation(dir2);
    if (!res.ok) { addToast('error', res.error ?? 'That folder will not work.'); return; }
    setLocation(dir2);
    addToast('success', 'New Android tools will go there.');
  };

  const installOneHook = async (id: string) => {
    if (phase !== 'choose' || scanning || scanError || installFlight.current || hookActionFlight.current || getHookAddonBusy().length || removeHookId) return;
    hookActionFlight.current = true;
    retainHooks([id]); setHookActionId(id);
    setHookPhases(old => ({ ...old, [id]: 'installing' }));
    setHookErrors(old => { const next = { ...old }; delete next[id]; return next; });
    try {
      const fresh = await loadHookAddons();
      const row = fresh.providers.find(row => row.id === id);
      if (!fresh.available || !row) throw new Error('Hook status is unavailable. Check again.');
      if (!fresh.nodeAvailable) throw new Error('Install Node.js first.');
      if (!row.cliAvailable) throw new Error(`Install ${row.name} first.`);
      const view = hookAddonPresentation(fresh, row, []);
      if (view.label === 'Installed') { setHookPhases(old => ({ ...old, [id]: 'complete' })); return; }
      if (!view.installable && !view.enableListener) throw new Error(row.error || 'Review this hook in Addons before changing it.');
      const result = await installHookAddon(id, phase => setHookPhases(old => ({ ...old, [id]: phase })));
      if (!result.ok) throw new Error(result.error || 'The hook could not be verified. Check again.');
    } catch (cause) {
      setHookErrors(old => ({ ...old, [id]: cause instanceof Error ? cause.message : 'Could not install this hook.' }));
    } finally { hookActionFlight.current = false; setHookActionId(null); }
  };

  const install = async () => {
    if (installFlight.current || hookActionFlight.current || getHookAddonBusy().length || removeHookId || scanning || scanError || !env || plan.blocked.length) return;
    if (!plan.steps.length && !chosenHooks.length) { close(); return; }
    if (plan.needsInternet && env && !env.online) {
      addToast('error', 'Connect to download the selected tools, or deselect them to install local hooks only.');
      return;
    }
    installFlight.current = true;
    cancelRequested.current = false;
    setStopping(false);
    const hookIds = [...chosenHooks];
    retainHooks(hookIds);
    const hookSteps: PlanStep[] = hookIds.map(id => ({ chosen: true, item: {
      id: `hook:${id}`, name: `${hookSnapshot?.providers.find(row => row.id === id)?.name ?? id} hook`,
      group: 'agents', what: 'Local agent integration', needs: [], needsInternet: false, installable: true,
    } }));
    const allSteps = [...plan.steps, ...hookSteps];
    setRunList(allSteps);
    setProgress(null);
    setPhase('running');
    setOutcomes([]);
    const completed: SetupOutcome[] = [];
    try {
      if (plan.steps.length) {
        try {
          const result = await runSetupTools(plan.steps.map(row => row.item), {
            cancelled: () => cancelRequested.current, progress: setProgress,
          });
          completed.push(...result.outcomes);
        } catch (err) {
          completed.push(...plan.steps.map(s => ({ id: s.item.id, name: s.item.name, ok: false,
            error: `Setup did not finish: ${(err as Error)?.message ?? 'unknown error'}` })));
        }
      }
      completed.push(...await runSetupHooks(hookIds, {
        load: loadHookAddons, install: installHookAddon, cancelled: () => cancelRequested.current,
        progress: name => {
          const index = allSteps.findIndex(s => s.item.name === name);
          setProgress({ id: allSteps[index].item.id, name, index: index + 1,
            total: allSteps.length, percent: 0, message: 'Enabling and checking the hook…' });
        },
      }));
    } catch {
      for (const hook of hookSteps) if (!completed.some(row => row.id === hook.item.id)) {
        completed.push({ id: hook.item.id, name: hook.item.name, ok: false, error: 'Could not check this hook. Retry in Addons.' });
      }
    } finally {
      installFlight.current = false;
      setOutcomes(completed);
      setPhase('done');
      void scan(true);
    }
  };
  const finish = close;

  const primary: { label: string; run: () => void; arrow?: boolean; disabled?: boolean } | null =
    phase === 'running' ? null
      : phase === 'done' ? { label: 'Done', run: finish }
        : step !== 'review' ? { label: step === 'android' ? 'Review setup' : 'Continue', run: () => stepBy(1), arrow: true, disabled: hookActionBusy || !!removeHookId }
          : plan.steps.length || chosenHooks.length
            ? { label: 'Install selected', run: () => void install(), disabled: hookActionBusy || !!removeHookId || scanning || scanError || !env || !!plan.blocked.length }
            : { label: firstRun ? 'Finish setup' : 'Done', run: () => void install(), disabled: hookActionBusy || !!removeHookId || scanning || scanError || !env || !!plan.blocked.length };

  const primaryRef = useRef(primary);
  useEffect(() => { primaryRef.current = primary; });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || removeHookId) return;
      const el = document.activeElement as HTMLElement | null;
      const inControl = !!el && el !== document.body
        && !!el.closest('button, input, select, textarea, a[href]');
      const ownsEnter = !!el && (
        !!el.closest('button, a[href], select, textarea')
        || (el instanceof HTMLInputElement && el.type !== 'checkbox' && el.type !== 'radio')
      );

      if (e.key === 'Escape') {
        if (phase !== 'choose') return;
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'Enter') {
        if (ownsEnter) return;
        const action = primaryRef.current;
        if (!action || action.disabled) return;
        e.preventDefault();
        action.run();
        return;
      }
      if (phase !== 'choose' || inControl || ownsEnter) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); stepBy(1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepBy(-1); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [phase, close, stepBy, removeHookId]);


  const itemsIn = useCallback(
    (group: SetupGroup) => catalog.filter(
      (i) => i.group === group && (showExtra || !i.extra || present.has(i.id)),
    ),
    [catalog, showExtra, present],
  );

  const hiddenIn = useCallback(
    (group: SetupGroup) => catalog.filter(
      (i) => i.group === group && i.extra && !present.has(i.id),
    ).length,
    [catalog, present],
  );

  const renderItem = (item: SetupItem) => {
    const detail = env?.detected.find(d => d.id === item.id);
    const installed = present.has(item.id);
    const unknown = scanError || (!scanning && (!detail || detail.status === 'unknown'));
    const ticked = chosen.has(item.id);
    const state = scanning ? 'Checking…' : unknown ? 'Could not verify'
      : installed ? 'Detected' : ticked ? 'Will install' : item.installable ? 'Not installed' : 'Manual install';
    return (
      <label key={item.id} className={`setup-item${installed ? ' setup-item--have' : ''}${unknown ? ' setup-item--unknown' : ''}${ticked && !installed ? ' setup-item--selected' : ''}`}>
        <input type="checkbox" checked={installed || ticked}
          disabled={installed || scanning || (unknown && !ticked) || !item.installable || phase !== 'choose'}
          onChange={() => toggle(item.id)} />
        <span className="setup-item-body">
          <span className="setup-item-name">{item.name}</span>
          <span className="setup-item-what">{item.what}</span>
          {detail?.problem && <span className="setup-item-problem">{detail.problem}</span>}
          {!installed && !item.installable && <span className="setup-item-problem">{item.installNote || item.docs}</span>}
        </span>
        <span className={`setup-item-status${installed ? ' is-detected' : ''}`} title={detail?.path ?? undefined}>
          {installed && !scanning && !unknown && <Check size={12} />}{state}
        </span>
      </label>
    );
  };

  const bulk = (group: SetupGroup) => {
    const pickable = itemsIn(group)
      .filter((i) => !scanning && !scanError && !present.has(i.id) && i.installable
        && env?.detected.some(d => d.id === i.id && d.status !== 'unknown'))
      .map((i) => i.id);
    if (!pickable.length) return null;
    const picked = pickable.filter((id) => chosen.has(id)).length;
    const all = picked === pickable.length;
    return (
      <div className="setup-pick">
        <span className="setup-pick-count">
          {picked ? `${picked} selected` : 'Optional'}
        </span>
        <button
          className="setup-chip"
          onClick={() => setChosen((prev) => {
            const next = new Set(prev);
            for (const id of pickable) { if (all) next.delete(id); else next.add(id); }
            return next;
          })}
        >
          {all ? 'Clear selection' : 'Select all'}
        </button>
      </div>
    );
  };

  const moreChip = (group: SetupGroup) => {
    if (!showExtra && !hiddenIn(group)) return null;
    return (
      <button className="setup-chip setup-chip--block" onClick={() => setShowExtra((v) => !v)}>
        {showExtra ? 'Show fewer tools' : 'More tools'}
      </button>
    );
  };

  const netNotice = (
    <div className={`setup-net${env && !env.online ? ' setup-net--off' : ''}`}>
      {env && !env.online
        ? <><WifiOff size={14} /> No internet connection. Tool downloads need a connection; local hooks can still be installed.</>
        : <><Download size={14} /> Agent and Android tools need a download. Hooks are installed locally.</>}
    </div>
  );

  const emptyLine = (text: string) => <p className="setup-note">{text}</p>;


  const runIndex = useMemo(() => {
    if (!progress) return 0;
    const byId = runList.findIndex((s) => s.item.id === progress.id);
    return byId >= 0 ? byId : Math.max(0, progress.index - 1);
  }, [progress, runList]);

  const renderStep = (id: StepId): React.ReactNode => {
    switch (id) {
      case 'tools': {
        return <div>
          <StepHead title="Choose your tools"
            blurb="Use what is already on your computer. Select anything you want to add." />
          <div className="setup-section-label">Essentials</div>
          <div className="setup-tool-list">{itemsIn('core').map(renderItem)}</div>
          <div className="setup-section-heading"><span className="setup-section-label">AI agents</span><span>Optional</span></div>
          <div className="setup-tool-list">{itemsIn('agents').map(renderItem)}</div>
          {moreChip('agents')}
          {env && !env.online && netNotice}
        </div>;
      }

      case 'addons': return <SetupAddonsStep snapshot={hookSnapshot} selected={new Set(chosenHooks)} chosenTools={chosen}
        onToggle={toggleHook}
        onRefresh={() => void loadHookAddons()} />;

      case 'android': {
        const items = itemsIn('android');
        return (
          <div className="setup-stagger">
            <StepHead
              title="Android"
              blurb="Optional tools for building Android apps and running a virtual device."
            />
            {bulk('android')}
            {items.map(renderItem)}
            {!items.length && emptyLine('Nothing in this group applies to this computer.')}
            {moreChip('android')}

            <h4 className="setup-sub-title">Where to install</h4>
            <p className="setup-note">
              Used for new Android tools.
            </p>
            <div className="setup-location">
              <code className="setup-location-path">{location || '—'}</code>
              <button className="btn btn-secondary" onClick={() => void chooseFolder()}>
                <FolderOpen size={14} /> Change
              </button>
            </div>
          </div>
        );
      }

      case 'review': {
        return (
          <div className="setup-stagger">
            <StepHead
              title="Review"
              blurb={plan.steps.length || chosenHooks.length
                ? 'Review the tools and integrations you selected before installing.'
                : 'Your existing tools are kept. No downloads selected.'}
            />

            {(plan.steps.length > 0 || chosenHooks.length > 0) && <p className="setup-review-summary">
              {plan.steps.length + chosenHooks.length} selected · {plan.steps.length} {plan.steps.length === 1 ? 'tool' : 'tools'} · {chosenHooks.length} local {chosenHooks.length === 1 ? 'hook' : 'hooks'}
            </p>}
            {plan.steps.length ? plan.steps.map((s, i) => (
              <div className="setup-plan-row" key={s.item.id}>
                <span className="setup-plan-n">{i + 1}</span>
                <span className="setup-plan-body">
                  <span className="setup-plan-name">{s.item.name}</span>
                  <span className="setup-plan-why">
                    {s.chosen
                      ? 'You chose this one.'
                      : `Needed by ${s.requiredBy ?? 'something you chose'}.`}
                  </span>
                </span>
                <span className="setup-plan-size">
                  {s.item.downloadMb ? `${s.item.downloadMb} MB` : ''}
                </span>
              </div>
            )) : (
              emptyLine(
                'No tool downloads selected.',
              )
            )}

            <SetupHookReview ids={reviewHookIds} snapshot={hookSnapshot} busy={hookBusy}
              selected={new Set(chosenHooks)} chosenTools={new Set(plan.steps.map(row => row.item.id))}
              onToggle={id => { retainHooks([id]); toggleHook(id); }}
              disabled={phase !== 'choose' || scanning || scanError || hookActionBusy || !!removeHookId}
              activeId={hookActionId} phases={hookPhases} errors={hookErrors}
              onInstall={id => void installOneHook(id)} onRemove={id => { retainHooks([id]); setRemoveHookId(id); }} />
            {hookCandidates.filter(id => !chosenHooks.includes(id)).map(id => <p className="setup-note" key={id}>
              <strong>{hookSnapshot?.providers.find(row => row.id === id)?.name}:</strong> {hookSkipConsequence(id)}
            </p>)}
            {hookSnapshot && !hookSnapshot.available && <p className="setup-note">Hooks could not be checked. You can finish setup and enable them later in Addons.</p>}
            {!!plan.alreadyThere.length && (
              <>
                <h4 className="setup-sub-title">Already installed</h4>
                <p className="setup-note">
                  {plan.alreadyThere.map((i) => i.name).join(', ')} — left exactly as they are.
                </p>
              </>
            )}

            {!!env?.pathProblems.length && (
              <>
                <h4 className="setup-sub-title">Installed, but not on your PATH</h4>
                <p className="setup-note">
                  These exist but the terminal cannot find them, which usually looks like the
                  tool being missing.
                </p>
                {env.pathProblems.map((problem) => (
                  <div className="setup-location" key={problem.dir}>
                    <code className="setup-location-path">{problem.dir}</code>
                    <button
                      className="btn btn-secondary"
                      onClick={async () => {
                        const res = await window.spalestudio.setupAddToPath(problem.dir);
                        addToast(res.ok ? 'success' : 'error',
                          res.ok ? 'Added to your PATH.' : (res.error ?? 'Could not change PATH.'));
                        if (res.ok) void scan(true);
                      }}
                    >
                      Add to PATH
                    </button>
                  </div>
                ))}
              </>
            )}

            {!!plan.blocked.length && (
              <>
                <h4 className="setup-sub-title">SpaleStudio cannot install these</h4>
                {plan.blocked.map((b) => (
                  <div className="setup-blocked" key={b.item.id}>
                    <AlertTriangle size={14} /> <strong>{b.item.name}</strong> — {b.reason}
                  </div>
                ))}
              </>
            )}

            {env && !env.online && !!plan.steps.length && netNotice}
          </div>
        );
      }

      case 'install': {
        return (
          <div>
            <StepHead
              title={progress
                ? `Step ${runIndex + 1} of ${runList.length} — ${progress.name}`
                : 'Starting'}
              blurb="Installing your selection. Local hooks are checked after the tools finish."
            />
            {runList.map((s, i) => {
              const state = i < runIndex ? 'is-past' : i === runIndex ? 'is-now' : 'is-wait';
              return (
                <div className={`setup-run-row ${state}`} key={s.item.id}>
                  <span className="setup-run-dot" aria-hidden="true" />
                  <span className="setup-run-body">
                    <span className="setup-run-name">{s.item.name}</span>
                    {i === runIndex ? (
                      <>
                        <span className="setup-bar">
                          <span
                            className="setup-bar-fill"
                            style={{ width: `${Math.max(2, progress?.percent ?? 0)}%` }}
                          />
                        </span>
                        <span className="setup-run-msg" aria-live="polite">
                          {progress?.message ?? 'Working…'}
                        </span>
                      </>
                    ) : (
                      <span className="setup-run-state">{i < runIndex ? 'finished' : 'waiting'}</span>
                    )}
                  </span>
                </div>
              );
            })}
            {!runList.length && emptyLine('Working…')}
            <p className="setup-note">
              A step that has been passed is marked finished, not installed — how each one
              actually went is on the next page.
            </p>
          </div>
        );
      }

      case 'done': {
        return (
          <div className="setup-stagger">
            <StepHead
              title="Setup complete"
              blurb="Review the result for each selected tool."
            />
            {outcomes.map((outcome) => (
              <div className={`setup-outcome${outcome.ok ? '' : ' setup-outcome--bad'}`} key={outcome.id}>
                {outcome.ok ? <Check size={14} /> : <AlertTriangle size={14} />}
                <strong>{outcome.name}</strong>
                <span>{outcome.ok ? (outcome.id.startsWith('hook:') ? 'ready' : 'installed') : (outcome.error ?? 'failed')}</span>
              </div>
            ))}
            {!outcomes.length && emptyLine('Nothing was installed.')}
            <p className="setup-note">Manage skills and hooks any time in Addons.</p>
            <button className="setup-chip" onClick={() => { close(); openAddons('hooks'); }}>Open Addons</button>
          </div>
        );
      }

      default:
        return null;
    }
  };


  const headTitle = firstRun ? 'Set up SpaleStudio' : 'Tools & integrations';

  const headSub = phase === 'running'
    ? 'Installing your selected tools and integrations.'
    : phase === 'done'
      ? 'Review the results below. Anything skipped can be installed later.'
      : 'Tools and integrations for your projects.';

  const visibleSteps = phase === 'choose' ? STEPS.filter(s => CHOOSE_STEPS.includes(s.id)) : STEPS.slice(-2);

  return (
    <div className="modal-overlay">
      <div className="setup-modal setup-compact animate-scale-in" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {phase === 'choose' && (
          <button className="about-close" onClick={close} aria-label="Close" disabled={hookActionBusy || !!removeHookId}>
            <X size={18} />
          </button>
        )}

        <div className="setup-head">
          <span className="setup-head-mark"><SpaleAppIcon size={28} /></span>
          <div className="setup-head-text">
            <div className="setup-title" id={titleId}>{headTitle}</div>
            <div className="setup-sub">{headSub}</div>
          </div>
        </div>

        <nav className="setup-tabs" aria-label="Setup steps">
          {visibleSteps.map(s => <button key={s.id} type="button"
            className={`setup-tab${current === s.id ? ' is-current' : ''}`}
            disabled={phase !== 'choose' || hookActionBusy || !!removeHookId} aria-current={current === s.id ? 'step' : undefined}
            onClick={() => goTo(s.id)}>{s.label}</button>)}
        </nav>

        <div className="setup-content" key={current}>
          {phase === 'choose' && scanError && <div className="setup-detection-notice" role="alert">
            Could not check installed tools. Try checking again before installing.
          </div>}
          {renderStep(current)}
        </div>

        <div className="setup-foot">
          <div className="setup-foot-left">
            {phase === 'choose' && (
              <>
                {step !== 'tools' && <button className="btn btn-secondary" disabled={hookActionBusy || !!removeHookId} onClick={() => stepBy(-1)}>
                  <ArrowLeft size={14} /> Back
                </button>}
                <button
                  className="btn btn-ghost setup-refresh"
                  onClick={() => { void scan(true); void loadHookAddons(); }}
                  disabled={scanning || hookActionBusy || !!removeHookId}
                >
                  <RefreshCw size={13} className={scanning ? 'spin' : undefined} /> {scanning ? 'Checking…' : 'Check again'}
                </button>
              </>
            )}
            {phase === 'done' && (
              <button className="btn btn-secondary" onClick={() => { setPhase('choose'); setStep('review'); }}>
                <ArrowLeft size={14} /> Back to the list
              </button>
            )}
          </div>

          <div className="setup-foot-right">
            {phase === 'choose' && step === 'review' && (
              <span className="setup-summary">{[describePlan(plan), chosenHooks.length ? `${chosenHooks.length} local hooks` : ''].filter(Boolean).join(' · ') || 'Nothing to install'}</span>
            )}
            {phase === 'running' && (
                            <button className="btn btn-secondary" disabled={stopping} onClick={() => {
                cancelRequested.current = true; setStopping(true);
              }}>
                {stopping ? 'Stopping after this step…' : 'Stop after this step'}
              </button>
            )}
            {phase === 'choose' && (
              <button className="btn btn-ghost" disabled={hookActionBusy || !!removeHookId} onClick={close}>
                {firstRun ? 'Skip for now' : 'Close'}
              </button>
            )}
            {primary && (
              <button className="btn btn-primary" disabled={primary.disabled} onClick={primary.run}>
                {primary.label}
                {primary.arrow ? <ArrowRight size={14} /> : null}
              </button>
            )}
          </div>
        </div>
      </div>
      {removeHookId && <HookUninstallDialog initialIds={[removeHookId]} onlyInitial
        onClose={() => setRemoveHookId(null)} onRemoved={id => {
          setHookChoices(old => ({ ...old, [id]: false }));
          setHookPhases(old => { const next = { ...old }; delete next[id]; return next; });
          setHookErrors(old => { const next = { ...old }; delete next[id]; return next; });
        }} />}
    </div>
  );
};

export default SetupWizard;
