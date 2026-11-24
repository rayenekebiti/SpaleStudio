let tooltipEl: HTMLDivElement | null = null;
let showTimer: ReturnType<typeof setTimeout> | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let currentTarget: HTMLElement | null = null;
let storedTitle = '';

const SHOW_DELAY = 500;
const HIDE_DELAY = 80;
const OFFSET_Y = 8;
const EDGE_PAD = 12;

function ensureTooltipEl(): HTMLDivElement {
  if (!tooltipEl) {
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'spale-tooltip';
    tooltipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(tooltipEl);
  }
  return tooltipEl;
}

function show(target: HTMLElement, text: string, x: number, y: number) {
  const el = ensureTooltipEl();
  el.textContent = text;
  el.classList.remove('visible');

  el.style.left = '0px';
  el.style.top = '0px';
  el.style.visibility = 'hidden';
  el.classList.add('visible');

  requestAnimationFrame(() => {
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let posX = x - rect.width / 2;
    let posY = y + OFFSET_Y;

    if (posY + rect.height > vh - EDGE_PAD) {
      posY = y - rect.height - OFFSET_Y;
    }

    if (posX < EDGE_PAD) posX = EDGE_PAD;
    if (posX + rect.width > vw - EDGE_PAD) posX = vw - rect.width - EDGE_PAD;

    el.style.left = `${Math.round(posX)}px`;
    el.style.top = `${Math.round(posY)}px`;
    el.style.visibility = '';
    el.classList.add('visible');
  });
}

function hide() {
  if (tooltipEl) {
    tooltipEl.classList.remove('visible');
  }
  if (currentTarget && storedTitle) {
    currentTarget.setAttribute('title', storedTitle);
  }
  currentTarget = null;
  storedTitle = '';
}

function clearTimers() {
  if (showTimer) { clearTimeout(showTimer); showTimer = null; }
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
}

function handleMouseOver(e: MouseEvent) {
  const target = (e.target as HTMLElement)?.closest?.('[title]') as HTMLElement | null;
  if (!target) return;

  const title = target.getAttribute('title');
  if (!title || !title.trim()) return;

  if (target === currentTarget) return;

  clearTimers();

  storedTitle = title;
  currentTarget = target;
  target.removeAttribute('title');

  showTimer = setTimeout(() => {
    const rect = target.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.bottom;
    show(target, storedTitle, cx, cy);
  }, SHOW_DELAY);
}

function handleMouseOut(e: MouseEvent) {
  const target = (e.target as HTMLElement)?.closest?.('[data-spale-tooltip-active]') as HTMLElement | null;

  clearTimers();
  hideTimer = setTimeout(hide, HIDE_DELAY);
}

function handleMouseMove(e: MouseEvent) {
}

function handleScroll() {
  clearTimers();
  hide();
}

function handleMouseDown() {
  clearTimers();
  hide();
}

function handleKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    clearTimers();
    hide();
  }
}

export function initGlobalTooltip() {
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
      return;
    }
  } catch { }
  document.addEventListener('mouseover', handleMouseOver, true);

  document.addEventListener('mouseout', (e: MouseEvent) => {
    if (!currentTarget) return;

    const related = e.relatedTarget as HTMLElement | null;
    if (!related || !currentTarget.contains(related)) {
      clearTimers();
      hideTimer = setTimeout(hide, HIDE_DELAY);
    }
  }, true);

  document.addEventListener('scroll', handleScroll, true);
  document.addEventListener('mousedown', handleMouseDown, true);
  document.addEventListener('keydown', handleKeyDown, true);

  window.addEventListener('blur', () => {
    clearTimers();
    hide();
  });
}
