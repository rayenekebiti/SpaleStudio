import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  X, CheckCircle, XCircle, Loader, FolderOpen, Download,
  Copy, RefreshCw, ChevronDown, ChevronRight, Smartphone,
  Clock, Terminal, Package, Monitor, Play,
} from 'lucide-react';
import { useAndroidStore } from '../../stores/android-store';


function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remaining = s % 60;
  return `${m}m ${remaining}s`;
}


const StepIcon: React.FC<{ status: string }> = ({ status }) => {
  if (status === 'active') return <Loader size={14} className="spin" />;
  if (status === 'done') return <CheckCircle size={14} />;
  if (status === 'failed') return <XCircle size={14} />;
  return <div style={{ width: 14, height: 14, borderRadius: '50%', border: '1.5px solid rgba(255,255,255,0.15)' }} />;
};


export const BuildProgressPanel: React.FC = () => {
  const {
    showBuildProgress, setShowBuildProgress,
    buildProgress, startAdvancedBuild,
    setShowDevicePicker, setShowBuildModal,
    devices, selectedDeviceId, refreshDevices,
    avds, launchEmulator,
  } = useAndroidStore();

  const [showLogs, setShowLogs] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [installStatus, setInstallStatus] = useState<'idle' | 'installing' | 'success' | 'failed' | 'uninstalling'>('idle');
  const [installError, setInstallError] = useState<string | null>(null);
  const [launchingAvd, setLaunchingAvd] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const logEndRef = useRef<HTMLDivElement>(null);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!buildProgress.isRunning || !buildProgress.startTime) return;
    const interval = setInterval(() => {
      setElapsed(Date.now() - buildProgress.startTime!);
    }, 1000);
    return () => clearInterval(interval);
  }, [buildProgress.isRunning, buildProgress.startTime]);

  useEffect(() => {
    if (buildProgress.endTime && buildProgress.startTime) {
      setElapsed(buildProgress.endTime - buildProgress.startTime);
    }
  }, [buildProgress.endTime]);

  useEffect(() => {
    if (showLogs && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [buildProgress.logs.length, showLogs]);

  const handleOpenFolder = useCallback(async () => {
    const outputPath = buildProgress.finalOutputPath || buildProgress.outputPath;
    if (outputPath) {
      const dir = outputPath.replace(/[/\\][^/\\]+$/, '');
      await window.spalestudio.androidRevealInExplorer(dir);
    }
  }, [buildProgress.finalOutputPath, buildProgress.outputPath]);

  const handleCopyPath = useCallback(() => {
    const outputPath = buildProgress.finalOutputPath || buildProgress.outputPath;
    if (outputPath) {
      window.spalestudio.clipboardWriteText(outputPath);
    }
  }, [buildProgress.finalOutputPath, buildProgress.outputPath]);

  const doInstall = useCallback(async (apkPath: string, deviceId: string) => {
    setInstallStatus('installing');
    setInstallError(null);
    try {
      const result = await window.spalestudio.androidInstallApk(apkPath, deviceId);
      if (result.success) {
        setInstallStatus('success');
        const pkgName = useAndroidStore.getState().projectInfo?.packageName;
        if (pkgName) {
          await window.spalestudio.androidLaunchApp(deviceId, pkgName);
        }
      } else {
        setInstallStatus('failed');
        setInstallError(result.error || 'Install failed');
      }
    } catch (e: any) {
      setInstallStatus('failed');
      setInstallError(e.message || 'Install failed');
    }
  }, []);

  const handleInstall = useCallback(async () => {
    const outputPath = buildProgress.finalOutputPath || buildProgress.outputPath;
    if (!outputPath) {
      setInstallStatus('failed');
      setInstallError('No APK found — build output not detected');
      return;
    }

    await refreshDevices();
    const onlineDevices = useAndroidStore.getState().devices.filter(d => d.status === 'online');

    if (onlineDevices.length === 0) {
      setInstallStatus('failed');
      setInstallError('No device connected — connect a device or start an emulator');
      return;
    }

    if (onlineDevices.length === 1) {
      doInstall(outputPath, onlineDevices[0].id);
    } else {
      setShowDevicePicker(true, (deviceId: string) => {
        doInstall(outputPath, deviceId);
      });
    }
  }, [buildProgress.finalOutputPath, buildProgress.outputPath, doInstall, refreshDevices]);

  const handleUninstall = useCallback(async () => {
    const pkgName = useAndroidStore.getState().projectInfo?.packageName;
    if (!pkgName) return;

    await refreshDevices();
    const onlineDevices = useAndroidStore.getState().devices.filter(d => d.status === 'online');
    if (onlineDevices.length === 0) {
      setInstallError('No device connected');
      return;
    }

    const doUninstall = async (deviceId: string) => {
      setInstallStatus('uninstalling');
      setInstallError(null);
      try {
        const result = await window.spalestudio.androidUninstallApp(deviceId, pkgName);
        if (result.success) {
          setInstallStatus('idle');
        } else {
          setInstallStatus('failed');
          setInstallError(result.error || 'Uninstall failed');
        }
      } catch (e: any) {
        setInstallStatus('failed');
        setInstallError(e.message || 'Uninstall failed');
      }
    };

    if (onlineDevices.length === 1) {
      doUninstall(onlineDevices[0].id);
    } else {
      setShowDevicePicker(true, (deviceId: string) => doUninstall(deviceId));
    }
  }, [refreshDevices]);

  const handleRebuild = useCallback(() => {
    setShowBuildProgress(false);
    setShowBuildModal(true);
  }, []);

  if (!showBuildProgress) return null;

  const { status, steps, currentStep, config } = buildProgress;
  const isRunning = buildProgress.isRunning;
  const isDone = status === 'success' || status === 'failed';
  const outputPath = buildProgress.finalOutputPath || buildProgress.outputPath;

  const doneSteps = steps.filter(s => s.status === 'done').length;
  const progressPct = isDone
    ? 100
    : Math.max(5, Math.round((doneSteps / steps.length) * 100));

  return (
    <div className="build-progress-overlay" onClick={e => { if (e.target === e.currentTarget && isDone) setShowBuildProgress(false); }}>
      <div className="build-progress">
        <div className="bp-header">
          <div className={`bp-header-icon ${status === 'building' ? 'building' : status}`}>
            {isRunning ? (
              <Loader size={20} className="spin" />
            ) : status === 'success' ? (
              <CheckCircle size={20} />
            ) : (
              <XCircle size={20} />
            )}
          </div>
          <div className="bp-header-text">
            <div className="bp-title">
              {isRunning ? 'Building...' : status === 'success' ? 'Build Succeeded' : 'Build Failed'}
            </div>
            <div className="bp-subtitle">
              {config ? `${config.module}:${config.buildVariant} (${config.outputType.toUpperCase()})` : 'Build'}
            </div>
          </div>
          <div className="bp-elapsed">
            <Clock size={13} style={{ marginRight: 4, opacity: 0.5 }} />
            {formatElapsed(elapsed)}
          </div>
        </div>

        <div className="bp-progress-bar">
          <div
            className={`bp-progress-fill ${isRunning && doneSteps === 0 ? 'indeterminate' : ''} ${status === 'success' ? 'success' : status === 'failed' ? 'failed' : ''}`}
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="bp-steps">
          {steps.map(s => (
            <div key={s.step} className={`bp-step ${s.status}`}>
              <div className="bp-step-icon">
                <StepIcon status={s.status} />
              </div>
              <span className="bp-step-label">{s.label}</span>
            </div>
          ))}
        </div>

        <div className="bp-log-section">
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button className="bp-log-toggle" onClick={() => setShowLogs(!showLogs)} style={{ flex: 1 }}>
              {showLogs ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <Terminal size={12} />
              Build Output ({buildProgress.logs.length} lines)
            </button>
            {buildProgress.logs.length > 0 && (
              <button
                className={`bm-btn ${pathCopied ? 'bm-btn-primary' : 'bm-btn-ghost'}`}
                style={{ padding: '2px 8px', fontSize: 10 }}
                onClick={() => {
                  window.spalestudio.clipboardWriteText(buildProgress.logs.join('\n'));
                  setPathCopied(true);
                  if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
                  copyTimeoutRef.current = setTimeout(() => setPathCopied(false), 1500);
                }}
              >
                {pathCopied ? <><CheckCircle size={10} /> Copied!</> : <><Copy size={10} /> Copy</>}
              </button>
            )}
          </div>
          {showLogs && (
            <div className="bp-log-container">
              {buildProgress.logs.map((line, i) => {
                const lower = line.toLowerCase();
                const cls = lower.includes('error') || lower.includes('fail')
                  ? 'error'
                  : lower.includes('warn')
                    ? 'warn'
                    : lower.includes('success') || lower.includes('build successful')
                      ? 'success'
                      : '';
                return (
                  <div key={i} className={`bp-log-line ${cls}`}>
                    {line}
                  </div>
                );
              })}
              <div ref={logEndRef} />
            </div>
          )}
        </div>

        {isDone && (
          <div className="bp-result">
            {status === 'success' ? (
              <div className="bp-result-card" style={{ flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}>
                  <Package size={18} className="bp-result-icon" />
                  <div className="bp-result-info" style={{ flex: 1, minWidth: 0 }}>
                    <div className="bp-result-label">Build succeeded</div>
                    <div className="bp-result-path" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{outputPath || 'Build completed successfully'}</div>
                  </div>
                </div>
                {config?.outputType === 'apk' && (
                  <div style={{ display: 'flex', gap: 6, width: '100%' }}>
                    {installStatus === 'success' ? (
                      <>
                        <button
                          className="bm-btn bm-btn-primary"
                          style={{ flex: 1, justifyContent: 'center', padding: '8px 16px', fontSize: 13, fontWeight: 600 }}
                          onClick={handleInstall}
                        >
                          <Play size={14} /> Reinstall & Run
                        </button>
                        <button
                          className="bm-btn bm-btn-danger"
                          style={{ justifyContent: 'center', padding: '8px 16px', fontSize: 13, fontWeight: 600 }}
                          onClick={handleUninstall}
                        >
                          <XCircle size={14} /> Uninstall
                        </button>
                      </>
                    ) : (
                      <button
                        className={`bm-btn ${installStatus === 'failed' ? 'bm-btn-danger' : 'bm-btn-primary'}`}
                        style={{ flex: 1, justifyContent: 'center', padding: '8px 16px', fontSize: 13, fontWeight: 600 }}
                        onClick={handleInstall}
                        disabled={installStatus === 'installing' || installStatus === 'uninstalling'}
                      >
                        {installStatus === 'installing' ? <><Loader size={14} className="spin" /> Installing & Launching...</> :
                         installStatus === 'uninstalling' ? <><Loader size={14} className="spin" /> Uninstalling...</> :
                         <><Play size={14} /> Install & Run</>}
                      </button>
                    )}
                  </div>
                )}
                {outputPath && (
                  <div style={{ display: 'flex', gap: 6, width: '100%' }}>
                    <button
                      className="bm-btn bm-btn-secondary"
                      style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
                      onClick={handleOpenFolder}
                    >
                      <FolderOpen size={12} /> Open Folder
                    </button>
                    <button
                      className={`bm-btn ${pathCopied ? 'bm-btn-primary' : 'bm-btn-secondary'}`}
                      style={{ flex: 1, justifyContent: 'center', fontSize: 11 }}
                      onClick={() => {
                        window.spalestudio.clipboardWriteText(outputPath);
                        setPathCopied(true);
                        if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
                        copyTimeoutRef.current = setTimeout(() => setPathCopied(false), 1500);
                      }}
                    >
                      {pathCopied ? <><CheckCircle size={12} /> Copied!</> : <><Copy size={12} /> Copy Path</>}
                    </button>
                  </div>
                )}
              </div>
            ) : status === 'failed' ? (
              <div className="bp-result-card failed">
                <XCircle size={18} className="bp-result-icon" />
                <div className="bp-result-info" style={{ flex: 1 }}>
                  <div className="bp-result-label">Build failed</div>
                  <div className="bp-result-path">Check the build output for details</div>
                </div>
                <button
                  className={`bm-btn ${pathCopied ? 'bm-btn-primary' : 'bm-btn-secondary'}`}
                  style={{ flexShrink: 0, padding: '4px 10px', fontSize: 11 }}
                  onClick={() => {
                    const logText = buildProgress.logs.join('\n');
                    window.spalestudio.clipboardWriteText(logText);
                    setPathCopied(true);
                    if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
                    copyTimeoutRef.current = setTimeout(() => setPathCopied(false), 1500);
                  }}
                >
                  {pathCopied ? <><CheckCircle size={12} /> Copied!</> : <><Copy size={12} /> Copy Logs</>}
                </button>
              </div>
            ) : null}
          </div>
        )}

        {installError && (
          <div className="bp-result">
            <div className="bp-result-card failed">
              <XCircle size={18} className="bp-result-icon" />
              <div className="bp-result-info">
                <div className="bp-result-label">Install failed</div>
                <div className="bp-result-path">{installError}</div>
              </div>
            </div>
          </div>
        )}

        {isDone && status === 'success' && config?.outputType === 'apk' && (() => {
          const onlineDevices = devices.filter(d => d.status === 'online');
          if (onlineDevices.length > 0) return null;
          return (
            <div className="bp-result">
              <div className="bp-result-card" style={{ flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Smartphone size={16} style={{ opacity: 0.5 }} />
                  <div className="bp-result-info">
                    <div className="bp-result-label">No device connected</div>
                    <div className="bp-result-path">Connect a device or start an emulator to install</div>
                  </div>
                  <button
                    className="bm-btn bm-btn-ghost"
                    onClick={async () => { setIsRefreshing(true); await refreshDevices(); setIsRefreshing(false); }}
                    disabled={isRefreshing}
                    style={{ marginLeft: 'auto' }}
                  >
                    <RefreshCw size={12} className={isRefreshing ? 'spin' : ''} /> Refresh
                  </button>
                </div>
                {avds.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                    {avds.map((avd: any) => (
                      <button
                        key={avd.name}
                        className="bm-btn bm-btn-secondary"
                        onClick={async () => {
                          setLaunchingAvd(avd.name);
                          await launchEmulator(avd.name);
                          setTimeout(async () => {
                            await refreshDevices();
                            setLaunchingAvd(null);
                          }, 5000);
                        }}
                        disabled={launchingAvd === avd.name}
                        style={{ fontSize: 11 }}
                      >
                        {launchingAvd === avd.name ? <Loader size={11} className="spin" /> : <Play size={11} />}
                        {avd.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        <div className="bp-footer">
          {isDone && (
            <button className="bm-btn bm-btn-secondary" onClick={handleRebuild}>
              <RefreshCw size={13} /> Rebuild
            </button>
          )}
          <div style={{ flex: 1 }} />
          {isDone && (
            <button className="bm-btn bm-btn-ghost" onClick={() => setShowBuildProgress(false)}>
              Close
            </button>
          )}
          {isRunning && (
            <button className="bm-btn bm-btn-ghost" onClick={() => setShowBuildProgress(false)}>
              Minimize
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
