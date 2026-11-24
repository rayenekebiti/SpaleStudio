import { emulatorCrashEvent } from '../../lib/android/emulator-events';
import React, { useState, useRef, useCallback, useEffect, useLayoutEffect } from 'react';
import {
  Smartphone, Tablet, RotateCcw, Play, RefreshCw, Trash2,
  ChevronDown, Sun, Moon, Wifi, Battery, Signal, Monitor,
  FolderPlus, FileCode, Layout, Box, Layers, Wrench,
  ZoomIn, ZoomOut, Maximize2, Check, AlertTriangle,
  CheckCircle, XCircle, HardDrive, Usb, Loader,
  Eye, Hammer, Rocket, FolderOpen, Cable, Cpu, Info,
  ArrowRight, Package, Code2, Settings2, Zap, Grid3X3, Ban, Copy,
  Download,
} from 'lucide-react';
import { useAndroidStore } from '../../stores/android-store';
import { filterImagesForProfile, sortSystemImages, type SystemImage } from '../../lib/android/emulator-images';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useRunnerStore } from '../../stores/runner-store';
import { useSettingsStore } from '../../stores/settings-store';
import { XmlLayoutRenderer } from './XmlLayoutRenderer';
import { BuildConfigModal } from './BuildConfigModal';
import { BuildProgressPanel } from './BuildProgressPanel';
import { DevicePickerModal } from './DevicePickerModal';
import { LiveDeviceMirror } from './LiveDeviceMirror';
import './emulator-boot.css';
import { AndroidFilesPanel } from './files/AndroidFilesPanel';
import { useT } from '../../lib/i18n';
import path from 'path';
import { pickFolder } from '../common/FolderPicker';


interface DevicePreset {
  name: string;
  width: number;
  height: number;
  category: 'phone' | 'tablet';
}

const DEVICE_PRESETS: DevicePreset[] = [
  { name: 'Pixel 8', width: 412, height: 915, category: 'phone' },
  { name: 'Pixel 8 Pro', width: 448, height: 998, category: 'phone' },
  { name: 'Samsung Galaxy S24', width: 360, height: 780, category: 'phone' },
  { name: 'Pixel Fold (Open)', width: 841, height: 701, category: 'tablet' },
  { name: 'Pixel Tablet', width: 1280, height: 800, category: 'tablet' },
  { name: 'Small Phone', width: 360, height: 640, category: 'phone' },
];


const PROJECT_TEMPLATES = [
  { id: 'empty-compose', name: 'Compose Activity', desc: 'Jetpack Compose + Material 3', lang: 'Kotlin', icon: <Layout size={20} />, color: 'var(--purple)' },
  { id: 'empty-views', name: 'Views Activity', desc: 'Kotlin + XML Layouts', lang: 'Kotlin', icon: <Layers size={20} />, color: 'var(--brand-android)' },
  { id: 'bottom-nav', name: 'Bottom Navigation', desc: 'Compose with navigation', lang: 'Kotlin', icon: <Box size={20} />, color: 'var(--info)' },
  { id: 'empty-java', name: 'Java Activity', desc: 'Java + XML Views', lang: 'Java', icon: <FileCode size={20} />, color: 'var(--warning)' },
];


type PanelTab = 'preview' | 'build' | 'devices' | 'toolchain' | 'create' | 'files';


const AndroidStatusBar: React.FC<{ dark: boolean }> = ({ dark }) => (
  <div className={`android-status-bar ${dark ? 'dark' : 'light'}`}>
    <span className="android-status-time">
      {new Date().getHours().toString().padStart(2, '0')}:{new Date().getMinutes().toString().padStart(2, '0')}
    </span>
    <div className="android-status-icons"><Signal size={10} /><Wifi size={10} /><Battery size={10} /></div>
  </div>
);

const AndroidNavBar: React.FC<{ dark: boolean }> = ({ dark }) => (
  <div className={`android-nav-bar ${dark ? 'dark' : 'light'}`}><div className="android-nav-pill" /></div>
);


const SectionCard: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className={`adp-card ${className || ''}`}>{children}</div>
);

const SectionTitle: React.FC<{ children: React.ReactNode; actions?: React.ReactNode }> = ({ children, actions }) => (
  <div className="adp-section-title">
    <span>{children}</span>
    {actions && <div className="adp-section-actions">{actions}</div>}
  </div>
);

const StatusChip: React.FC<{ status: string; label?: string }> = ({ status, label }) => (
  <span className={`adp-chip ${status}`}>{label || status}</span>
);

const EmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
  compact?: boolean;
}> = ({ icon, title, description, action, compact }) => (
  <div className={`adp-empty ${compact ? 'compact' : ''}`}>
    <div className="adp-empty-icon">{icon}</div>
    <div className="adp-empty-title">{title}</div>
    <div className="adp-empty-desc">{description}</div>
    {action && <div className="adp-empty-action">{action}</div>}
  </div>
);


