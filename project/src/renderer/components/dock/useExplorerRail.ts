import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Actions, Model, TabNode, TabSetNode, RowNode } from 'flexlayout-react';
import { useDockStore } from '../../stores/dock-store';
import { observeResizeFrame } from '../../lib/observe-resize-frame';
import {
  EXPLORER_DEFAULT_WIDTH, EXPLORER_SLIDE_MS, EXPLORER_AUTO_COLLAPSE_BELOW,
  clampExplorerWidth, renderedExplorerWidth, loadExplorerWidth, saveExplorerWidth,
  isExplorerPinned, hasManualToggleThisSession, consumeExplorerOpenRequest,
  reportDockWidth, setExplorerAnimator, prefersReducedMotion,
} from '../../lib/explorer-rail';

const SPLITTER_PX = 8;

export interface GrabberGeometry {
  left: number;
  top: number;
  height: number;
}

interface Explorer {
  tabset: HTMLElement;
  content: HTMLElement | null;
}

export function useExplorerRail(hostRef: RefObject<HTMLDivElement>, model: Model, version: number) {
  const explorerOpen = model.getNodeById('dock_explorer') !== undefined;
  const [grabber, setGrabber] = useState<GrabberGeometry | null>(null);
  const draggingRef = useRef(false);
  const animatingRef = useRef(false);
  const wasOpenRef = useRef(explorerOpen);
  const autoClosedRef = useRef(false);
  const lastAutoApplyRef = useRef(0);

  const find = useCallback((): Explorer | null => {
    const host = hostRef.current;
    if (!host) return null;
    const content = (host.querySelector('.exp-root') as HTMLElement | null)?.closest('.flexlayout__tab') as HTMLElement | null;
    const tab = model.getNodeById('dock_explorer') as TabNode | undefined;
    const tabset = tab?.getParent() as TabSetNode | undefined;
    const path = tabset && typeof (tabset as unknown as { getPath?: () => string }).getPath === 'function'
      ? (tabset as unknown as { getPath: () => string }).getPath()
      : null;
    if (path) {
      const inner = host.querySelector(`.flexlayout__tabset[data-layout-path="${CSS.escape(path)}"]`) as HTMLElement | null;
      const el = inner?.parentElement?.classList.contains('flexlayout__tabset_container') ? inner.parentElement : inner;
      if (el) return { tabset: el, content };
    }
    if (!content) return null;
    const r = content.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    for (const el of Array.from(host.querySelectorAll('.flexlayout__tabset_container')) as HTMLElement[]) {
      const b = el.getBoundingClientRect();
      if (cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom) return { tabset: el, content };
    }
    return null;
  }, [hostRef, model]);

  const applyWidth = useCallback((px: number) => {
    const found = find();
    if (!found) return;
    const tab = model.getNodeById('dock_explorer') as TabNode | undefined;
    const tabset = tab?.getParent() as TabSetNode | undefined;
    const row = tabset?.getParent() as RowNode | undefined;
    if (!tabset || !row) return;
    const kids = row.getChildren().filter((n) => n.getType() === 'tabset' || n.getType() === 'row');
    const rowWidth = found.tabset.parentElement?.clientWidth ?? hostRef.current?.clientWidth ?? 0;
    if (rowWidth <= 0) return;
    const available = Math.max(1, rowWidth - SPLITTER_PX * Math.max(0, kids.length - 1));
    const target = renderedExplorerWidth(px, rowWidth);
    const explorerWeight = Math.max(1, Math.min(99, (target / available) * 100));
    const others = kids.filter((n) => n.getId() !== tabset.getId());
    const weightOf = (n: { getWeight?: () => number }) => (typeof n.getWeight === 'function' ? n.getWeight() : 1);
    const sum = others.reduce((acc, n) => acc + weightOf(n as unknown as { getWeight?: () => number }), 0);
    const rest = 100 - explorerWeight;
    try {
      model.doAction(Actions.updateNodeAttributes(tabset.getId(), { weight: explorerWeight }));
      others.forEach((n) => {
        const w = weightOf(n as unknown as { getWeight?: () => number });
        const share = sum > 0 ? (rest * w) / sum : rest / others.length;
        model.doAction(Actions.updateNodeAttributes(n.getId(), { weight: share }));
      });
      useDockStore.getState().bump();
    } catch { }
  }, [find, model, hostRef]);

  const measure = useCallback(() => {
    const host = hostRef.current;
    const found = find();
    if (!host || !found) { setGrabber(null); return; }
    const h = host.getBoundingClientRect();
    const r = found.tabset.getBoundingClientRect();
    const next = { left: Math.round(r.right - h.left - 8), top: Math.round(r.top - h.top), height: Math.round(r.height) };
    setGrabber((prev) => (prev && prev.left === next.left && prev.top === next.top && prev.height === next.height ? prev : next));
  }, [hostRef, find]);


  const clearSlide = useCallback((ex: Explorer) => {
    const { tabset, content } = ex;
    tabset.style.transition = '';
    tabset.style.maxWidth = '';
    tabset.style.minWidth = '';
    tabset.style.opacity = '';
    tabset.style.overflow = '';
    tabset.style.willChange = '';
    if (content) { content.style.transition = ''; content.style.opacity = ''; }
  }, []);

  const slideIn = useCallback((ex: Explorer, targetPx: number) => {
    const { tabset, content } = ex;
    animatingRef.current = true;
    tabset.style.transition = 'none';
    tabset.style.willChange = 'width';
    tabset.style.overflow = 'hidden';
    tabset.style.minWidth = '0px';
    tabset.style.maxWidth = '0px';
    tabset.style.opacity = '0';
    if (content) { content.style.transition = 'none'; content.style.opacity = '0'; }
    void tabset.offsetWidth;
    tabset.style.transition = `max-width ${EXPLORER_SLIDE_MS}ms ease-out, opacity ${EXPLORER_SLIDE_MS}ms ease-out`;
    tabset.style.maxWidth = `${targetPx}px`;
    tabset.style.opacity = '1';
    if (content) { content.style.transition = `opacity ${EXPLORER_SLIDE_MS}ms ease-out`; content.style.opacity = '1'; }
    window.setTimeout(() => {
      animatingRef.current = false;
      clearSlide(ex);
      measure();
    }, EXPLORER_SLIDE_MS + 30);
  }, [clearSlide, measure]);

  const slideOut = useCallback((): Promise<void> => {
    const ex = find();
    if (!ex || prefersReducedMotion()) return Promise.resolve();
    const { tabset, content } = ex;
    animatingRef.current = true;
    const width = tabset.getBoundingClientRect().width;
    tabset.style.transition = 'none';
    tabset.style.willChange = 'width';
    tabset.style.overflow = 'hidden';
    tabset.style.minWidth = '0px';
    tabset.style.maxWidth = `${width}px`;
    if (content) content.style.transition = 'none';
    void tabset.offsetWidth;
    tabset.style.transition = `max-width ${EXPLORER_SLIDE_MS}ms ease-out, opacity ${EXPLORER_SLIDE_MS}ms ease-out`;
    tabset.style.maxWidth = '0px';
    tabset.style.opacity = '0';
    if (content) { content.style.transition = `opacity ${EXPLORER_SLIDE_MS}ms ease-out`; content.style.opacity = '0'; }
    return new Promise((resolve) => {
      window.setTimeout(() => {
        animatingRef.current = false;
        resolve();
      }, EXPLORER_SLIDE_MS);
    });
  }, [find]);

  useEffect(() => {
    setExplorerAnimator({ close: slideOut });
    return () => setExplorerAnimator(null);
  }, [slideOut]);


  useLayoutEffect(() => {
    const was = wasOpenRef.current;
    wasOpenRef.current = explorerOpen;
    if (!explorerOpen) { setGrabber(null); return; }
    const ex = find();
    if (!ex) return;
    if (!was) {
      const stored = loadExplorerWidth();
      applyWidth(stored);
      if (consumeExplorerOpenRequest() && !prefersReducedMotion()) {
        const rowWidth = ex.tabset.parentElement?.clientWidth ?? 0;
        slideIn(ex, renderedExplorerWidth(stored, rowWidth));
      }
    }
    measure();
  }, [explorerOpen, version, find, applyWidth, slideIn, measure]);


  useEffect(() => {
    if (!explorerOpen) return;
    const ex = find();
    if (!ex) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        measure();
        if (draggingRef.current || animatingRef.current) return;
        const now = ex.tabset.getBoundingClientRect().width;
        const rowWidth = ex.tabset.parentElement?.clientWidth ?? 0;
        const want = renderedExplorerWidth(loadExplorerWidth(), rowWidth);
        const t = performance.now();
        if (Math.abs(now - want) > 2 && t - lastAutoApplyRef.current > 250) {
          lastAutoApplyRef.current = t;
          applyWidth(want);
        }
      });
    });
    ro.observe(ex.tabset);
    return () => { ro.disconnect(); if (raf) window.cancelAnimationFrame(raf); };
  }, [explorerOpen, version, find, measure, applyWidth]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.classList.contains('flexlayout__splitter')) return;
      const ex = find();
      if (!ex || t.previousElementSibling !== ex.tabset) return;
      draggingRef.current = true;
      const onUp = () => {
        window.removeEventListener('pointerup', onUp);
        draggingRef.current = false;
        const w = find()?.tabset.getBoundingClientRect().width;
        if (w) saveExplorerWidth(clampExplorerWidth(w));
        measure();
      };
      window.addEventListener('pointerup', onUp);
    };
    host.addEventListener('pointerdown', onDown, true);
    return () => host.removeEventListener('pointerdown', onDown, true);
  }, [hostRef, find, measure]);


  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const check = () => {
      const w = host.clientWidth;
      if (w <= 0) return;
      reportDockWidth(w);
      const dock = useDockStore.getState();
      const open = dock.isExplorerOpen();
      if (w < EXPLORER_AUTO_COLLAPSE_BELOW) {
        if (open && !isExplorerPinned() && !autoClosedRef.current) {
          autoClosedRef.current = true;
          dock.setExplorerOpenAuto(false);
        }
      } else if (autoClosedRef.current && !open && !isExplorerPinned() && !hasManualToggleThisSession()) {
        autoClosedRef.current = false;
        dock.setExplorerOpenAuto(true);
      }
    };
    const stopObserving = observeResizeFrame(host, check);
    check();
    return stopObserving;
  }, [hostRef]);


  const onGrabberPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const ex = find();
    if (!ex) return;
    e.preventDefault();
    draggingRef.current = true;
    const startX = e.clientX;
    const startW = ex.tabset.getBoundingClientRect().width;
    let latest = startW;
    let moved = false;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) >= 1) moved = true;
      latest = clampExplorerWidth(startW + dx);
      applyWidth(latest);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      draggingRef.current = false;
      if (moved) saveExplorerWidth(latest);
      measure();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [find, applyWidth, measure]);

  const onGrabberDoubleClick = useCallback(() => {
    saveExplorerWidth(EXPLORER_DEFAULT_WIDTH);
    applyWidth(EXPLORER_DEFAULT_WIDTH);
  }, [applyWidth]);

  const openExplorer = useCallback(() => {
    useDockStore.getState().toggleExplorer();
  }, []);

  return { explorerOpen, grabber, onGrabberPointerDown, onGrabberDoubleClick, openExplorer };
}
