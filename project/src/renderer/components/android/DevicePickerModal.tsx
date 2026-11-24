import React, { useState, useEffect, useCallback } from 'react';
import {
  X, Monitor, Usb, Wifi, RefreshCw, Smartphone, Check, Loader,
  Radio, Link2, AlertCircle, CheckCircle2,
} from 'lucide-react';
import { useAndroidStore, type AndroidDevice } from '../../stores/android-store';

type Mode = 'usb' | 'wifi';

interface MdnsService {
  name: string;
  type: 'pairing' | 'connect';
  host: string;
  port: number;
}

interface ToastState {
  kind: 'success' | 'error';
  text: string;
}

export const DevicePickerModal: React.FC = () => {
  const {
    showDevicePicker, setShowDevicePicker, devicePickerCallback,
    devices, isRefreshingDevices, refreshDevices,
  } = useAndroidStore();

  const [mode, setMode] = useState<Mode>('usb');
  const [selected, setSelected] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const [mdnsServices, setMdnsServices] = useState<MdnsService[]>([]);
  const [scanningMdns, setScanningMdns] = useState(false);
  const [pairHost, setPairHost] = useState('');
  const [pairPort, setPairPort] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [connectHost, setConnectHost] = useState('');
  const [connectPort, setConnectPort] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  useEffect(() => {
    if (showDevicePicker) {
      refreshDevices();
      setSelected(null);
      setInstalling(false);
      setToast(null);
    }
  }, [showDevicePicker]);

  useEffect(() => {
    if (showDevicePicker && mode === 'wifi' && mdnsServices.length === 0 && !scanningMdns) {
      scanMdns();
    }
  }, [mode, showDevicePicker]);

  const scanMdns = useCallback(async () => {
    setScanningMdns(true);
    try {
      const services = await window.spalestudio.androidScanMdns();
      setMdnsServices(services || []);
    } catch (e) {
      console.error('[DevicePicker] mDNS scan failed:', e);
    } finally {
      setScanningMdns(false);
    }
  }, []);

  const showToast = (kind: 'success' | 'error', text: string): void => {
    setToast({ kind, text });
    setTimeout(() => setToast(null), 4500);
  };

  const handlePair = useCallback(async () => {
    if (!pairHost || !pairPort || !pairCode) {
      showToast('error', 'Fill host, port and the 6-digit code');
      return;
    }
    setBusy(true);
    try {
      const r = await window.spalestudio.androidWifiPair(pairHost, pairPort, pairCode);
      if (r.success) {
        showToast('success', r.message || 'Paired successfully — now click Connect or scan');
        setPairCode('');
        await scanMdns();
        await refreshDevices();
      } else {
        showToast('error', r.error || 'Pairing failed');
      }
    } catch (e: any) {
      showToast('error', e?.message || 'Pairing failed');
    } finally {
      setBusy(false);
    }
  }, [pairHost, pairPort, pairCode]);

  const handleConnect = useCallback(async (host?: string, port?: string | number) => {
    const h = host ?? connectHost;
    const p = port ?? connectPort;
    if (!h || !p) {
      showToast('error', 'Fill host and port');
      return;
    }
    setBusy(true);
    try {
      const r = await window.spalestudio.androidWifiConnect(h, p);
      if (r.success) {
        showToast('success', r.message || 'Connected');
        await refreshDevices();
      } else {
        showToast('error', r.error || 'Connect failed');
      }
    } catch (e: any) {
      showToast('error', e?.message || 'Connect failed');
    } finally {
      setBusy(false);
    }
  }, [connectHost, connectPort]);

  const handleDisconnect = useCallback(async (deviceId: string) => {
    setBusy(true);
    try {
      await window.spalestudio.androidWifiDisconnect(deviceId);
      await refreshDevices();
    } finally {
      setBusy(false);
    }
  }, []);

  const handleConfirm = useCallback(async () => {
    if (!selected || !devicePickerCallback) return;
    setInstalling(true);
    try {
      await devicePickerCallback(selected);
    } catch (e) {
      console.error('[DevicePicker] Install failed:', e);
    }
    setInstalling(false);
    setShowDevicePicker(false);
  }, [selected, devicePickerCallback]);

  if (!showDevicePicker) return null;

  const usbDevices = devices.filter(
    (d) => d.type === 'emulator' || (d.type === 'physical' && d.connectionType !== 'wifi')
  );
  const wifiDevices = devices.filter((d) => d.connectionType === 'wifi');

  const renderDeviceRow = (d: AndroidDevice, allowDisconnect = false) => {
    const isOnline = d.status === 'online';
    const isSelected = selected === d.id;
    return (
      <button
        key={d.id}
        className={`dp-device ${isSelected ? 'selected' : ''} ${!isOnline ? 'offline' : ''}`}
        onClick={() => isOnline && setSelected(d.id)}
        disabled={!isOnline}
      >
        <div className="dp-device-icon">
          {d.type === 'emulator' ? <Monitor size={16} /> :
            d.connectionType === 'wifi' ? <Wifi size={16} /> : <Usb size={16} />}
        </div>
        <div className="dp-device-info">
          <span className="dp-device-name">{d.name}</span>
          <span className="dp-device-id">{d.id}</span>
        </div>
        <span className={`dp-device-status ${d.status}`}>
          {d.status === 'online' ? 'Online' : d.status === 'offline' ? 'Offline' : d.status}
        </span>
        {allowDisconnect && (
          <span
            role="button"
            className="dp-device-disconnect"
            onClick={(e) => { e.stopPropagation(); handleDisconnect(d.id); }}
            title="Disconnect"
          >
            <X size={12} />
          </span>
        )}
        {isSelected && <Check size={14} style={{ color: '#3DDC84' }} />}
      </button>
    );
  };

  const physicalUsbDevices = usbDevices.filter((d) => d.type === 'physical');
  const emulators = usbDevices.filter((d) => d.type === 'emulator');

  return (
    <div className="device-picker-overlay" onClick={(e) => { if (e.target === e.currentTarget) setShowDevicePicker(false); }}>
      <div className="device-picker dp-modern">
        <div className="dp-header">
          <Smartphone size={16} style={{ color: '#3DDC84' }} />
          <span className="dp-title">Select Target Device</span>
          <button className="build-modal-close" onClick={() => setShowDevicePicker(false)}>
            <X size={14} />
          </button>
        </div>

        <div className="dp-mode-toggle" role="tablist">
          <button
            role="tab"
            aria-selected={mode === 'usb'}
            className={`dp-mode-btn ${mode === 'usb' ? 'active' : ''}`}
            onClick={() => setMode('usb')}
          >
            <Usb size={14} /> <span>USB / Emulator</span>
            {usbDevices.length > 0 && <span className="dp-mode-badge">{usbDevices.length}</span>}
          </button>
          <button
            role="tab"
            aria-selected={mode === 'wifi'}
            className={`dp-mode-btn ${mode === 'wifi' ? 'active' : ''}`}
            onClick={() => setMode('wifi')}
          >
            <Wifi size={14} /> <span>Wi-Fi</span>
            {wifiDevices.length > 0 && <span className="dp-mode-badge">{wifiDevices.length}</span>}
          </button>
        </div>

        <div className="dp-body">
          {toast && (
            <div className={`dp-toast dp-toast-${toast.kind}`}>
              {toast.kind === 'success' ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
              <span>{toast.text}</span>
            </div>
          )}

          {mode === 'usb' && (
            <>
              {usbDevices.length === 0 ? (
                <div className="dp-empty">
                  <Usb size={24} style={{ opacity: 0.3, marginBottom: 8 }} />
                  <div>No USB devices or emulators</div>
                  <div style={{ fontSize: '11px', opacity: 0.5, marginTop: 4 }}>
                    Plug a device via USB cable or start an emulator
                  </div>
                </div>
              ) : (
                <>
                  {physicalUsbDevices.length > 0 && (
                    <>
                      <div className="dp-section-label">Physical Devices</div>
                      {physicalUsbDevices.map((d) => renderDeviceRow(d))}
                    </>
                  )}
                  {emulators.length > 0 && (
                    <>
                      <div className="dp-section-label">Emulators</div>
                      {emulators.map((d) => renderDeviceRow(d))}
                    </>
                  )}
                </>
              )}
            </>
          )}

          {mode === 'wifi' && (
            <>
              {wifiDevices.length > 0 && (
                <>
                  <div className="dp-section-label">Connected over Wi-Fi</div>
                  {wifiDevices.map((d) => renderDeviceRow(d, true))}
                </>
              )}

              <div className="dp-wifi-card">
                <div className="dp-wifi-card-head">
                  <Radio size={13} />
                  <span>Nearby devices (mDNS)</span>
                  <button
                    className="dp-wifi-icon-btn"
                    onClick={scanMdns}
                    disabled={scanningMdns}
                    title="Re-scan"
                  >
                    <RefreshCw size={12} className={scanningMdns ? 'spin' : ''} />
                  </button>
                </div>
                {scanningMdns ? (
                  <div className="dp-wifi-empty">Scanning local network...</div>
                ) : mdnsServices.length === 0 ? (
                  <div className="dp-wifi-empty">
                    No devices broadcasting. Enable <strong>Wireless debugging</strong> on the phone
                    (Settings → System → Developer options → Wireless debugging) and make sure it is on
                    the same Wi-Fi as this computer.
                  </div>
                ) : (
                  <div className="dp-mdns-list">
                    {mdnsServices.map((s) => (
                      <div key={`${s.name}-${s.type}`} className="dp-mdns-row">
                        <div className="dp-mdns-icon">
                          {s.type === 'pairing' ? <Link2 size={13} /> : <Wifi size={13} />}
                        </div>
                        <div className="dp-mdns-info">
                          <span className="dp-mdns-name">{s.name}</span>
                          <span className="dp-mdns-addr">{s.host}:{s.port}</span>
                        </div>
                        <span className="dp-mdns-kind">{s.type === 'pairing' ? 'Pair' : 'Connect'}</span>
                        {s.type === 'connect' ? (
                          <button
                            className="dp-wifi-mini-btn"
                            onClick={() => handleConnect(s.host, s.port)}
                            disabled={busy}
                          >
                            Connect
                          </button>
                        ) : (
                          <button
                            className="dp-wifi-mini-btn ghost"
                            onClick={() => { setPairHost(s.host); setPairPort(String(s.port)); }}
                          >
                            Use →
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="dp-wifi-card">
                <div className="dp-wifi-card-head">
                  <Link2 size={13} />
                  <span>Pair new device</span>
                </div>
                <div className="dp-wifi-card-help">
                  On phone: <strong>Pair device with pairing code</strong>. Enter the IP, port and the
                  6-digit code shown.
                </div>
                <div className="dp-wifi-row">
                  <input
                    className="dp-wifi-input"
                    placeholder="192.168.1.50"
                    value={pairHost}
                    onChange={(e) => setPairHost(e.target.value.trim())}
                    spellCheck={false}
                  />
                  <input
                    className="dp-wifi-input dp-wifi-input-port"
                    placeholder="37841"
                    value={pairPort}
                    onChange={(e) => setPairPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                    spellCheck={false}
                  />
                  <input
                    className="dp-wifi-input dp-wifi-input-code"
                    placeholder="123456"
                    value={pairCode}
                    onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    spellCheck={false}
                  />
                  <button
                    className="dp-wifi-btn"
                    onClick={handlePair}
                    disabled={busy || !pairHost || !pairPort || pairCode.length !== 6}
                  >
                    {busy ? <Loader size={12} className="spin" /> : <Link2 size={12} />} Pair
                  </button>
                </div>
              </div>

              <div className="dp-wifi-card">
                <div className="dp-wifi-card-head">
                  <Wifi size={13} />
                  <span>Connect to known device</span>
                </div>
                <div className="dp-wifi-card-help">
                  Phone is already paired. Use the connect IP and port from the main wireless-debugging
                  screen.
                </div>
                <div className="dp-wifi-row">
                  <input
                    className="dp-wifi-input"
                    placeholder="192.168.1.50"
                    value={connectHost}
                    onChange={(e) => setConnectHost(e.target.value.trim())}
                    spellCheck={false}
                  />
                  <input
                    className="dp-wifi-input dp-wifi-input-port"
                    placeholder="5555"
                    value={connectPort}
                    onChange={(e) => setConnectPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                    spellCheck={false}
                  />
                  <button
                    className="dp-wifi-btn"
                    onClick={() => handleConnect()}
                    disabled={busy || !connectHost || !connectPort}
                  >
                    {busy ? <Loader size={12} className="spin" /> : <Wifi size={12} />} Connect
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="dp-footer">
          <button
            className="bm-btn bm-btn-ghost"
            onClick={() => refreshDevices()}
            disabled={isRefreshingDevices}
          >
            <RefreshCw size={12} className={isRefreshingDevices ? 'spin' : ''} /> Refresh
          </button>
          <div style={{ flex: 1 }} />
          <button className="bm-btn bm-btn-ghost" onClick={() => setShowDevicePicker(false)}>
            Cancel
          </button>
          <button
            className="bm-btn bm-btn-primary"
            onClick={handleConfirm}
            disabled={!selected || installing}
          >
            {installing ? <><Loader size={13} className="spin" /> Installing...</> : 'Install'}
          </button>
        </div>
      </div>
    </div>
  );
};