export const AndroidPreviewPanel: React.FC<{ workspaceKey?: string; workspaceRootPath?: string | null }> = ({ workspaceKey, workspaceRootPath }) => {
  const storageKey = (key: string) => workspaceKey ? `${key}:${workspaceKey}` : key;
  const t = useT();
  const [activeTab, setActiveTab] = useState<PanelTab>(() => (localStorage.getItem(storageKey('adp_activeTab')) as PanelTab) || (workspaceKey ? 'devices' : 'preview'));
  const [selectedDevice, setSelectedDevice] = useState(() => parseInt(localStorage.getItem(storageKey('adp_selectedDevice')) || '0', 10));
  const [isLandscape, setIsLandscape] = useState(() => localStorage.getItem(storageKey('adp_isLandscape')) === 'true');
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem(storageKey('adp_darkMode')) !== 'false');
  const [zoom, setZoom] = useState(() => parseFloat(localStorage.getItem(storageKey('adp_zoom')) || '0.6'));
  const [showDeviceList, setShowDeviceList] = useState(false);
  const deviceListRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => { localStorage.setItem(storageKey('adp_activeTab'), activeTab); }, [activeTab]);
  useEffect(() => { localStorage.setItem(storageKey('adp_selectedDevice'), String(selectedDevice)); }, [selectedDevice]);
  useEffect(() => { localStorage.setItem(storageKey('adp_isLandscape'), String(isLandscape)); }, [isLandscape]);
  useEffect(() => { localStorage.setItem(storageKey('adp_darkMode'), String(darkMode)); }, [darkMode]);
  useEffect(() => { localStorage.setItem(storageKey('adp_zoom'), String(zoom)); }, [zoom]);

  const {
    toolchain, isDetectingToolchain, detectToolchain,
    projectInfo, detectProject,
    devices, avds, selectedDeviceId, isRefreshingDevices,
    emulatorStopError, stoppingEmulator, emulatorBoot, activeOwnerScope,
    refreshDevices, selectDevice, launchEmulator,
    isBuildRunning, lastBuildStatus,
    selectedLayoutFile, layoutXml, layoutFiles,
    selectLayoutFile, refreshLayoutFiles,
    isWatchingLayouts,
    getBuildCommand,
    createProject,
    setShowBuildModal, showBuildProgress, showDevicePicker,
  } = useAndroidStore();

  const stoppingPreviewEmulator = !!stoppingEmulator && (
    stoppingEmulator === selectedDeviceId || stoppingEmulator === emulatorBoot?.deviceId || activeOwnerScope === null
  );

  const { rootPath: explorerRootPath } = useFileExplorerStore();
  const rootPath = workspaceRootPath === undefined ? explorerRootPath : workspaceRootPath;

  useEffect(() => {
    const state = useAndroidStore.getState();
    if (!state.toolchain) detectToolchain();
    void refreshDevices();
  }, [detectToolchain, refreshDevices]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof IntersectionObserver === 'undefined') return;
    let wasVisible: boolean | undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const visible = entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0;
        if (visible && wasVisible === false) void refreshDevices();
        wasVisible = visible;
      }
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [refreshDevices]);
  useEffect(() => window.spalestudio?.onAndroidEmulatorCrash?.((name, error, launchId) => {
    const event = emulatorCrashEvent(name, error, launchId);
    if (!event) return;
    if (!useAndroidStore.getState().reportEmulatorCrash(event.avdName, event.error, event.launchId)) return;
    void useAndroidStore.getState().refreshDevices();
  }), []);
  const prevRootRef = useRef<string | null>(null);
  useEffect(() => {
    if (rootPath) {
      const state = useAndroidStore.getState();
      if (!state.projectInfo || prevRootRef.current !== rootPath) {
        detectProject(rootPath);
        state.updateBuildConfig({ projectRoot: rootPath });
      }
      prevRootRef.current = rootPath;
    }
  }, [rootPath]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (deviceListRef.current && !deviceListRef.current.contains(e.target as Node)) setShowDeviceList(false);
    };
    if (showDeviceList) document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showDeviceList]);

  const device = DEVICE_PRESETS[selectedDevice];
  const screenW = isLandscape ? device.height : device.width;
  const screenH = isLandscape ? device.width : device.height;
  const isAndroid = projectInfo?.isAndroidProject ?? false;

  const handleOpenBuildModal = useCallback(() => {
    if (!isAndroid) return;
    setShowBuildModal(true);
  }, [isAndroid]);

  const handleBuild = useCallback(async () => {
    handleOpenBuildModal();
  }, [handleOpenBuildModal]);

  const handleRun = useCallback(async () => {
    if (!isAndroid || !projectInfo?.packageName) return;
    const currentRoot = rootPath || useAndroidStore.getState().buildConfig.projectRoot;
    if (!currentRoot) {
      setShowBuildModal(true);
      return;
    }
    useAndroidStore.getState().startBuildAndRun(currentRoot, projectInfo.packageName);
  }, [isAndroid, projectInfo, rootPath]);

  const [isCleaning, setIsCleaning] = useState(false);
  const [cleanResult, setCleanResult] = useState<{ success: boolean; message: string } | null>(null);

  const handleClean = useCallback(async () => {
    const projectRoot = rootPath || useAndroidStore.getState().buildConfig.projectRoot;
    if (!projectRoot) return;
    setIsCleaning(true);
    setCleanResult(null);
    try {
      const result = await window.spalestudio.androidFixGradleCache(projectRoot);
      setCleanResult({
        success: result.success,
        message: result.success
          ? `Cleaned: ${result.cleaned.join(', ')}`
          : result.error || 'Clean failed',
      });
    } catch (e: any) {
      setCleanResult({ success: false, message: e.message || 'Clean failed' });
    }
    setIsCleaning(false);
    setTimeout(() => setCleanResult(null), 4000);
  }, [rootPath]);

  const handleLaunchEmulator=useCallback(async(name:string)=>{
    const result=await launchEmulator(name);if(result.success){localStorage.setItem(storageKey('adp_activeTab'),'preview');setActiveTab('preview');}return result;
  },[launchEmulator]);
  const tabs: { id: PanelTab; label: string; icon: React.ReactNode }[] = [
    { id: 'preview', label: 'Preview', icon: <Eye size={14} /> },
    { id: 'build', label: 'Build', icon: <Hammer size={14} /> },
    { id: 'devices', label: 'Devices', icon: <Smartphone size={14} /> },
    { id: 'files', label: t('android.files'), icon: <HardDrive size={14} /> },
    { id: 'toolchain', label: 'Toolchain', icon: <Wrench size={14} /> },
    { id: 'create', label: 'New Project', icon: <FolderPlus size={14} /> },
  ];

  return (
    <div className="android-preview-panel" data-owner={workspaceKey} ref={panelRef}>
      <div className="adp-nav">
        <div className="adp-nav-tabs">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              className={`adp-nav-tab ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        {isAndroid && (
          <div className="adp-nav-badge">
            <div className="adp-nav-badge-dot" />
            <span>{projectInfo?.packageName || 'Android Project'}</span>
          </div>
        )}
      </div>

      <div className="adp-content">
        {activeTab === 'preview' && (stoppingPreviewEmulator || emulatorStopError) && (
          <div
            className={`adp-result-banner adp-preview-stop-status${stoppingPreviewEmulator ? '' : ' error'}`}
            role={stoppingPreviewEmulator ? 'status' : 'alert'}
            style={{ margin: '8px 12px', flexShrink: 0, maxHeight: 160, overflow: 'auto' }}
          >
            {stoppingPreviewEmulator ? <Loader size={14} className="android-spin" /> : <AlertTriangle size={14} />}
            <span style={{ flex: 1, minWidth: 0 }}>
              {stoppingPreviewEmulator ? 'Stopping emulator. Waiting for Android to close and save its state.' : emulatorStopError}
            </span>
            {!stoppingPreviewEmulator && <button className="adp-text-btn" onClick={() => setActiveTab('devices')}>Devices</button>}
          </div>
        )}
        {activeTab === 'preview' && (
          <PreviewTab
            device={device} selectedDevice={selectedDevice} setSelectedDevice={setSelectedDevice}
            isLandscape={isLandscape} setIsLandscape={setIsLandscape}
            darkMode={darkMode} setDarkMode={setDarkMode}
            zoom={zoom} setZoom={setZoom} screenW={screenW} screenH={screenH}
            showDeviceList={showDeviceList} setShowDeviceList={setShowDeviceList}
            deviceListRef={deviceListRef} isAndroid={isAndroid}
            layoutXml={layoutXml} layoutFiles={layoutFiles}
            selectedLayoutFile={selectedLayoutFile} selectLayoutFile={selectLayoutFile}
            isWatchingLayouts={isWatchingLayouts}
            onGoToDevices={() => setActiveTab('devices')}
          />
        )}
        {activeTab === 'build' && (
          <BuildTab isAndroid={isAndroid} projectInfo={projectInfo}
            isBuildRunning={isBuildRunning} lastBuildStatus={lastBuildStatus}
            selectedDeviceId={selectedDeviceId} devices={devices} avds={avds}
            onBuild={handleBuild} onRun={handleRun} onClean={handleClean}
            isCleaning={isCleaning} cleanResult={cleanResult}
            onLaunchEmulator={handleLaunchEmulator}
            onGoToDevices={() => setActiveTab('devices')}
            onOpenBuildModal={handleOpenBuildModal}
            onCloseProject={() => {
              useFileExplorerStore.setState({ rootPath: null, tree: [], expandedPaths: new Set(), selectedPath: null });
              useAndroidStore.getState().clearProject();
              useAndroidStore.getState().updateBuildConfig({ projectRoot: '' });
              localStorage.removeItem('adp_lastBuildConfig');
            }}
          />
        )}
        {activeTab === 'devices' && (
          <DevicesTab devices={devices} avds={avds} selectedDeviceId={selectedDeviceId}
            isRefreshing={isRefreshingDevices} onRefresh={refreshDevices}
            onSelect={selectDevice} onLaunchEmulator={handleLaunchEmulator}
          />
        )}
        {activeTab === 'toolchain' && (
          <ToolchainTab toolchain={toolchain} isDetecting={isDetectingToolchain} onRefresh={detectToolchain} />
        )}
        {activeTab === 'create' && (
          <CreateProjectTab onCreateProject={createProject} />
        )}
        {activeTab === 'files' && <AndroidFilesPanel />}
      </div>

      <BuildConfigModal />
      <BuildProgressPanel />
      <DevicePickerModal />
    </div>
  );
};


type PreviewMode = 'layout' | 'mirror';

const DEVICE_SKIN = {
  dark: {
    screen: '#0c0f14',
    plate: 'rgba(255,255,255,0.03)',
    plateEdge: 'rgba(255,255,255,0.05)',
    glyph: 'rgba(255,255,255,0.1)',
    title: '#7c838d',
    desc: '#4b5260',
  },
  light: {
    screen: '#f5f6f8',
    plate: 'rgba(0,0,0,0.03)',
    plateEdge: 'rgba(0,0,0,0.06)',
    glyph: 'rgba(0,0,0,0.12)',
    title: '#9ca3af',
    desc: '#b0b8c4',
  },
} as const;

const PreviewTab: React.FC<{
  device: DevicePreset; selectedDevice: number; setSelectedDevice: (i: number) => void;
  isLandscape: boolean; setIsLandscape: (v: boolean) => void;
  darkMode: boolean; setDarkMode: (v: boolean) => void;
  zoom: number; setZoom: (fn: (z: number) => number) => void;
  screenW: number; screenH: number;
  showDeviceList: boolean; setShowDeviceList: (v: boolean) => void;
  deviceListRef: React.RefObject<HTMLDivElement>;
  isAndroid: boolean; layoutXml: string | null; layoutFiles: string[];
  selectedLayoutFile: string | null; selectLayoutFile: (f: string | null) => void;
  isWatchingLayouts: boolean;
  onGoToDevices: () => void;
}> = (props) => {
  const {
    device, selectedDevice, setSelectedDevice,
    isLandscape, setIsLandscape, darkMode, setDarkMode,
    zoom, setZoom, screenW, screenH,
    showDeviceList, setShowDeviceList, deviceListRef,
    isAndroid, layoutXml, layoutFiles, selectedLayoutFile, selectLayoutFile,
    isWatchingLayouts,
  } = props;

  const skin = darkMode ? DEVICE_SKIN.dark : DEVICE_SKIN.light;

  const [previewMode, setPreviewMode] = useState<PreviewMode>('mirror');

  const { selectedDeviceId, emulatorBoot, checkEmulatorBoot } = useAndroidStore();

  useEffect(() => {
    localStorage.setItem('adp_previewMode', previewMode);
  }, [previewMode]);

  if (previewMode === 'mirror') {
    return (
      <>
        <div className="adp-toolbar">
          <div className="adp-toolbar-group">
            <div className="adp-preview-mode-toggle">
              <button
                className={`adp-preview-mode-btn ${(previewMode as string) === 'layout' ? 'active' : ''}`}
                onClick={() => setPreviewMode('layout')}
              >
                <Layout size={12} /> Layout
              </button>
              <button
                className={`adp-preview-mode-btn ${(previewMode as string) === 'mirror' ? 'active' : ''}`}
                onClick={() => setPreviewMode('mirror')}
              >
                <Monitor size={12} /> Live Device
              </button>
            </div>
          </div>
        </div>
        {emulatorBoot && emulatorBoot.status !== 'ready' ? (
          <div className="adp-emulator-boot" role={emulatorBoot.status === 'failed' ? 'alert' : 'status'}>
            {emulatorBoot.status === 'failed' ? <AlertTriangle size={28} /> : <Loader size={28} className="android-spin" />}
            <h3>{emulatorBoot.status === 'failed' ? 'Emulator is not ready' : `Starting ${emulatorBoot.avdName}`}</h3>
            <p>{emulatorBoot.status === 'failed' ? emulatorBoot.error : 'Waiting for Android to finish booting. Preview opens automatically when this emulator is ready.'}</p>
            <div>
              {emulatorBoot.status === 'failed' && <button className="adp-text-btn" onClick={() => void checkEmulatorBoot()}>Check again</button>}
              <button className="adp-text-btn" onClick={props.onGoToDevices}>Devices</button>
            </div>
          </div>
        ) : <LiveDeviceMirror
          deviceId={selectedDeviceId}
          zoom={zoom}
          setZoom={setZoom}
          darkMode={darkMode}
        />}
      </>
    );
  }

  return (
    <>
      <div className="adp-toolbar">
        <div className="adp-toolbar-group">
          <div className="adp-preview-mode-toggle">
            <button
              className={`adp-preview-mode-btn ${(previewMode as string) === 'layout' ? 'active' : ''}`}
              onClick={() => setPreviewMode('layout')}
            >
              <Layout size={12} /> Layout
            </button>
            <button
              className={`adp-preview-mode-btn ${(previewMode as string) === 'mirror' ? 'active' : ''}`}
              onClick={() => setPreviewMode('mirror')}
            >
              <Monitor size={12} /> Live Device
            </button>
          </div>
          <div className="adp-toolbar-divider" />
          {layoutFiles.length > 0 && (
            <select className="adp-select" value={selectedLayoutFile || ''} onChange={e => selectLayoutFile(e.target.value || null)}>
              {layoutFiles.map(f => (<option key={f} value={f}>{f.split(/[/\\]/).pop()}</option>))}
            </select>
          )}
          {isWatchingLayouts && (
            <span className="adp-live-badge" title="Live reload — preview updates on file save">
              <span className="adp-live-dot" />
              LIVE
            </span>
          )}
          <div className="adp-toolbar-divider" />
          <div className="adp-device-picker" ref={deviceListRef as any}>
            <button className="adp-device-trigger" onClick={() => setShowDeviceList(!showDeviceList)}>
              {device.category === 'phone' ? <Smartphone size={13} /> : <Tablet size={13} />}
              <span>{device.name}</span>
              <ChevronDown size={10} style={{ opacity: 0.5 }} />
            </button>
            {showDeviceList && (
              <div className="adp-device-dropdown">
                <div className="adp-dropdown-label">Device Presets</div>
                {DEVICE_PRESETS.map((d, i) => (
                  <button key={d.name} className={`adp-dropdown-item ${i === selectedDevice ? 'active' : ''}`}
                    onClick={() => { setSelectedDevice(i); setShowDeviceList(false); }}>
                    {d.category === 'phone' ? <Smartphone size={13} /> : <Tablet size={13} />}
                    <span className="adp-dropdown-item-name">{d.name}</span>
                    <span className="adp-dropdown-item-meta">{d.width} x {d.height}</span>
                    {i === selectedDevice && <Check size={12} className="adp-dropdown-check" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="adp-toolbar-group">
          <button className="adp-toolbar-btn" onClick={() => setIsLandscape(!isLandscape)} title="Rotate"><RotateCcw size={14} /></button>
          <button className="adp-toolbar-btn" onClick={() => setDarkMode(!darkMode)} title="Toggle theme">{darkMode ? <Sun size={14} /> : <Moon size={14} />}</button>
          <div className="adp-toolbar-divider" />
          <button className="adp-toolbar-btn" onClick={() => setZoom((z: number) => Math.max(0.25, z - 0.1))} title="Zoom out"><ZoomOut size={14} /></button>
          <span className="adp-zoom-value">{Math.round(zoom * 100)}%</span>
          <button className="adp-toolbar-btn" onClick={() => setZoom((z: number) => Math.min(1.5, z + 0.1))} title="Zoom in"><ZoomIn size={14} /></button>
          <button className="adp-toolbar-btn" onClick={() => setZoom(() => 0.6)} title="Reset zoom"><Maximize2 size={14} /></button>
        </div>
      </div>

      <div className="adp-canvas">
        <div className="adp-canvas-grid" />
        <div className={`android-device-frame ${darkMode ? 'dark' : 'light'}`}
          style={{ width: screenW * zoom + 16, height: screenH * zoom + 16 }}>
          <div className="android-device-bezel">
            <div className="android-device-camera" />
            <div className="android-device-screen">
              <AndroidStatusBar dark={darkMode} />
              <div className="android-screen-content" style={{ width: screenW * zoom, height: (screenH - 48) * zoom, overflow: 'hidden' }}>
                <div style={{ width: screenW, height: screenH - 48, transform: `scale(${zoom})`, transformOrigin: 'top left' }}>
                  {layoutXml ? (
                    <XmlLayoutRenderer xml={layoutXml} darkMode={darkMode} width={screenW} height={screenH - 48} />
                  ) : (
                    <div className="adp-preview-empty" style={{ background: skin.screen }}>
                      <div className="adp-preview-empty-icon" style={{ background: skin.plate, borderColor: skin.plateEdge }}>
                        {isAndroid ? <Layout size={24} strokeWidth={1.5} style={{ color: skin.glyph }} /> : <FolderOpen size={24} strokeWidth={1.5} style={{ color: skin.glyph }} />}
                      </div>
                      {isAndroid ? (
                        <>
                          <span className="adp-preview-empty-title" style={{ color: skin.title }}>Pick a layout to preview</span>
                          <span className="adp-preview-empty-desc" style={{ color: skin.desc }}>
                            Choose a layout XML file from the dropdown above and it renders here, live, as you edit
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="adp-preview-empty-title" style={{ color: skin.title }}>Open an Android project</span>
                          <span className="adp-preview-empty-desc" style={{ color: skin.desc }}>
                            Open a folder containing an Android project with layout XML files to use the layout preview
                          </span>
                          <button className="adp-preview-empty-cta" onClick={async () => {
                            const dir = await pickFolder({ title: 'Open an Android project', confirmLabel: 'Open', key: 'openFolder' });
                            if (dir) {
                              const { setRootPath } = useFileExplorerStore.getState();
                              if (setRootPath) setRootPath(dir);
                            }
                          }}>
                            <FolderOpen size={13} />
                            <span>Open Project</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <AndroidNavBar dark={darkMode} />
            </div>
          </div>
        </div>
        <div className="adp-canvas-label">
          <span>{device.name}</span>
          <span className="adp-canvas-label-dim">{screenW} x {screenH} &middot; {isLandscape ? 'Landscape' : 'Portrait'}</span>
        </div>
      </div>
    </>
  );
};


const formatTimeAgo = (timestamp: number | null): string => {
  if (!timestamp) return '';
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

const BuildTab: React.FC<{
  isAndroid: boolean; projectInfo: any; isBuildRunning: boolean; lastBuildStatus: string;
  selectedDeviceId: string | null; devices: any[]; avds: any[];
  onBuild: () => void; onRun: () => void; onClean: () => void;
  isCleaning?: boolean; cleanResult?: { success: boolean; message: string } | null;
  onLaunchEmulator: (name: string) => Promise<any>;
  onGoToDevices: () => void;
  onOpenBuildModal?: () => void;
  onCloseProject?: () => void;
}> = ({ isAndroid, projectInfo, isBuildRunning, lastBuildStatus, selectedDeviceId, devices, avds, onBuild, onRun, onClean, isCleaning, cleanResult, onLaunchEmulator, onGoToDevices, onOpenBuildModal, onCloseProject }) => {
  const { buildVariant, setBuildVariant, lastBuildTimestamp } = useAndroidStore();
  const [launchingAvd, setLaunchingAvd] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  if (!isAndroid) {
    const handleOpenFolder = async () => {
      const folder = await pickFolder({ title: 'Open an Android project', confirmLabel: 'Open', key: 'openFolder' });
      if (folder) {
        const { useFileExplorerStore } = await import('../../stores/file-explorer-store');
        await useFileExplorerStore.getState().setRootPath(folder);
      }
    };

    return (
      <div className="adp-scroll-area">
        <EmptyState
          icon={<Package size={28} />}
          title="No Android Project"
          description="Open a folder containing build.gradle and AndroidManifest.xml to access build tools."
          action={
            <button className="adp-browse-btn" onClick={handleOpenFolder}>
              <FolderOpen size={13} /> Open Folder
            </button>
          }
        />
      </div>
    );
  }

  const selectedDev = devices.find((d: any) => d.id === selectedDeviceId);
  const hasTarget = !!selectedDev && selectedDev.status === 'online';
  const variantLabel = buildVariant === 'debug' ? 'Debug' : 'Release';

  return (
    <div className="adp-scroll-area">
      {lastBuildStatus !== 'idle' && (
        <div className={`adp-status-banner ${lastBuildStatus}`}>
          {lastBuildStatus === 'building' && <><Loader size={14} className="android-spin" /> Building {variantLabel.toLowerCase()}...</>}
          {lastBuildStatus === 'success' && <><CheckCircle size={14} /> Build succeeded {lastBuildTimestamp ? `— ${formatTimeAgo(lastBuildTimestamp)}` : ''}</>}
          {lastBuildStatus === 'failed' && <><XCircle size={14} /> Build failed — check terminal output</>}
        </div>
      )}

      <div className="adp-section">
        <SectionTitle>Project</SectionTitle>
        <SectionCard>
          <div className="adp-project-header">
            <div className="adp-project-icon"><Package size={18} /></div>
            <div className="adp-project-meta">
              <div className="adp-project-name">{projectInfo.packageName || 'Unknown Package'}</div>
              <div className="adp-project-lang">
                <StatusChip status={projectInfo.language} label={projectInfo.language} />
                {projectInfo.useGradleWrapper && <StatusChip status="info" label="Gradle Wrapper" />}
              </div>
            </div>
          </div>
          <div className="adp-kv-grid">
            <div className="adp-kv"><span className="adp-kv-key">Min SDK</span><span className="adp-kv-val">API {projectInfo.minSdk || '—'}</span></div>
            <div className="adp-kv"><span className="adp-kv-key">Target SDK</span><span className="adp-kv-val">API {projectInfo.targetSdk || '—'}</span></div>
            <div className="adp-kv"><span className="adp-kv-key">Kotlin</span><span className="adp-kv-val">{projectInfo.kotlinFiles?.length || 0} files</span></div>
            <div className="adp-kv"><span className="adp-kv-key">Java</span><span className="adp-kv-val">{projectInfo.javaFiles?.length || 0} files</span></div>
          </div>
        </SectionCard>
      </div>

      <div className="adp-section">
        <SectionTitle>Build Variant</SectionTitle>
        <div className="adp-variant-toggle">
          <button
            className={`adp-variant-btn ${buildVariant === 'debug' ? 'active' : ''}`}
            onClick={() => setBuildVariant('debug')}>
            <Code2 size={13} /> Debug
          </button>
          <button
            className={`adp-variant-btn ${buildVariant === 'release' ? 'active' : ''}`}
            onClick={() => setBuildVariant('release')}>
            <Package size={13} /> Release
          </button>
        </div>
      </div>

      <div className="adp-section">
        <SectionTitle>Deploy Target</SectionTitle>
        {hasTarget ? (
          <SectionCard className="success-border">
            <div className="adp-target-row">
              <div className="adp-target-icon">
                {selectedDev.type === 'emulator' ? <Monitor size={16} /> : <Usb size={16} />}
              </div>
              <div className="adp-target-info">
                <span className="adp-target-name">{selectedDev.name}</span>
                <span className="adp-target-hint">{selectedDev.id}</span>
              </div>
              <StatusChip status="online" label="Online" />
            </div>
          </SectionCard>
        ) : (
          <SectionCard className="warn-border">
            <div className="adp-target-row">
              <div className="adp-target-icon"><AlertTriangle size={16} /></div>
              <div className="adp-target-info">
                <span className="adp-target-name">No device connected</span>
                <span className="adp-target-hint">Launch an emulator or connect a physical device</span>
              </div>
            </div>
            {avds.length > 0 && (
              <div className="adp-quick-launch">
                <span className="adp-quick-launch-label">Quick Launch</span>
                <div className="adp-quick-launch-list">
                  {avds.slice(0, 3).map((avd: any) => (
                    <button
                      key={avd.name}
                      className="adp-quick-launch-btn"
                      onClick={async () => {
                        setLaunchingAvd(avd.name);
                        setLaunchError(null);
                        try {
                          const res = await onLaunchEmulator(avd.name);
                          if (!res.success) {
                            setLaunchError(res.error || 'Failed to launch');
                            setLaunchingAvd(null);
                          } else {
                            setTimeout(() => setLaunchingAvd(null), 3000);
                          }
                        } catch (e: any) {
                          setLaunchError(e.message || 'Launch failed');
                          setLaunchingAvd(null);
                        }
                      }}
                      disabled={launchingAvd === avd.name}
                    >
                      {launchingAvd === avd.name ? <Loader size={12} className="android-spin" /> : <Play size={12} />}
                      <span>{avd.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {launchError && (
              <div className="adp-inline-error" style={{ marginTop: 8 }}>
                <XCircle size={13} /> {launchError}
              </div>
            )}
            <div className="adp-target-actions">
              <button className="adp-tool-fix-btn primary" onClick={onGoToDevices}>
                <FolderPlus size={11} /> {avds.length === 0 ? 'Create Emulator' : 'Manage Devices'}
              </button>
            </div>
          </SectionCard>
        )}
      </div>

      <div className="adp-section">
        <SectionTitle>Actions</SectionTitle>
        <div className="adp-action-stack">
          <button className="adp-action primary" onClick={onOpenBuildModal || onBuild} disabled={isBuildRunning}>
            <div className="adp-action-icon">{isBuildRunning ? <Loader size={18} className="android-spin" /> : <Settings2 size={18} />}</div>
            <div className="adp-action-text">
              <span className="adp-action-label">Build APK</span>
              <span className="adp-action-hint">Configure output, signing, variant, and build</span>
            </div>
            <ArrowRight size={14} className="adp-action-arrow" />
          </button>
          <div className="adp-action-row">
            <button className="adp-action secondary" onClick={onRun} disabled={isBuildRunning || !hasTarget}>
              <div className="adp-action-icon">{isBuildRunning ? <Loader size={16} className="android-spin" /> : <Rocket size={16} />}</div>
              <div className="adp-action-text">
                <span className="adp-action-label">Build & Run</span>
                <span className="adp-action-hint">{hasTarget ? 'Quick deploy to device' : 'No device connected'}</span>
              </div>
            </button>
            <button className="adp-action secondary" onClick={onClean} disabled={isBuildRunning || isCleaning}>
              <div className="adp-action-icon">
                {isCleaning ? <Loader size={16} className="android-spin" /> : cleanResult?.success ? <CheckCircle size={16} /> : <Trash2 size={16} />}
              </div>
              <div className="adp-action-text">
                <span className="adp-action-label">{isCleaning ? 'Cleaning...' : cleanResult?.success ? 'Cleaned!' : 'Clean'}</span>
                <span className="adp-action-hint">{isCleaning ? 'Removing build files...' : cleanResult ? cleanResult.message : 'Delete build cache & outputs'}</span>
              </div>
            </button>
          </div>
          {onCloseProject && (
            <button className="adp-action secondary" onClick={onCloseProject} style={{ marginTop: 4 }}>
              <div className="adp-action-icon"><FolderOpen size={16} /></div>
              <div className="adp-action-text">
                <span className="adp-action-label">Close Project</span>
                <span className="adp-action-hint">Close current folder and return to empty state</span>
              </div>
            </button>
          )}
        </div>
      </div>

      <BuildOutputsSection projectRoot={projectInfo?.projectRoot} />
    </div>
  );
};


const CopyableText: React.FC<{ text: string; children: React.ReactNode; style?: React.CSSProperties }> = ({ text, children, style }) => {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.spalestudio.clipboardWriteText(text);
    setCopied(true);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => setCopied(false), 1500);
  };

  useEffect(() => () => { if (timeoutRef.current) clearTimeout(timeoutRef.current); }, []);

  return (
    <div className="copyable-text-container" style={style} onClick={handleClick}>
      <div className="copyable-text" title="Click to copy path">
        {children}
      </div>
      {copied && (
        <div className="copyable-tooltip copied">
          <CheckCircle size={11} /> Copied!
        </div>
      )}
    </div>
  );
};


const BuildOutputsSection: React.FC<{ projectRoot?: string }> = ({ projectRoot }) => {
  const [outputs, setOutputs] = useState<{ path: string; name: string; variant: string; type: string; size: number; modified: number }[]>([]);
  const [loading, setLoading] = useState(false);
  const [installingPath, setInstallingPath] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const copiedTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { devices, selectedDeviceId, refreshDevices, setShowDevicePicker, projectInfo } = useAndroidStore();
  const { rootPath } = useFileExplorerStore();

  const effectiveRoot = projectRoot || rootPath;

  const loadOutputs = useCallback(async () => {
    if (!effectiveRoot) return;
    setLoading(true);
    try {
      const result = await window.spalestudio.androidListBuildOutputs(effectiveRoot);
      setOutputs(result);
    } catch { }
    setLoading(false);
  }, [effectiveRoot]);

  useEffect(() => { loadOutputs(); }, [loadOutputs]);

  const [installError, setInstallError] = useState<string | null>(null);

  const handleInstall = useCallback(async (apkPath: string) => {
    setInstallingPath(apkPath);
    setInstallError(null);
    await refreshDevices();
    const onlineDevices = useAndroidStore.getState().devices.filter(d => d.status === 'online');

    if (onlineDevices.length === 0) {
      setInstallError('No device connected — connect a device or start an emulator first');
      setInstallingPath(null);
      return;
    }

    const doInstall = async (deviceId: string) => {
      try {
        const result = await window.spalestudio.androidInstallApk(apkPath, deviceId);
        if (result.success) {
          const pkgName = useAndroidStore.getState().projectInfo?.packageName;
          if (pkgName) {
            const launchResult = await window.spalestudio.androidLaunchApp(deviceId, pkgName);
            if (!launchResult.success) {
              setInstallError(`Installed but launch failed: ${launchResult.error}`);
            }
          } else {
            setInstallError('APK installed but could not launch — package name unknown');
          }
        } else {
          setInstallError(result.error || 'Install failed');
        }
      } catch (e: any) {
        setInstallError(e.message || 'Install failed');
      }
      setInstallingPath(null);
    };

    if (onlineDevices.length === 1) {
      await doInstall(onlineDevices[0].id);
    } else {
      setInstallingPath(null);
      setShowDevicePicker(true, (deviceId: string) => {
        setInstallingPath(apkPath);
        doInstall(deviceId);
      });
    }
  }, [refreshDevices, setShowDevicePicker]);

  const handleDelete = useCallback(async (filePath: string) => {
    await window.spalestudio.androidDeleteBuildOutput(filePath);
    setConfirmDelete(null);
    loadOutputs();
  }, [loadOutputs]);

  const handleCopy = useCallback((filePath: string) => {
    window.spalestudio.clipboardWriteText(filePath);
    setCopiedPath(filePath);
    if (copiedTimeout.current) clearTimeout(copiedTimeout.current);
    copiedTimeout.current = setTimeout(() => setCopiedPath(null), 1500);
  }, []);

  const handleReveal = useCallback(async (filePath: string) => {
    const dir = filePath.replace(/[/\\][^/\\]+$/, '');
    await window.spalestudio.androidRevealInExplorer(dir);
  }, []);

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const formatDate = (ms: number) => {
    const d = new Date(ms);
    const now = new Date();
    const diff = now.getTime() - ms;
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
    return d.toLocaleDateString();
  };

  if (outputs.length === 0 && !loading) return null;

  return (
    <div className="adp-section">
      <SectionTitle>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          Build Outputs
          <button
            className="adp-tool-fix-btn"
            style={{ padding: '2px 6px', fontSize: 10 }}
            onClick={loadOutputs}
            disabled={loading}
          >
            <RefreshCw size={10} className={loading ? 'android-spin' : ''} />
          </button>
        </span>
      </SectionTitle>
      {installError && (
        <div className="adp-inline-error" style={{ marginBottom: 6 }}>
          <XCircle size={13} /> {installError}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {outputs.map((o) => (
          <SectionCard key={o.path}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Package size={14} style={{ opacity: 0.5, flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={() => handleCopy(o.path)} title="Click to copy path">
                <div style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.name}</div>
                <div style={{ fontSize: 10, opacity: 0.5, display: 'flex', gap: 8 }}>
                  <span>{o.variant}</span>
                  <span>{formatSize(o.size)}</span>
                  <span>{formatDate(o.modified)}</span>
                </div>
                {copiedPath === o.path && (
                  <div className="copyable-tooltip copied">
                    <CheckCircle size={11} /> Copied!
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                <button
                  className={`adp-tool-fix-btn ${copiedPath === o.path ? 'primary' : ''}`}
                  style={{ padding: '3px 8px', fontSize: 10 }}
                  onClick={(e) => { e.stopPropagation(); handleCopy(o.path); }}
                  title="Copy path"
                >
                  {copiedPath === o.path ? <CheckCircle size={10} /> : <Copy size={10} />}
                </button>
                {o.type === 'apk' && (
                  <button
                    className="adp-tool-fix-btn primary"
                    style={{ padding: '3px 8px', fontSize: 10 }}
                    onClick={() => handleInstall(o.path)}
                    disabled={installingPath === o.path}
                    title="Install & Run"
                  >
                    {installingPath === o.path ? <Loader size={10} className="android-spin" /> : <Play size={10} />}
                  </button>
                )}
                <button
                  className="adp-tool-fix-btn"
                  style={{ padding: '3px 8px', fontSize: 10 }}
                  onClick={() => handleReveal(o.path)}
                  title="Show in Explorer"
                >
                  <FolderOpen size={10} />
                </button>
                {confirmDelete === o.path ? (
                  <button
                    className="adp-tool-fix-btn"
                    style={{ padding: '3px 8px', fontSize: 10, color: 'var(--danger)' }}
                    onClick={() => handleDelete(o.path)}
                    title="Confirm delete"
                  >
                    <Check size={10} /> Delete?
                  </button>
                ) : (
                  <button
                    className="adp-tool-fix-btn"
                    style={{ padding: '3px 8px', fontSize: 10 }}
                    onClick={() => setConfirmDelete(o.path)}
                    title="Delete"
                  >
                    <Trash2 size={10} />
                  </button>
                )}
              </div>
            </div>
          </SectionCard>
        ))}
      </div>
    </div>
  );
};


const DEVICE_STATUS_LABELS: Record<string, string> = {
  online: 'Online',
  offline: 'Offline',
  unauthorized: 'Unauthorized — check device screen',
  no_permissions: 'No permissions — run adb as root',
  authorizing: 'Authorizing...',
  booting: 'Booting...',
};

const DevicesTab: React.FC<{
  devices: any[]; avds: any[]; selectedDeviceId: string | null;
  isRefreshing: boolean; onRefresh: () => void; onSelect: (id: string | null) => void;
  onLaunchEmulator: (name: string) => Promise<any>;
}> = ({ devices, avds, selectedDeviceId, isRefreshing, onRefresh, onSelect, onLaunchEmulator }) => {
  const [launching, setLaunching] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [showWizard, setShowWizard] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [knownRunningAvds, setKnownRunningAvds] = useState<Set<string>>(new Set());
  const { restartAdb, deleteAvd, avdsError, emulatorBoot, stoppingEmulator: stopping, emulatorStopError, stopEmulator, avdLaunchIds, avdOwners, activeOwnerScope } = useAndroidStore();

  const handleStopEmulator = async (deviceId: string, avdName?: string) => {
    const result = await stopEmulator({ deviceId, expectedAvdName: avdName || '' });
    if (result.success) {
      setKnownRunningAvds(prev => { const next = new Set(prev); if (avdName) next.delete(avdName); next.delete(deviceId); return next; });
    }
  };

  useEffect(() => {
    onRefresh();
    const interval = setInterval(() => onRefresh(), 10000);
    return () => clearInterval(interval);
  }, [onRefresh]);

  const handleLaunch = async (avdName: string) => {
    setLaunching(avdName);
    setLaunchError(null);
    try {
      const result = await onLaunchEmulator(avdName);
      if (!result.success) {
        const err = result.error || 'Failed to launch emulator';
        setLaunchError(err);
        setLaunching(null);
        if (err.includes('already running')) {
          setKnownRunningAvds(prev => new Set(prev).add(avdName));
        }
        onRefresh();
      } else {
        setLaunchError(null);
        setTimeout(() => setLaunching(null), 5000);
        onRefresh();
      }
    } catch (e: any) {
      setLaunchError(e.message || 'Launch failed');
      setLaunching(null);
    }
  };

  const physicalDevices = devices.filter((d: any) => d.type === 'physical');
  const runningEmulators = devices.filter((d: any) => d.type === 'emulator');

  const renderDeviceIcon = (d: any) => {
    if (d.type === 'emulator') return <Monitor size={16} />;
    if (d.connectionType === 'wifi') return <Wifi size={16} />;
    return <Usb size={16} />;
  };

  const isOffline = (d: any) => d.status === 'offline' || d.status === 'no_permissions';

  const renderDeviceCard = (d: any) => {
    const offline = isOffline(d);
    return (
      <div key={d.id}
        className={`adp-device-item ${selectedDeviceId === d.id ? 'selected' : ''} ${d.type} ${offline ? 'adp-device-offline' : ''} ${isRefreshing ? 'adp-device-refreshing' : ''}`}
        onClick={() => !offline && onSelect(d.id)}
        role="button"
        tabIndex={0}
      >
        <div className="adp-device-item-icon">{renderDeviceIcon(d)}</div>
        <div className="adp-device-item-info">
          <span className="adp-device-item-name">{d.name}</span>
          <span className="adp-device-item-id">
            {d.id}
          </span>
          <div className="adp-device-conn-line">
            {d.connectionType === 'wifi' && (
              <>
                <Wifi size={10} />
                <span className="adp-conn-type">WiFi</span>
                <span className={`adp-conn-dot ${d.status === 'online' ? 'online' : 'offline'}`} />
                <span className="adp-conn-status">{d.status === 'online' ? 'Connected' : 'Disconnected'}</span>
              </>
            )}
            {d.connectionType === 'usb' && (
              <>
                <Cable size={10} />
                <span className="adp-conn-type">USB</span>
                <span className={`adp-conn-dot ${d.status === 'online' ? 'online' : 'offline'}`} />
                <span className="adp-conn-status">{d.status === 'online' ? 'Connected' : 'Disconnected'}</span>
              </>
            )}
            {d.connectionType === 'emulator' && (
              <>
                <Monitor size={10} />
                <span className="adp-conn-type">Virtual</span>
                <span className={`adp-conn-dot ${d.status === 'online' ? 'online' : d.status === 'booting' ? 'booting' : 'offline'}`} />
                <span className="adp-conn-status">
                  {d.status === 'online' ? 'Running' : d.status === 'booting' ? 'Booting...' : 'Stopped'}
                </span>
              </>
            )}
          </div>
        </div>
        <StatusChip status={d.status} label={DEVICE_STATUS_LABELS[d.status] || d.status} />
        {d.type === 'emulator' && (
          <button
            className="adp-stop-btn"
            onClick={(e) => { e.stopPropagation(); handleStopEmulator(d.id, d.avdName); }}
            disabled={!!stopping}
            title="Stop emulator"
          >
            {stopping === d.id ? <Loader size={11} className="android-spin" /> : <XCircle size={11} />}
            <span>{stopping === d.id ? 'Stopping' : 'Stop'}</span>
          </button>
        )}
        {selectedDeviceId === d.id && <div className="adp-device-item-check"><Check size={12} /></div>}
      </div>
    );
  };

  const emulatorList = avds.map((avd: any) => {
    const matchingEmulator = runningEmulators.find((d: any) => d.avdName === avd.name);
    const booting = !!emulatorBoot && emulatorBoot.avdName === avd.name && (emulatorBoot.status === 'starting' || emulatorBoot.status === 'booting');
    const ownedLaunch = !!avdLaunchIds[avd.name] && (!avdOwners[avd.name] || avdOwners[avd.name] === activeOwnerScope);
    const isRunning = !!matchingEmulator || ownedLaunch || knownRunningAvds.has(avd.name);
    const isReady = matchingEmulator?.status === 'online' && matchingEmulator.bootCompleted !== false;
    return { avd, matchingEmulator, isRunning, isReady, booting, runningDeviceId: matchingEmulator?.id || '' };
  });

  const matchedEmulatorIds = new Set(emulatorList.filter(e => e.matchingEmulator).map(e => e.matchingEmulator!.id));
  const unmatchedRunning = runningEmulators.filter((d: any) => !matchedEmulatorIds.has(d.id));

  return (
    <div className="adp-scroll-area">
      <div className="adp-section" style={{ paddingBottom: 4 }}>
        <SectionTitle actions={
          <div style={{ display: 'flex', gap: 4 }}>
            <button className="adp-icon-btn" onClick={() => useSettingsStore.getState().openSettings('emulator')} title="Emulator settings" aria-label="Emulator settings"><Settings2 size={13} /></button>
            <button className="adp-icon-btn" onClick={() => restartAdb()} disabled={isRefreshing} title="Restart ADB server">
              <Zap size={13} />
            </button>
            <button className="adp-icon-btn" onClick={onRefresh} disabled={isRefreshing} title="Refresh devices">
              <RefreshCw size={13} className={isRefreshing ? 'android-spin' : ''} />
            </button>
          </div>
        }>Devices & Emulators</SectionTitle>
      </div>

      <div className="adp-section">
        <SectionTitle>
          <Cable size={13} style={{ marginRight: 4, opacity: 0.6 }} /> Connected Devices
          {physicalDevices.length > 0 && <span className="adp-section-count">{physicalDevices.length}</span>}
        </SectionTitle>
        {physicalDevices.length === 0 ? (
          <SectionCard>
            <EmptyState compact
              icon={<Cable size={22} />}
              title="No devices connected"
              description="Connect an Android device via USB or WiFi with debugging enabled."
              action={
                <button className="adp-text-btn" onClick={onRefresh} disabled={isRefreshing}>
                  <RefreshCw size={12} /> Scan again
                </button>
              }
            />
          </SectionCard>
        ) : (
          <div className="adp-device-list">{physicalDevices.map(renderDeviceCard)}</div>
        )}
      </div>

      <div className="adp-section">
        <SectionTitle actions={
          <button className="adp-text-btn" onClick={() => setShowWizard(true)}>
            <FolderPlus size={12} /> Create
          </button>
        }>
          <Monitor size={13} style={{ marginRight: 4, opacity: 0.6 }} /> Emulators
          {emulatorList.length > 0 && <span className="adp-section-count">{emulatorList.length}</span>}
        </SectionTitle>
        {emulatorBoot?.status === 'failed' && <div className="adp-result-banner error" role="alert"><AlertTriangle size={14} /><span>{emulatorBoot.error}</span></div>}
        {emulatorStopError && <div className="adp-result-banner error" role="alert"><AlertTriangle size={14} /><span>{emulatorStopError}</span></div>}
        {stopping && <div className="adp-result-banner" role="status"><Loader size={14} className="android-spin" /><span>Stopping emulator. Waiting for Android to close and save its state.</span></div>}
        {avdsError && <div className="adp-result-banner error" role="alert">
          <AlertTriangle size={14} /><span>{avdsError}</span>
          <button className="adp-text-btn" onClick={() => onRefresh()} disabled={isRefreshing}>Retry</button>
        </div>}
        {emulatorList.length === 0 && unmatchedRunning.length === 0 ? (
          <SectionCard>
            <EmptyState compact
              icon={<Monitor size={22} />}
              title={avdsError ? 'Emulator list unavailable' : isRefreshing ? 'Checking emulators...' : 'No emulators'}
              description={avdsError ? 'Refresh to check your existing emulators.' : 'Create a new Android Virtual Device to get started.'}
              action={
                <button className="adp-text-btn" onClick={() => setShowWizard(true)}>
                  <FolderPlus size={12} /> Create Emulator
                </button>
              }
            />
          </SectionCard>
        ) : (
          <div className="adp-device-list">
            {unmatchedRunning.map(renderDeviceCard)}

            {emulatorList.map(({ avd, isRunning, isReady, booting, runningDeviceId }) => (
              <div key={avd.name}
                className={`adp-device-item avd ${confirmDelete === avd.name ? 'deleting' : ''} ${isRunning ? 'adp-avd-running' : ''} ${isRunning && selectedDeviceId === runningDeviceId ? 'selected' : ''}`}
                onClick={() => isReady && runningDeviceId && onSelect(runningDeviceId)}
                role={isReady ? 'button' : undefined}
                tabIndex={isReady ? 0 : undefined}
              >
                <div className="adp-device-item-icon"><Monitor size={16} /></div>
                <div className="adp-device-item-info">
                  <span className="adp-device-item-name">{avd.name}</span>
                  <span className="adp-device-item-id">
                    {avd.target || 'Android Virtual Device'}
                  </span>
                  <div className="adp-device-conn-line">
                    <span className={`adp-conn-dot ${isRunning ? 'online' : 'offline'}`} />
                    <span className="adp-conn-status">{booting ? 'Booting' : isReady ? 'Running' : isRunning ? 'Not ready' : 'Stopped'}</span>
                  </div>
                </div>
                {confirmDelete === avd.name ? (
                  <div className="adp-avd-confirm-delete">
                    <span className="adp-avd-confirm-text">Delete?</span>
                    <button
                      className="adp-avd-confirm-yes"
                      disabled={deleting === avd.name}
                      onClick={async (e) => {
                        e.stopPropagation();
                        setDeleting(avd.name);
                        await deleteAvd(avd.name);
                        setDeleting(null);
                        setConfirmDelete(null);
                      }}
                    >
                      {deleting === avd.name ? <Loader size={11} className="android-spin" /> : <Check size={11} />}
                    </button>
                    <button className="adp-avd-confirm-no" onClick={(e) => { e.stopPropagation(); setConfirmDelete(null); }}>
                      <XCircle size={11} />
                    </button>
                  </div>
                ) : (
                  <>
                    {isRunning ? (
                      <button
                        className="adp-stop-btn"
                        onClick={(e) => { e.stopPropagation(); handleStopEmulator(runningDeviceId, avd.name); }}
                        disabled={!!stopping}
                        title="Stop emulator"
                      >
                        {stopping === (runningDeviceId || avd.name) ? <Loader size={11} className="android-spin" /> : <XCircle size={11} />}
                        <span>{stopping === (runningDeviceId || avd.name) ? 'Stopping' : 'Stop'}</span>
                      </button>
                    ) : (
                      <button
                        className="adp-launch-btn"
                        onClick={(e) => { e.stopPropagation(); handleLaunch(avd.name); }}
                        disabled={launching === avd.name || booting || !!stopping}
                        title="Launch emulator"
                      >
                        {launching === avd.name || booting ? <Loader size={12} className="android-spin" /> : <Play size={12} />}
                        <span>{booting ? 'Booting' : 'Launch'}</span>
                      </button>
                    )}
                    {!isRunning && !booting && !stopping && (
                      <button className="adp-avd-delete-btn" onClick={(e) => { e.stopPropagation(); setConfirmDelete(avd.name); }} title="Delete AVD">
                        <Trash2 size={12} />
                      </button>
                    )}
                    {isRunning && selectedDeviceId === runningDeviceId && <div className="adp-device-item-check"><Check size={12} /></div>}
                  </>
                )}
              </div>
            ))}
          </div>
        )}
        {launchError && (
          <div className="adp-inline-error">
            <XCircle size={13} /> {launchError}
          </div>
        )}
      </div>

      {showWizard && <EmulatorWizard onClose={() => setShowWizard(false)} />}
    </div>
  );
};


type WizardStep = 'profile' | 'image' | 'configure';

const EmulatorWizard: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const {
    systemImages, deviceProfiles, isLoadingSystemImages, isLoadingDeviceProfiles,
    systemImagesError, deviceProfilesError, loadEmulatorData, createAvd, installSystemImage,
  } = useAndroidStore();
  const [step, setStep] = useState<WizardStep>('profile');
  const [selectedProfile, setSelectedProfile] = useState('');
  const [selectedImage, setSelectedImage] = useState('');
  const [avdName, setAvdName] = useState('');
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<{ success: boolean; error?: string; created?: boolean } | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [dlProgress, setDlProgress] = useState<Record<string, { percent: number; message: string; done?: boolean; success?: boolean }>>({});
  const [hostArch, setHostArch] = useState<any>(null);
  const [showArchInfo, setShowArchInfo] = useState(false);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    void loadEmulatorData('profiles');
  }, [loadEmulatorData]);

  useLayoutEffect(() => {
    if (step === 'image') void loadEmulatorData('images');
  }, [step, selectedProfile, loadEmulatorData]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    void Promise.resolve().then(() => {
      if (!window.spalestudio?.androidGetHostArch) throw new Error('Host architecture detection is unavailable.');
      return window.spalestudio.androidGetHostArch();
    }).then((arch: any) => {
      if (!Array.isArray(arch?.compatibleArchs)) throw new Error('Invalid host architecture response.');
      if (active) setHostArch(arch);
    }).catch(error => console.error('[Android] Failed to detect host architecture:', error));
    return () => { active = false; mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!window.spalestudio?.onAndroidInstallProgress) return;
    const cleanup = window.spalestudio.onAndroidInstallProgress((toolId, percent, message) => {
      if (!mounted.current) return;
      const imgId = toolId.startsWith('sysimg_') ? toolId.slice(7) : toolId;
      setDlProgress(prev => (Object.prototype.hasOwnProperty.call(prev, imgId)
        ? { ...prev, [imgId]: { percent, message, done: percent >= 100 } }
        : prev));
    });
    return cleanup;
  }, []);

  useEffect(() => {
    if (selectedProfile && selectedImage) {
      const profileShort = selectedProfile.replace(/\s+/g, '_').substring(0, 20);
      const apiMatch = selectedImage.match(/android-(\d+)/);
      const api = apiMatch ? `API_${apiMatch[1]}` : '';
      setAvdName(`${profileShort}_${api}`);
    }
  }, [selectedProfile, selectedImage]);

  const isCompatible = (imgArch: string) => {
    if (!hostArch) return true;
    return hostArch.compatibleArchs.includes(imgArch);
  };

  const archLabel = (arch: string) => {
    const labels: Record<string, string> = {
      'x86_64': 'Intel/AMD 64-bit',
      'x86': 'Intel/AMD 32-bit',
      'arm64-v8a': 'ARM 64-bit',
      'armeabi-v7a': 'ARM 32-bit',
    };
    return labels[arch] || arch;
  };

  const profile = deviceProfiles.find(p => p.id === selectedProfile) || selectedProfile;
  const sortedImages = sortSystemImages(filterImagesForProfile(systemImages, profile), hostArch?.compatibleArchs);
  const hasValidSelectedImage = sortedImages.some(image => image.id === selectedImage && image.installed && isCompatible(image.arch));

  useEffect(() => {
    if (selectedImage && !hasValidSelectedImage) setSelectedImage('');
  }, [selectedImage, hasValidSelectedImage]);

  const installedCompatible = sortedImages.filter((i: any) => i.installed && isCompatible(i.arch));
  const installedIncompatible = sortedImages.filter((i: any) => i.installed && !isCompatible(i.arch));
  const notInstalledCompatible = sortedImages.filter((i: any) => !i.installed && isCompatible(i.arch));
  const notInstalledIncompatible = sortedImages.filter((i: any) => !i.installed && !isCompatible(i.arch));

  const handleDownloadImage = async (imgId: string) => {
    setDownloading(imgId);
    setDlProgress(prev => ({ ...prev, [imgId]: { percent: 0, message: 'Starting download...' } }));
    try {
      const res = await installSystemImage(imgId);
      if (!mounted.current) return;
      setDlProgress(prev => ({
        ...prev,
        [imgId]: {
          percent: res.success ? 100 : 0,
          message: res.success ? 'Installed' : (res.error || 'Failed'),
          done: true,
          success: res.success,
        },
      }));
    } catch (error) {
      if (mounted.current) setDlProgress(prev => ({ ...prev, [imgId]: { percent: 0, message: error instanceof Error ? error.message : String(error), done: true, success: false } }));
    } finally {
      if (mounted.current) setDownloading(null);
    }
  };

  const handleCreate = async () => {
    if (!avdName || !hasValidSelectedImage) return;
    setCreating(true);
    setResult(null);
    try {
      const res = await createAvd({
        name: avdName,
        systemImage: selectedImage,
        deviceProfile: selectedProfile || undefined,
      });
      if (mounted.current) setResult(res);
    } catch (error) {
      if (mounted.current) setResult({ success: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (mounted.current) setCreating(false);
    }
  };

  const apiVersionName = (api: string | number) => {
    const names: Record<string, string> = {
      '35': 'Android 15', '34': 'Android 14', '33': 'Android 13',
      '32': 'Android 12L', '31': 'Android 12', '30': 'Android 11',
      '29': 'Android 10', '28': 'Android 9',
    };
    return names[api] || `Android API ${api}`;
  };

  const variantLabel = (v: string) => {
    if (v === 'google_apis_playstore') return 'Google Play';
    if (v === 'google_apis') return 'Google APIs';
    if (v === 'default') return 'AOSP';
    return v;
  };

  const renderImageRow = (img: SystemImage, compatible: boolean) => {
    const dl = dlProgress[img.id];
    const isDownloadingThis = downloading === img.id;
    const isDone = dl?.done;
    const isSuccess = dl?.success;

    return (
      <div
        key={img.id}
        className={`adp-device-item ${selectedImage === img.id ? 'selected' : ''} ${!compatible ? 'adp-device-item--incompatible' : ''}`}
        onClick={() => { if (compatible && img.installed) setSelectedImage(selectedImage === img.id ? '' : img.id); }}
      >
        <div className="adp-device-item-icon">
          {compatible ? <HardDrive size={16} /> : <Ban size={16} style={{ opacity: 0.4 }} />}
        </div>
        <div className="adp-device-item-info">
          <span className="adp-device-item-name">
            {apiVersionName(img.apiLevel)} — {variantLabel(img.variant)}
          </span>
          <span className="adp-device-item-id">
            API {img.apiLevel} · {img.arch}
            {!compatible && <span className="adp-arch-incompatible-tag"> — Incompatible</span>}
          </span>
          {compatible && (isDownloadingThis || (isDone && dl)) && (
            <div className="adp-install-progress-wrap" style={{ marginTop: 6 }}>
              <div className={`adp-install-progress-bar-container ${isDone ? (isSuccess ? 'completed' : 'failed') : ''}`}>
                <div className="adp-install-progress-fill" style={{ width: `${dl?.percent || 0}%` }} />
              </div>
              <div className="adp-install-progress-info">
                <span className="adp-install-progress-label">
                  {isDone
                    ? isSuccess ? <><CheckCircle size={11} /> Installed</>
                      : <><XCircle size={11} /> {dl?.message || 'Failed'}</>
                    : dl?.message || 'Downloading...'}
                </span>
                <span className="adp-install-progress-pct">{dl?.percent || 0}%</span>
              </div>
            </div>
          )}
        </div>
        {compatible && img.installed && (
          <button
            className={`adp-select-btn ${selectedImage === img.id ? 'selected' : ''}`}
            onClick={(e) => { e.stopPropagation(); setSelectedImage(selectedImage === img.id ? '' : img.id); }}
          >
            {selectedImage === img.id ? <><CheckCircle size={11} /> Selected</> : <><Check size={11} /> Select</>}
          </button>
        )}
        {compatible && !img.installed && !isDownloadingThis && (!isDone || !isSuccess) && (
          <button className="adp-tool-fix-btn primary" onClick={() => handleDownloadImage(img.id)} disabled={!!downloading} style={{ flexShrink: 0 }}>
            <ArrowRight size={11} /> {isDone ? 'Retry download' : 'Download'}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="adp-wizard-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="adp-wizard">
        <div className="adp-wizard-header">
          <span className="adp-wizard-title">Create Emulator</span>
          <button className="adp-icon-btn" onClick={onClose}><XCircle size={16} /></button>
        </div>

        <div className="adp-wizard-steps">
          {(['profile', 'image', 'configure'] as WizardStep[]).map((s, i) => (
            <div key={s} className={`adp-wizard-step ${step === s ? 'active' : ''} ${(['profile', 'image', 'configure'].indexOf(step) > i) ? 'done' : ''}`}>
              <div className="adp-wizard-step-num">{i + 1}</div>
              <span>{s === 'profile' ? 'Device' : s === 'image' ? 'System Image' : 'Configure'}</span>
            </div>
          ))}
        </div>

        <div className="adp-wizard-body">
          {(step === 'profile' && isLoadingDeviceProfiles && deviceProfiles.length === 0) || (step === 'image' && isLoadingSystemImages && sortedImages.length === 0) ? (
            <div className="adp-wizard-skeleton">
              {[1, 2, 3, 4, 5].map(i => (
                <div key={i} className="adp-skeleton-item">
                  <div className="adp-skeleton adp-skeleton-icon" />
                  <div className="adp-skeleton-text">
                    <div className="adp-skeleton adp-skeleton-title" />
                    <div className="adp-skeleton adp-skeleton-sub" />
                  </div>
                </div>
              ))}
            </div>
          ) : step === 'profile' ? (
            <div className="adp-wizard-list">
              {isLoadingDeviceProfiles && <div className="adp-wizard-img-section-title" role="status"><Loader size={12} className="android-spin" /> Refreshing device profiles...</div>}
              {deviceProfilesError && (
                <div className="adp-result-banner error" role="alert">
                  <AlertTriangle size={14} /><span>{deviceProfilesError}</span>
                  <button className="adp-text-btn" onClick={() => void loadEmulatorData('profiles')} disabled={isLoadingDeviceProfiles}>Retry</button>
                </div>
              )}
              {deviceProfiles.length === 0 && !deviceProfilesError && !isLoadingDeviceProfiles ? (
                <EmptyState compact icon={<AlertTriangle size={22} />} title="No device profiles found" description="Install Android SDK Command-line Tools from the Toolchain tab." />
              ) : deviceProfiles.map(p => (
                <button key={p.id} className={`adp-device-item ${selectedProfile === p.id ? 'selected' : ''}`} onClick={() => {
                  if (selectedProfile !== p.id) { setSelectedImage(''); setResult(null); }
                  setSelectedProfile(p.id);
                }}>
                  <div className="adp-device-item-icon">
                    {p.screenSize && parseFloat(p.screenSize) > 7 ? <Tablet size={16} /> : <Smartphone size={16} />}
                  </div>
                  <div className="adp-device-item-info">
                    <span className="adp-device-item-name">{p.name}</span>
                    {(p.manufacturer || p.screenSize) && (
                      <span className="adp-device-item-id">
                        {[p.manufacturer, p.screenSize].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </div>
                  {selectedProfile === p.id && <div className="adp-device-item-check"><Check size={12} /></div>}
                </button>
              ))}
            </div>
          ) : step === 'image' ? (
            <div className="adp-wizard-list">
              {isLoadingSystemImages && <div className="adp-wizard-img-section-title" role="status"><Loader size={12} className="android-spin" /> Refreshing system images...</div>}
              {systemImagesError && (
                <div className="adp-result-banner error" role="alert">
                  <AlertTriangle size={14} /><span>{systemImagesError}</span>
                  <button className="adp-text-btn" onClick={() => void loadEmulatorData('images')} disabled={isLoadingSystemImages}>Retry</button>
                </div>
              )}
              {sortedImages.length === 0 && !systemImagesError && !isLoadingSystemImages ? (
                <EmptyState compact icon={<AlertTriangle size={22} />} title="No system images available for this device" description="Check the Android SDK in the Toolchain tab, then return to retry." />
              ) : (
                <>
                  {hostArch && (
                    <div className="adp-arch-banner">
                      <div className="adp-arch-banner-content">
                        <Cpu size={14} />
                        <span>Your system: <strong>{hostArch.label}</strong></span>
                      </div>
                      <button
                        className="adp-arch-info-btn"
                        onClick={() => setShowArchInfo(true)}
                        title="Architecture info"
                      >
                        <Info size={14} />
                      </button>
                    </div>
                  )}

                  {installedCompatible.length > 0 && (
                    <div className="adp-wizard-img-section">
                      <div className="adp-wizard-img-section-title">
                        <CheckCircle size={12} style={{ color: 'var(--success)' }} /> Installed
                      </div>
                      {installedCompatible.map((img: any) => renderImageRow(img, true))}
                    </div>
                  )}

                  {notInstalledCompatible.length > 0 && (
                    <div className="adp-wizard-img-section">
                      <div className="adp-wizard-img-section-title">
                        <ArrowRight size={12} /> Available to Download
                      </div>
                      {notInstalledCompatible.map((img: any) => renderImageRow(img, true))}
                    </div>
                  )}

                  {(installedIncompatible.length > 0 || notInstalledIncompatible.length > 0) && (
                    <div className="adp-wizard-img-section adp-wizard-img-section--incompatible">
                      <div className="adp-wizard-img-section-title adp-wizard-img-section-title--incompatible">
                        <Ban size={12} /> Incompatible Architecture
                      </div>
                      <div className="adp-arch-incompatible-hint">
                        These images require a different CPU architecture and cannot run on your system.
                      </div>
                      {[...installedIncompatible, ...notInstalledIncompatible].map((img: any) => renderImageRow(img, false))}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="adp-form">
              <div className="adp-field">
                <label className="adp-label">AVD Name</label>
                <input className="adp-input mono" value={avdName} onChange={e => setAvdName(e.target.value)} placeholder="My_Pixel_API_34" />
              </div>
              <div className="adp-kv-grid" style={{ marginTop: 8 }}>
                <div className="adp-kv"><span className="adp-kv-key">Device</span><span className="adp-kv-val">{selectedProfile || 'Default'}</span></div>
                <div className="adp-kv"><span className="adp-kv-key">Image</span><span className="adp-kv-val">{selectedImage.split(';').slice(1).join(' ')}</span></div>
              </div>
              {result && (
                <div className={`adp-result-banner ${result.success ? 'success' : 'error'}`}>
                  {result.success ? <><CheckCircle size={14} /> Emulator created successfully!</> : <><XCircle size={14} /> {result.error}</>}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="adp-wizard-footer">
          {step !== 'profile' && (
            <button className="adp-text-btn" onClick={() => setStep(step === 'configure' ? 'image' : 'profile')}>Back</button>
          )}
          <div style={{ flex: 1 }} />
          {step === 'profile' && (
            <button className="adp-primary-btn" onClick={() => setStep('image')} disabled={!selectedProfile && deviceProfiles.length > 0}>
              Next <ArrowRight size={13} />
            </button>
          )}
          {step === 'image' && (
            <button className="adp-primary-btn" onClick={() => setStep('configure')} disabled={!hasValidSelectedImage}>
              Next <ArrowRight size={13} />
            </button>
          )}
          {step === 'configure' && !result?.success && !result?.created && (
            <button className="adp-primary-btn" onClick={handleCreate} disabled={!avdName || !hasValidSelectedImage || creating}>
              {creating ? <><Loader size={13} className="android-spin" /> Creating...</> : <>Create Emulator</>}
            </button>
          )}
          {(result?.success || result?.created) && (
            <button className="adp-primary-btn" onClick={onClose}>Done</button>
          )}
        </div>
      </div>

      {showArchInfo && hostArch && (
        <div className="adp-arch-modal-overlay" onClick={() => setShowArchInfo(false)}>
          <div className="adp-arch-modal" onClick={e => e.stopPropagation()}>
            <div className="adp-arch-modal-header">
              <div className="adp-arch-modal-icon">
                <Cpu size={20} />
              </div>
              <span>System Architecture</span>
              <button className="adp-icon-btn" onClick={() => setShowArchInfo(false)}><XCircle size={16} /></button>
            </div>
            <div className="adp-arch-modal-body">
              <div className="adp-arch-modal-row">
                <span className="adp-arch-modal-label">Host Architecture</span>
                <span className="adp-arch-modal-value">{hostArch.label}</span>
              </div>
              <div className="adp-arch-modal-row">
                <span className="adp-arch-modal-label">Emulator Architecture</span>
                <span className="adp-arch-modal-value">{hostArch.emulatorArch}</span>
              </div>
              <div className="adp-arch-modal-row">
                <span className="adp-arch-modal-label">Compatible Images</span>
                <span className="adp-arch-modal-value">
                  {hostArch.compatibleArchs.map((a: string) => (
                    <span key={a} className="adp-arch-chip compatible">{a}</span>
                  ))}
                </span>
              </div>
              <div className="adp-arch-modal-divider" />
              <div className="adp-arch-modal-note">
                <Info size={13} />
                <span>
                  The Android Emulator requires system images matching your CPU architecture.
                  {hostArch.emulatorArch === 'x86_64'
                    ? ' Your Intel/AMD processor supports x86_64 and x86 images.'
                    : ' Your ARM processor supports arm64-v8a images.'}
                  {' '}Images with incompatible architectures are shown below but cannot be used.
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};


interface InstallProgress {
  percent: number;
  message: string;
  done: boolean;
  success?: boolean;
  error?: string;
}

const ToolchainTab: React.FC<{
  toolchain: any; isDetecting: boolean; onRefresh: () => void;
}> = ({ toolchain, isDetecting, onRefresh }) => {
  const [installing, setInstalling] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, InstallProgress>>({});
  const [updates, setUpdates] = useState<Record<string, string | null>>({});
  const [checkingUpdates, setCheckingUpdates] = useState(false);

  useEffect(() => {
    if (!window.spalestudio?.onAndroidInstallProgress) return;
    const cleanup = window.spalestudio.onAndroidInstallProgress((toolId, percent, message) => {
      setProgress(prev => ({
        ...prev,
        [toolId]: { percent, message, done: percent >= 100 },
      }));
    });
    return cleanup;
  }, []);

  useEffect(() => {
    const interval = setInterval(() => {
      if (!installing) onRefresh();
    }, 30000);
    return () => clearInterval(interval);
  }, [onRefresh, installing]);

  const [updatesChecked, setUpdatesChecked] = useState(false);
  useEffect(() => {
    if (!toolchain || updatesChecked || !window.spalestudio?.androidCheckToolUpdates) return;
    setUpdatesChecked(true);
    setCheckingUpdates(true);
    window.spalestudio.androidCheckToolUpdates()
      .then(setUpdates)
      .catch(() => {})
      .finally(() => setCheckingUpdates(false));
  }, [toolchain, updatesChecked]);

  if (!toolchain) {
    return (
      <div className="adp-scroll-area">
        {isDetecting ? (
          <div className="adp-section">
            <SectionTitle>Environment</SectionTitle>
            <div className="adp-toolchain-skeleton">
              <div className="adp-skeleton adp-skeleton-banner" />
              <div className="adp-skeleton-tools">
                {[1, 2, 3, 4, 5].map(i => (
                  <div key={i} className="adp-skeleton-tool-item">
                    <div className="adp-skeleton adp-skeleton-circle" />
                    <div className="adp-skeleton-tool-text">
                      <div className="adp-skeleton adp-skeleton-title" />
                      <div className="adp-skeleton adp-skeleton-sub" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <EmptyState
            icon={<Settings2 size={28} />}
            title="Toolchain not scanned"
            description="Scan your system to check which Android build tools are available."
            action={
              <button className="adp-primary-btn" onClick={onRefresh}><RefreshCw size={13} /> Detect Toolchain</button>
            }
          />
        )}
      </div>
    );
  }

  const hasSdk = toolchain.sdk?.installed;

  const handleInstall = async (toolId: string) => {
    setInstalling(toolId);
    setProgress(prev => ({ ...prev, [toolId]: { percent: 0, message: 'Starting...', done: false } }));
    try {
      const result = await window.spalestudio.androidInstallToolAsync(toolId);
      setProgress(prev => ({
        ...prev,
        [toolId]: {
          percent: result.success ? 100 : prev[toolId]?.percent || 0,
          message: result.success ? 'Installed' : (result.error || 'Failed'),
          done: true,
          success: result.success,
          error: result.error,
        },
      }));
      if (result.success) onRefresh();
    } catch (e: any) {
      setProgress(prev => ({
        ...prev,
        [toolId]: { percent: 0, message: e.message, done: true, success: false, error: e.message },
      }));
    }
    setInstalling(null);
  };

  const handleInstallAll = async () => {
    const missing = items.filter(i => !i.installed && i.installable);
    for (const item of missing) {
      await handleInstall(item.id);
    }
  };

  const items = [
    {
      ...toolchain.sdk,
      instructions: 'Android SDK is required for all Android tools.',
      installable: true,
      needsSdk: false,
    },
    {
      ...toolchain.jdk,
      instructions: 'JDK 17+ is required for Android builds.',
      installable: true,
      needsSdk: false,
    },
    {
      ...toolchain.gradle,
      instructions: 'Gradle builds your project. Projects with gradlew wrapper will still work.',
      installable: true,
      needsSdk: false,
    },
    {
      ...toolchain.adb,
      instructions: hasSdk ? 'ADB connects to Android devices.' : 'Install Android SDK first, then ADB can be auto-installed.',
      installable: hasSdk,
      needsSdk: !hasSdk,
    },
    {
      ...toolchain.emulator,
      instructions: hasSdk ? 'Android Emulator runs virtual devices.' : 'Install Android SDK first, then Emulator can be auto-installed.',
      installable: hasSdk,
      needsSdk: !hasSdk,
    },
  ];

  const installed = items.filter(i => i.installed).length;
  const missingInstallable = items.filter(i => !i.installed && i.installable);

  return (
    <div className="adp-scroll-area">
      <div className="adp-section">
        <SectionTitle actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {checkingUpdates && <Loader size={11} className="android-spin" style={{ opacity: 0.5 }} />}
            <button className="adp-icon-btn" onClick={onRefresh} disabled={isDetecting} title="Re-scan">
              <RefreshCw size={13} className={isDetecting ? 'android-spin' : ''} />
            </button>
          </div>
        }>Environment</SectionTitle>

        <div className={`adp-env-banner ${toolchain.ready ? 'ready' : 'incomplete'}`}>
          <div className="adp-env-banner-icon">
            {toolchain.ready ? <Zap size={18} /> : <AlertTriangle size={18} />}
          </div>
          <div className="adp-env-banner-text">
            <span className="adp-env-banner-title">
              {toolchain.ready ? 'Ready to build' : 'Setup incomplete'}
            </span>
            <span className="adp-env-banner-desc">
              {installed} of {items.length} tools ready
            </span>
          </div>
          <div className="adp-env-banner-progress">
            <div className="adp-env-banner-track">
              <div className="adp-env-banner-fill" style={{ width: `${(installed / items.length) * 100}%` }} />
            </div>
          </div>
        </div>

        {missingInstallable.length > 0 && !installing && (
          <button className="adp-autofix-btn" onClick={handleInstallAll}>
            <Download size={13} /> Install {missingInstallable.length} missing tool{missingInstallable.length > 1 ? 's' : ''}
          </button>
        )}
      </div>

      <div className="adp-section">
        <SectionTitle>Tools</SectionTitle>
        <div className="adp-tool-list">
          {items.map((item: any) => {
            const prog = progress[item.id];
            const isInstalling = installing === item.id;
            const isDone = prog?.done;
            const isSuccess = prog?.success;
            const latestVersion = updates[item.id];
            const isNewer = (latest: string, current: string) => {
              const a = latest.split(/[.+_-]/).map(Number);
              const b = current.split(/[.+_-]/).map(Number);
              for (let i = 0; i < Math.max(a.length, b.length); i++) {
                const x = Number.isFinite(a[i]) ? a[i] : 0;
                const y = Number.isFinite(b[i]) ? b[i] : 0;
                if (x !== y) return x > y;
              }
              return false;
            };
            const hasUpdate = !!(item.installed && latestVersion && item.version
              && isNewer(latestVersion, item.version));

            return (
              <div key={item.id} className={`adp-tool-item ${item.installed ? 'installed' : 'missing'} ${isInstalling ? 'installing' : ''}`}>
                <div className="adp-tool-status">
                  {isInstalling
                    ? <Loader size={15} className="android-spin" />
                    : (isDone && isSuccess) ? <CheckCircle size={15} style={{ color: 'var(--success)' }} />
                    : item.installed ? <CheckCircle size={15} /> : <XCircle size={15} />}
                </div>
                <div className="adp-tool-body">
                  <div className="adp-tool-name">
                    <span className="adp-tool-name-text">{item.name}</span>
                    {hasUpdate && <span className="adp-tool-update-badge">Update available</span>}
                  </div>
                  {item.installed ? (
                    <div className="adp-tool-detail">
                      <div className="adp-tool-meta">
                        {item.version && <span className="adp-tool-version">{item.version}</span>}
                        {item.path && <span className="adp-tool-path" title={item.path}>{item.path}</span>}
                      </div>
                      {(isInstalling || (isDone && prog)) ? (
                        <div className="adp-install-progress-wrap">
                          <div className="adp-install-progress-info">
                            <span className="adp-install-progress-label">
                              {isDone
                                ? isSuccess
                                  ? <><CheckCircle size={13} /> Updated</>
                                  : <><XCircle size={13} /> {prog?.error || 'Failed'}</>
                                : prog?.message || 'Updating…'}
                            </span>
                            <span className="adp-install-progress-pct">{prog?.percent || 0}%</span>
                          </div>
                          <div className={`adp-install-progress-bar-container ${isDone ? (isSuccess ? 'completed' : 'failed') : ''}`}>
                            <div className="adp-install-progress-fill" style={{ width: `${prog?.percent || 0}%` }} />
                          </div>
                        </div>
                      ) : hasUpdate && (
                        <div className="adp-tool-actions">
                          <button className="adp-tool-fix-btn primary" onClick={() => handleInstall(item.id)} disabled={!!installing}>
                            <RefreshCw size={12} /> Update to {latestVersion}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="adp-tool-detail">
                      {(isInstalling || (isDone && prog)) ? (
                        <div className="adp-install-progress-wrap">
                          <div className="adp-install-progress-info">
                            <span className="adp-install-progress-label">
                              {isDone
                                ? isSuccess
                                  ? <><CheckCircle size={13} /> Installed</>
                                  : <><XCircle size={13} /> {prog?.error || 'Failed'}</>
                                : prog?.message || 'Installing…'}
                            </span>
                            <span className="adp-install-progress-pct">{prog?.percent || 0}%</span>
                          </div>
                          <div className={`adp-install-progress-bar-container ${isDone ? (isSuccess ? 'completed' : 'failed') : ''}`}>
                            <div className="adp-install-progress-fill" style={{ width: `${prog?.percent || 0}%` }} />
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="adp-tool-message">
                            <span className="adp-tool-error">{item.error || 'Not found'}</span>{' '}
                            <span className="adp-tool-instructions">{item.instructions}</span>
                          </div>
                          <div className="adp-tool-actions">
                            {item.installable && (
                              <button className="adp-tool-fix-btn primary" onClick={() => handleInstall(item.id)} disabled={!!installing}>
                                <Download size={12} /> Install
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};


const CreateProjectTab: React.FC<{
  onCreateProject: (options: any) => Promise<{ success: boolean; projectPath: string; error?: string }>;
}> = ({ onCreateProject }) => {
  const { rootPath } = useFileExplorerStore();
  const [selectedTemplate, setSelectedTemplate] = useState('empty-compose');
  const [projectName, setProjectName] = useState('MyApplication');
  const [packageName, setPackageName] = useState('com.example.myapplication');
  const [minSdk, setMinSdk] = useState(24);
  const [saveLocation, setSaveLocation] = useState(rootPath || '');
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<{ success: boolean; error?: string; path?: string } | null>(null);

  useEffect(() => {
    if (rootPath && !saveLocation) setSaveLocation(rootPath);
  }, [rootPath]);

  const handleSelectFolder = async () => {
    const dir = await pickFolder({ title: 'Where the project goes', startIn: saveLocation || rootPath, key: 'androidProjectDir' });
    if (dir) setSaveLocation(dir);
  };

  const handleCreate = async () => {
    if (!projectName.trim() || !packageName.trim() || !saveLocation.trim()) return;
    setCreating(true);
    setResult(null);
    try {
      const tmpl = PROJECT_TEMPLATES.find(t => t.id === selectedTemplate)!;
      const res = await onCreateProject({
        name: projectName, packageName, saveLocation,
        template: selectedTemplate, minSdk, language: tmpl.lang.toLowerCase(),
      });
      setResult({ success: res.success, error: res.error, path: res.projectPath });
      if (res.success) useFileExplorerStore.getState().setRootPath(res.projectPath);
    } catch (e: any) {
      setResult({ success: false, error: e.message || 'Failed to create project' });
    } finally {
      setCreating(false);
    }
  };

  const canCreate = projectName.trim() && packageName.trim() && saveLocation.trim();

  return (
    <div className="adp-scroll-area">
      <div className="adp-section">
        <SectionTitle>Template</SectionTitle>
        <div className="adp-tmpl-grid">
          {PROJECT_TEMPLATES.map(t => (
            <button key={t.id}
              className={`adp-tmpl-card ${selectedTemplate === t.id ? 'selected' : ''}`}
              onClick={() => setSelectedTemplate(t.id)}>
              <div className="adp-tmpl-icon" style={{ '--tmpl-color': t.color } as React.CSSProperties}>{t.icon}</div>
              <div className="adp-tmpl-body">
                <span className="adp-tmpl-name">{t.name}</span>
                <span className="adp-tmpl-desc">{t.desc}</span>
              </div>
              <span className="adp-tmpl-lang">{t.lang}</span>
              {selectedTemplate === t.id && <div className="adp-tmpl-check"><Check size={10} /></div>}
            </button>
          ))}
        </div>
      </div>

      <div className="adp-section">
        <SectionTitle>Configuration</SectionTitle>
        <SectionCard>
          <div className="adp-form">
            <div className="adp-field">
              <label className="adp-label">Project name</label>
              <input className="adp-input" type="text" value={projectName} onChange={e => setProjectName(e.target.value)} placeholder="MyApplication" />
            </div>
            <div className="adp-field">
              <label className="adp-label">Package name</label>
              <input className="adp-input mono" type="text" value={packageName} onChange={e => setPackageName(e.target.value)} placeholder="com.example.app" />
              <span className="adp-field-hint">Your app&rsquo;s unique ID on the Play Store &mdash; reverse domain, lowercase.</span>
            </div>
            <div className="adp-field">
              <label className="adp-label">Location</label>
              <div className="adp-input-row">
                <input className="adp-input" type="text" value={saveLocation} onChange={e => setSaveLocation(e.target.value)} placeholder="Choose a folder…" />
                <button className="adp-browse-btn" onClick={handleSelectFolder}><FolderOpen size={13} /> Browse</button>
              </div>
              <span className="adp-field-hint">A folder named after the project is created here.</span>
            </div>
            <div className="adp-field">
              <label className="adp-label">Minimum SDK</label>
              <select className="adp-input" value={minSdk} onChange={e => setMinSdk(Number(e.target.value))}>
                <option value={21}>API 21 &mdash; Android 5.0 (Lollipop)</option>
                <option value={24}>API 24 &mdash; Android 7.0 (Nougat)</option>
                <option value={26}>API 26 &mdash; Android 8.0 (Oreo)</option>
                <option value={28}>API 28 &mdash; Android 9.0 (Pie)</option>
                <option value={30}>API 30 &mdash; Android 11</option>
                <option value={31}>API 31 &mdash; Android 12</option>
                <option value={33}>API 33 &mdash; Android 13</option>
                <option value={34}>API 34 &mdash; Android 14</option>
              </select>
            </div>
          </div>
        </SectionCard>
      </div>

      <div className="adp-section">
        <div className="adp-create-actions">
          <button className="adp-create-btn" onClick={handleCreate} disabled={creating || !canCreate}>
            {creating ? <><Loader size={15} className="android-spin" /> Creating project…</> : <><FolderPlus size={15} /> Create project</>}
          </button>
        </div>
        {result && (
          <div className={`adp-result-banner ${result.success ? 'success' : 'error'}`}>
            {result.success
              ? <><CheckCircle size={14} /><span>Project created at <span className="adp-result-path">{result.path}</span></span></>
              : <><XCircle size={14} /><span>{result.error || 'Creation failed'}</span></>}
          </div>
        )}
      </div>
    </div>
  );
};
