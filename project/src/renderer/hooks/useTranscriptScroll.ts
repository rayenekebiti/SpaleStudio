import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';

export function useTranscriptScroll(
  host: RefObject<HTMLDivElement>,
  following: MutableRefObject<boolean>,
  enabled = true,
  threshold = 64,
): void {
  const active = useRef(enabled);
  active.current = enabled;
  const binding = useRef<{ node: HTMLDivElement; sync: () => void; dispose: () => void }>();
  useLayoutEffect(() => {
    const node = host.current;
    if (binding.current?.node !== node) {
      binding.current?.dispose();
      binding.current = undefined;
      if (node) binding.current = bindTranscriptScroll(node, following, () => active.current, threshold);
    }
    binding.current?.sync();
  });
  useLayoutEffect(() => () => { binding.current?.dispose(); binding.current = undefined; }, []);
}

function bindTranscriptScroll(
  node: HTMLDivElement,
  following: MutableRefObject<boolean>,
  enabled: () => boolean,
  threshold: number,
) {
  const doc = node.ownerDocument;
  const view = doc.defaultView!;
  let frame = 0;
  let manual = false;
  let manualFrame = 0;
  let disposed = false;
  let suspended = false;
  let width = 0, height = 0, contentHeight = 0, top = node.scrollTop;
  let anchor: { element: Element; offset: number } | undefined;
  const observed = new Set<Element>();
  const visible = () => node.isConnected && node.clientWidth > 0 && node.clientHeight > 0
    && doc.visibilityState !== 'hidden';
  const resized = () => suspended || width !== node.clientWidth || height !== node.clientHeight || contentHeight !== node.scrollHeight;
  const remember = () => {
    suspended = false;
    width = node.clientWidth; height = node.clientHeight; contentHeight = node.scrollHeight; top = node.scrollTop;
    const edge = node.getBoundingClientRect().top;
    const rows = node.children.length === 1 ? node.firstElementChild!.children : node.children;
    anchor = undefined;
    for (const element of rows) {
      const bounds = element.getBoundingClientRect();
      if (bounds.height > 0 && bounds.bottom > edge) { anchor = { element, offset: bounds.top - edge }; break; }
    }
  };
  const sync = () => {
    if (disposed) return;
    if (!visible() || !enabled()) { suspended = true; return; }
    const targets = new Set<Element>([node, ...node.children]);
    for (const element of observed) if (!targets.has(element)) { observer.unobserve(element); observed.delete(element); }
    for (const element of targets) if (!observed.has(element)) { observer.observe(element); observed.add(element); }
    if (following.current) node.scrollTop = node.scrollHeight;
    else if (resized()) {
      node.scrollTop = anchor?.element.isConnected && node.contains(anchor.element)
        ? node.scrollTop + anchor.element.getBoundingClientRect().top - node.getBoundingClientRect().top - anchor.offset
        : top;
    }
    remember();
  };
  const schedule = () => {
    if (disposed || frame) return;
    frame = view.requestAnimationFrame(() => { frame = 0; sync(); });
  };
  const onScroll = () => {
    if (!visible() || !enabled()) return;
    if (resized() && !manual) { schedule(); return; }
    manual = false;
    following.current = node.scrollHeight - node.scrollTop - node.clientHeight < threshold;
    remember();
  };
  const onIntent = (event: Event) => {
    if (event instanceof view.KeyboardEvent && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
    if (event instanceof view.PointerEvent && event.pointerType !== 'touch' && event.target !== node) return;
    manual = true;
    if (event instanceof view.WheelEvent && event.deltaY < 0) following.current = false;
    if (manualFrame) view.cancelAnimationFrame(manualFrame);
    manualFrame = view.requestAnimationFrame(() => { manualFrame = view.requestAnimationFrame(() => { manual = false; manualFrame = 0; }); });
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(node);
  observed.add(node);
  const mutations = new MutationObserver(schedule);
  mutations.observe(node, { childList: true });
  node.addEventListener('scroll', onScroll);
  node.addEventListener('wheel', onIntent, { passive: true });
  node.addEventListener('pointerdown', onIntent);
  node.addEventListener('keydown', onIntent);
  doc.addEventListener('visibilitychange', schedule);
  view.addEventListener('focus', schedule);
  view.addEventListener('pageshow', schedule);
  return {
    node, sync,
    dispose: () => {
      disposed = true;
      if (frame) view.cancelAnimationFrame(frame);
      if (manualFrame) view.cancelAnimationFrame(manualFrame);
      observer.disconnect(); mutations.disconnect();
      node.removeEventListener('scroll', onScroll);
      node.removeEventListener('wheel', onIntent);
      node.removeEventListener('pointerdown', onIntent);
      node.removeEventListener('keydown', onIntent);
      doc.removeEventListener('visibilitychange', schedule);
      view.removeEventListener('focus', schedule);
      view.removeEventListener('pageshow', schedule);
    },
  };
}
