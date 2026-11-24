import React, { useEffect, useMemo } from 'react';
import { Smartphone, Wifi, Usb, RefreshCw, AlertTriangle, Lock } from 'lucide-react';
import { useAndroidStore } from '../../../stores/android-store';
import { useAndroidFilesStore } from '../../../stores/android-files-store';
import { useT } from '../../../lib/i18n';
import { ExplorerView } from './ExplorerView';


function formatBytes(b: number, t: (k: string) => string): string {
  if (!Number.isFinite(b) || b <= 0) return `0 ${t('common.bytes')}`;
  if (b < 1024) return `${b} ${t('common.bytes')}`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} ${t('common.kb')}`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} ${t('common.mb')}`;
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} ${t('common.gb')}`;
}

export const AndroidFilesPanel: React.FC = () => {
  const t = useT();
  const { devices, refreshDevices, isRefreshingDevices } = useAndroidStore();
  const selectedDeviceId = useAndroidFilesStore((s) => s.selectedDeviceId);
  const selectDevice = useAndroidFilesStore((s) => s.selectDevice);

  useEffect(() => {
    refreshDevices();
  }, []);

  const onlineDevices = useMemo(() => devices.filter((d) => d.status === 'online'), [devices]);
  useEffect(() => {
    if (!selectedDeviceId && onlineDevices.length === 1) {
      void selectDevice(onlineDevices[0].id);
    }
  }, [selectedDeviceId, onlineDevices.length]);

  const selectedDevice = devices.find((d) => d.id === selectedDeviceId) || null;

  if (selectedDeviceId && selectedDevice && selectedDevice.status === 'online') {
    return (
      <ExplorerView
        deviceId={selectedDeviceId}
        deviceName={selectedDevice.name}
        onSwitchDevice={() => selectDevice(null)}
      />
    );
  }

  return (
    <div className="afp-picker-wrap">
      <div className="afp-picker-header">
        <Smartphone size={16} style={{ color: '#3DDC84' }} />
        <span className="afp-picker-title">{t('android.files.title')}</span>
        <div style={{ flex: 1 }} />
        <button
          className="afp-icon-btn"
          onClick={() => refreshDevices()}
          disabled={isRefreshingDevices}
          title={t('common.refresh')}
        >
          <RefreshCw size={13} className={isRefreshingDevices ? 'spin' : ''} />
        </button>
      </div>

      {devices.length === 0 ? (
        <div className="afp-empty">
          <Smartphone size={36} strokeWidth={1.2} />
          <span className="afp-empty-title">{t('android.files.no_devices')}</span>
          <span className="afp-empty-desc">{t('android.files.no_devices_hint')}</span>
        </div>
      ) : (
        <div className="afp-device-grid">
          {devices.map((d) => {
            const online = d.status === 'online';
            const unauthorized = d.status === 'unauthorized';
            const conn = d.connectionType === 'wifi' ? 'wifi' : d.type === 'emulator' ? 'emulator' : 'usb';
            return (
              <button
                key={d.id}
                className={`afp-device-card ${online ? 'online' : ''} ${unauthorized ? 'unauthorized' : ''}`}
                onClick={() => online && selectDevice(d.id)}
                disabled={!online}
              >
                <div className="afp-device-card-icon">
                  {conn === 'wifi' ? <Wifi size={20} /> : conn === 'emulator' ? <Smartphone size={20} /> : <Usb size={20} />}
                </div>
                <div className="afp-device-card-info">
                  <span className="afp-device-card-name">{d.name}</span>
                  <span className="afp-device-card-id">{d.id}</span>
                  {unauthorized && (
                    <span className="afp-device-card-warn">
                      <Lock size={11} /> {t('android.files.unauthorized_hint')}
                    </span>
                  )}
                  {d.status === 'offline' && (
                    <span className="afp-device-card-warn">
                      <AlertTriangle size={11} /> {t('android.files.offline_hint')}
                    </span>
                  )}
                </div>
                <span className={`afp-device-card-status ${d.status}`}>
                  {d.status === 'online'
                    ? '●'
                    : d.status === 'offline'
                      ? '○'
                      : d.status === 'unauthorized'
                        ? '!'
                        : d.status}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export { formatBytes };
