const answer = (v) => { try { window.__TAURI__.event.emit('spale:dialog', '%NONCE%' + String(v)); } catch (e) {} };
window.addEventListener('pagehide', () => answer('2'));
const wire = () => {
  document.getElementById('btnCancel').onclick = () => answer('2');
  document.getElementById('btnNo').onclick = () => answer('1');
  document.getElementById('btnOk').onclick = () => answer('0');
  document.getElementById('btnOk').focus();
};
if (document.readyState === 'loading') { window.addEventListener('load', wire); } else { wire(); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer('2'); });
