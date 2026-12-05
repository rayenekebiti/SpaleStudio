const answer = (v) => { try { window.__TAURI__.event.emit('spale:dialog', '%NONCE%' + String(v)); } catch (e) {} };
window.addEventListener('pagehide', () => answer('%ESCAPE%'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { answer('%ESCAPE%'); }
  if (e.key === 'Enter') { const ok = document.getElementById('btnOk'); if (ok && document.activeElement !== document.getElementById('btnCancel')) ok.click(); }
});
const wire = () => {
  const c = document.getElementById('btnCancel'); if (c) c.onclick = () => answer('%ESCAPE%');
  const i = document.getElementById('inp');
  const o = document.getElementById('btnOk');
  if (o) o.onclick = () => answer(i ? ('ok:' + i.value) : 'ok');
  (i || c || o || document.body).focus();
  if (i) i.select();
};
if (document.readyState === 'loading') { window.addEventListener('load', wire); } else { wire(); }
