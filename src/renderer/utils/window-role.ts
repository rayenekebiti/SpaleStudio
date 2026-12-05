export function isFloatingWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.spalestudio?.isFloatingWindow?.() ??
    new URLSearchParams(window.location.search).has('floating')
  );
}

export function isPrimaryWindow(): boolean {
  return !isFloatingWindow();
}
