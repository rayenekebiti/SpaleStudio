import { useProjectStore } from '../stores/project-store';
import { mountedLifecycleJournal } from './lifecycle-journal';
import { localTechnicalHistoryEnabled, nextTechnicalMount, recordLocalTerminal, subscribeLocalTechnicalHistory, type TerminalStage, type TechnicalGeometry } from './local-technical-history';

type TerminalGeometrySource = { cols: number; rows: number; options: { fontSize?: number; lineHeight?: number } };
export function terminalTechnicalMount(id: string, term: TerminalGeometrySource, container: () => HTMLElement | null, visible: () => boolean) {
  const mount = nextTechnicalMount();
  const project = useProjectStore.getState().currentProject?.metadata.id ?? 'none';
  const ref = mountedLifecycleJournal().alias(`terminal:${project}:${id}`);
  let closed = false, lastGeometry = '';
  const record = (stage: TerminalStage, requested?: { cols: number; rows: number }) => {
    if (closed || !localTechnicalHistoryEnabled()) return;
    const element = container();
    const geometry: TechnicalGeometry = {
      cols: requested?.cols ?? term.cols, rows: requested?.rows ?? term.rows,
      width: Math.max(0, Math.round(element?.clientWidth ?? 0)), height: Math.max(0, Math.round(element?.clientHeight ?? 0)),
      dpr100: Math.round((globalThis.devicePixelRatio || 1) * 100),
      fontSize100: Math.round((term.options.fontSize ?? 0) * 100), lineHeight100: Math.round((term.options.lineHeight ?? 1) * 100), visible: visible(), fontReady: typeof document !== 'undefined' && document.fonts?.status === 'loaded',
    };
    const fingerprint = JSON.stringify(geometry);
    if (stage === 'fit' && fingerprint === lastGeometry) return;
    lastGeometry = fingerprint;
    recordLocalTerminal(ref, mount, stage, geometry);
  };
  record('mount');
  let wasEnabled = localTechnicalHistoryEnabled();
  const unsubscribe = subscribeLocalTechnicalHistory(() => { const enabled = localTechnicalHistoryEnabled(); if (enabled && !wasEnabled) record('mount'); wasEnabled = enabled; });
  return { record, close: () => { if (closed) return; record('unmount'); closed = true; unsubscribe(); } };
}
