(() => {
  const TOKEN = '%TOKEN%';
  const PREFIX = '__SPALE_OPEN__';
  const report = (url) => {
    try {
      const href = new URL(String(url), location.href).href;
      if (!/^https?:/i.test(href)) return;
      const payload = JSON.stringify({ url: href, token: TOKEN });
      const b64 = btoa(unescape(encodeURIComponent(payload)));
      const prev = document.title;
      document.title = PREFIX + b64;
      setTimeout(() => { if (document.title.startsWith(PREFIX)) document.title = prev; }, 0);
    } catch (_) {}
  };
  try {
    window.open = function (url) { if (url) report(url); return null; };
  } catch (_) {}
  const anchorOf = (e) => {
    const t = e.target;
    return t && t.closest ? t.closest('a[href]') : null;
  };
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = anchorOf(e);
    if (!a) return;
    const target = (a.getAttribute('target') || '').toLowerCase();
    if (target !== '_blank' && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault(); e.stopPropagation();
    report(a.href);
  }, true);
  document.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const a = anchorOf(e);
    if (!a) return;
    e.preventDefault(); e.stopPropagation();
    report(a.href);
  }, true);
  const deny = function () {
    return Promise.reject(new DOMException('Fullscreen is disabled in the embedded browser', 'NotAllowedError'));
  };
  try { Element.prototype.requestFullscreen = deny; } catch (_) {}
  try { Element.prototype.webkitRequestFullscreen = deny; } catch (_) {}
  try { Object.defineProperty(document, 'fullscreenEnabled', { get: () => false, configurable: true }); } catch (_) {}
  try { Object.defineProperty(document, 'webkitFullscreenEnabled', { get: () => false, configurable: true }); } catch (_) {}
})();