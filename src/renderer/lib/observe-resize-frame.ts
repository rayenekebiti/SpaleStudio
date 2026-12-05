export function observeResizeFrame(target: Element, onResize: () => void): () => void {
  const view = target.ownerDocument.defaultView;
  if (!view) return () => {};
  let disposed = false;
  let frame: number | null = null;
  const observer = new view.ResizeObserver(() => {
    if (disposed || frame !== null) return;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      if (!disposed) onResize();
    });
  });
  observer.observe(target);
  return () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = null;
  };
}
