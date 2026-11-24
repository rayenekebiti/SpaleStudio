import { create } from 'zustand';
import { nativeNotifyUnlessMuted } from './notification-store';
import { createCoalescedRefresh, type DeviceRefreshOptions } from '../lib/android/device-refresh';
import { normalizeSystemImage, withEmulatorDataTimeout, type DeviceProfile, type SystemImage } from '../lib/android/emulator-images';
import { writeTerminal } from '../lib/terminal-input';
let systemImagesGeneration = 0;
let deviceProfilesGeneration = 0;
let androidProjectGeneration = 0;
const emulatorBootGenerations = new Map<string | null, number>();
const emulatorSelectionGenerations = new Map<string | null, number>();
const closingEmulatorOwners = new Set<string>();
let pendingEmulatorLaunch: { scope: string | null; promise: Promise<{ success: boolean; error?: string }> } | null = null;
type EmulatorStopResult = { success: boolean; error?: string };
let pendingEmulatorStop: { scope: string | null; deviceId: string; avdName: string; launchId?: string; promise: Promise<EmulatorStopResult> } | null = null;
const EMULATOR_STOP_SETTLE_MS = 60_000;
const ownerKey = (scope: string | null) => scope ?? 'legacy';
const nextBootGeneration = (scope: string | null) => {
  const generation = (emulatorBootGenerations.get(scope) ?? 0) + 1;
  emulatorBootGenerations.set(scope, generation); return generation;
};



export interface ToolchainStatus {
  id: string;
  name: string;
  installed: boolean;
  version: string | null;
  path: string | null;
  error?: string;
}

export interface AndroidToolchain {
  sdk: ToolchainStatus;
  jdk: ToolchainStatus;
  gradle: ToolchainStatus;
  adb: ToolchainStatus;
  emulator: ToolchainStatus;
  ready: boolean;
}

export interface AndroidDevice {
  id: string;
  name: string;
  type: 'emulator' | 'physical';
  status: 'online' | 'offline' | 'unauthorized' | 'booting' | 'no_permissions' | 'authorizing';
  apiLevel?: string;
  model?: string;
  connectionType?: 'usb' | 'wifi' | 'emulator';
  avdName?: string;
  bootCompleted?: boolean;
}

export interface EmulatorBootState {
  avdName: string;
  launchId?: string;
  status: 'starting' | 'booting' | 'ready' | 'failed';
  startedAt: number;
  deviceId?: string;
  error?: string;
}

export interface EmulatorOwnerState {
  selectedDeviceId: string | null;
  previewManuallyStopped: boolean;
  emulatorBoot: EmulatorBootState | null;
  emulatorStopError: string | null;
}
const emptyEmulatorOwner = (): EmulatorOwnerState => ({ selectedDeviceId: null, previewManuallyStopped: false, emulatorBoot: null, emulatorStopError: null });
function validEmulatorOwner(scope: string): boolean {
  return scope.startsWith('row:') && scope.length > 4 && new TextEncoder().encode(scope).length <= 256 && !/[\p{Cc}]/u.test(scope);
}

export interface AvdEmulator {
  name: string;
  device: string;
  path: string;
  target: string;
  apiLevel: string;
}

export interface AndroidProjectInfo {
  isAndroidProject: boolean;
  projectRoot: string;
  appModulePath: string | null;
  packageName: string | null;
  minSdk: number | null;
  targetSdk: number | null;
  compileSdk: number | null;
  buildGradlePath: string | null;
  settingsGradlePath: string | null;
  manifestPath: string | null;
  mainActivityPath: string | null;
  layoutFiles: string[];
  kotlinFiles: string[];
  javaFiles: string[];
  resourceDirs: string[];
  useGradleWrapper: boolean;
  language: 'kotlin' | 'java' | 'mixed';
}


export interface ModuleInfo {
  name: string;
  path: string;
  isApp: boolean;
  hasAndroid: boolean;
}

export interface BuildVariantInfo {
  name: string;
  buildType: string;
  flavor?: string;
}

export interface BuildConfig {
  projectRoot: string;
  module: string;
  outputType: 'apk' | 'aab';
  buildVariant: string;
  signingMode: 'debug' | 'release';
  keystorePath?: string;
  keystoreAlias?: string;
  keystorePassword?: string;
  keyPassword?: string;
  outputDir?: string;
  cleanBefore: boolean;
  rebuildFromScratch: boolean;
  useGradleDaemon: boolean;
  parallelBuild: boolean;
  verboseLogs: boolean;
  autoInstall: boolean;
  openFolderAfterBuild: boolean;
  renameOutput: boolean;
  outputNameTemplate?: string;
}

export interface BuildPreset {
  id: string;
  name: string;
  config: Partial<BuildConfig>;
}

export type BuildStep =
  | 'preparing'
  | 'cleaning'
  | 'resolving'
  | 'compiling'
  | 'packaging'
  | 'signing'
  | 'completed';

export interface BuildProgress {
  isRunning: boolean;
  status: 'idle' | 'building' | 'success' | 'failed';
  currentStep: BuildStep;
  steps: { step: BuildStep; label: string; status: 'pending' | 'active' | 'done' | 'failed' }[];
  logs: string[];
  startTime: number | null;
  endTime: number | null;
  outputPath: string | null;
  finalOutputPath: string | null;
  config: BuildConfig | null;
  terminalId: string | null;
}

const DEFAULT_BUILD_STEPS = (): BuildProgress['steps'] => [
  { step: 'preparing', label: 'Preparing', status: 'pending' },
  { step: 'cleaning', label: 'Cleaning', status: 'pending' },
  { step: 'resolving', label: 'Resolving dependencies', status: 'pending' },
  { step: 'compiling', label: 'Compiling', status: 'pending' },
  { step: 'packaging', label: 'Packaging', status: 'pending' },
  { step: 'signing', label: 'Signing', status: 'pending' },
  { step: 'completed', label: 'Completed', status: 'pending' },
];

function getDefaultBuildConfig(projectRoot: string): BuildConfig {
  return {
    projectRoot,
    module: 'app',
    outputType: 'apk',
    buildVariant: 'debug',
    signingMode: 'debug',
    cleanBefore: false,
    rebuildFromScratch: false,
    useGradleDaemon: true,
    parallelBuild: true,
    verboseLogs: false,
    autoInstall: false,
    openFolderAfterBuild: false,
    renameOutput: false,
    outputNameTemplate: '{module}-{variant}-{date}',
  };
}

const BUILTIN_PRESETS: BuildPreset[] = [
  {
    id: 'fast-debug',
    name: 'Fast Debug Build',
    config: { outputType: 'apk', buildVariant: 'debug', signingMode: 'debug', cleanBefore: false, useGradleDaemon: true, parallelBuild: true, verboseLogs: false },
  },
  {
    id: 'release-signed',
    name: 'Release Signed APK',
    config: { outputType: 'apk', buildVariant: 'release', signingMode: 'release', cleanBefore: true, useGradleDaemon: true, parallelBuild: true },
  },
  {
    id: 'aab-store',
    name: 'AAB Store Build',
    config: { outputType: 'aab', buildVariant: 'release', signingMode: 'release', cleanBefore: true, useGradleDaemon: true, parallelBuild: true },
  },
];

function loadPresets(): BuildPreset[] {
  try {
    const raw = localStorage.getItem('adp_buildPresets');
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function savePresets(presets: BuildPreset[]): void {
  localStorage.setItem('adp_buildPresets', JSON.stringify(presets));
}

function loadLastBuildConfig(): Partial<BuildConfig> | null {
  try {
    const raw = localStorage.getItem('adp_lastBuildConfig');
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function saveLastBuildConfig(config: BuildConfig): void {
  const safe = { ...config, keystorePassword: undefined, keyPassword: undefined };
  localStorage.setItem('adp_lastBuildConfig', JSON.stringify(safe));
}


interface AndroidStore {
  toolchain: AndroidToolchain | null;
  isDetectingToolchain: boolean;
  detectToolchain: () => Promise<void>;

  projectInfo: AndroidProjectInfo | null;
  isDetectingProject: boolean;
  detectProject: (projectRoot: string) => Promise<void>;
  clearProject: () => void;

  activeOwnerScope: string | null;
  emulatorOwnerStates: Record<string, EmulatorOwnerState>;
  avdOwners: Record<string, string>;
  avdLaunchIds: Record<string, string>;
  setEmulatorOwner: (scope: string | null) => void;
  closeEmulatorOwner: (scope: string) => Promise<boolean>;
  devices: AndroidDevice[];
  avds: AvdEmulator[];
  selectedDeviceId: string | null;
  isRefreshingDevices: boolean;
  avdsError: string | null;
  emulatorBoot: EmulatorBootState | null;
  stoppingEmulator: string | null;
  emulatorStopError: string | null;
  previewManuallyStopped: boolean;
  setPreviewManuallyStopped: (stopped: boolean) => void;
  stopEmulator: (target: { deviceId: string; expectedAvdName: string; expectedLaunchId?: string }, ownerScope?: string | null) => Promise<{ success: boolean; error?: string }>;
  checkEmulatorBoot: (ownerScope?: string | null) => Promise<void>;
  reportEmulatorCrash: (avdName: string, error: string, launchId?: string) => boolean;
  refreshDevices: (options?: DeviceRefreshOptions) => Promise<void>;
  restartAdb: () => Promise<void>;
  selectDevice: (id: string | null) => void;
  launchEmulator: (avdName: string) => Promise<{ success: boolean; error?: string }>;

  isBuildRunning: boolean;
  lastBuildStatus: 'idle' | 'building' | 'success' | 'failed';
  lastApkPath: string | null;
  buildVariant: 'debug' | 'release';
  lastBuildTimestamp: number | null;
  setBuildRunning: (running: boolean) => void;
  setBuildStatus: (status: 'idle' | 'building' | 'success' | 'failed') => void;
  setBuildVariant: (variant: 'debug' | 'release') => void;
  findApk: (projectRoot: string) => Promise<void>;

  selectedLayoutFile: string | null;
  layoutXml: string | null;
  layoutFiles: string[];
  isWatchingLayouts: boolean;
  selectLayoutFile: (filePath: string | null) => void;
  loadLayoutXml: (filePath: string) => Promise<void>;
  refreshLayoutFiles: (projectRoot: string) => Promise<void>;
  startWatchingLayouts: (projectRoot: string) => void;
  stopWatchingLayouts: () => void;

  getBuildCommand: (projectRoot: string, variant?: string) => Promise<string>;
  getRunCommand: (projectRoot: string, deviceId: string, packageName: string) => Promise<string>;
  getCleanCommand: (projectRoot: string) => Promise<string>;

  createProject: (options: any) => Promise<{ success: boolean; projectPath: string; error?: string }>;

  modules: ModuleInfo[];
  buildVariants: BuildVariantInfo[];
  buildConfig: BuildConfig;
  buildProgress: BuildProgress;
  buildPresets: BuildPreset[];
  showBuildModal: boolean;
  showBuildProgress: boolean;
  showDevicePicker: boolean;
  devicePickerCallback: ((deviceId: string) => void) | null;

  setShowBuildModal: (show: boolean) => void;
  setShowBuildProgress: (show: boolean) => void;
  setShowDevicePicker: (show: boolean, callback?: (deviceId: string) => void) => void;
  detectModules: (projectRoot: string) => Promise<void>;
  detectBuildVariants: (projectRoot: string, moduleName?: string) => Promise<void>;
  updateBuildConfig: (partial: Partial<BuildConfig>) => void;
  resetBuildConfig: (projectRoot: string) => void;
  loadPreset: (preset: BuildPreset) => void;
  savePreset: (name: string, reviewedConfig?: Partial<BuildConfig>) => void;
  deletePreset: (id: string) => void;
  startAdvancedBuild: () => Promise<void>;
  startBuildAndRun: (projectRoot: string, packageName: string) => void;
  updateBuildStep: (step: BuildStep, status: 'pending' | 'active' | 'done' | 'failed') => void;
  addBuildLog: (line: string) => void;
  setBuildResult: (success: boolean, outputPath?: string) => void;

  systemImages: SystemImage[];
  deviceProfiles: DeviceProfile[];
  isLoadingSystemImages: boolean;
  isLoadingDeviceProfiles: boolean;
  systemImagesError: string | null;
  deviceProfilesError: string | null;
  isLoadingEmulatorData: boolean;
  loadEmulatorData: (target?: 'images' | 'profiles' | 'all') => Promise<void>;
  createAvd: (options: { name: string; systemImage: string; deviceProfile?: string }) => Promise<{ success: boolean; error?: string; created?: boolean }>;
  deleteAvd: (avdName: string) => Promise<{ success: boolean; error?: string }>;
  installSystemImage: (imageId: string) => Promise<{ success: boolean; error?: string }>;
}

export const useAndroidStore = create<AndroidStore>((rawSet, get) => {
  const readOwner = (scope: string | null) => get().emulatorOwnerStates[ownerKey(scope)] ?? emptyEmulatorOwner();
  const patchOwner = (scope: string | null, patch: Partial<EmulatorOwnerState>) => {
    rawSet(state => {
      const key = ownerKey(scope);
      if (!state.emulatorOwnerStates[key]) return {};
      const next = { ...state.emulatorOwnerStates[key], ...patch };
      return { emulatorOwnerStates: { ...state.emulatorOwnerStates, [key]: next },
        ...(state.activeOwnerScope === scope ? patch : {}) };
    });
  };
  const set: typeof rawSet = ((update: any, replace?: boolean) => {
    rawSet((state: AndroidStore) => {
      const patch = typeof update === 'function' ? update(state) : update;
      const scoped: Partial<EmulatorOwnerState> = {};
      for (const key of ['selectedDeviceId', 'previewManuallyStopped', 'emulatorBoot', 'emulatorStopError'] as const) {
        if (key in patch) (scoped as any)[key] = patch[key];
      }
      return Object.keys(scoped).length ? { ...patch, emulatorOwnerStates: { ...state.emulatorOwnerStates,
        [ownerKey(state.activeOwnerScope)]: { ...readOwner(state.activeOwnerScope), ...scoped } } } : patch;
    }, replace as false);
  }) as typeof rawSet;
  return ({
  activeOwnerScope: null,
  emulatorOwnerStates: { legacy: emptyEmulatorOwner() },
  avdOwners: {},
  avdLaunchIds: {},
  setEmulatorOwner: (scope) => {
    if (scope !== null && !validEmulatorOwner(scope)) throw new Error('Invalid emulator workspace.');
    if (get().activeOwnerScope === scope) return;
    const snapshot = readOwner(scope);
    ++androidProjectGeneration;
    get().stopWatchingLayouts();
    rawSet(state => ({ activeOwnerScope: scope, ...snapshot, projectInfo: null, isDetectingProject: false,
      layoutFiles: [], layoutXml: null, selectedLayoutFile: null,
      emulatorOwnerStates: { ...state.emulatorOwnerStates, [ownerKey(scope)]: snapshot } }));
  },
  closeEmulatorOwner: async (scope) => {
    if (!validEmulatorOwner(scope) || closingEmulatorOwners.has(scope)) return false;
    closingEmulatorOwners.add(scope);
    try {
      const pending = pendingEmulatorLaunch;
      if (pending?.scope === scope) {
        await withEmulatorDataTimeout(() => pending.promise, 'Emulator launch', 20_000);
      }
      const stopping = pendingEmulatorStop;
      if (stopping?.scope === scope && !(await stopping.promise).success) return false;
      const names = Object.entries(get().avdOwners).filter(([, owner]) => owner === scope).map(([name]) => name);
      for (const name of names) {
        const launchId = get().avdLaunchIds[name];
        const stillOwned = () => get().avdOwners[name] === scope && get().avdLaunchIds[name] === launchId;
        const readStatus = async (timeoutMs = 2000) => {
          const status = await withEmulatorDataTimeout(
            () => window.spalestudio.androidEmulatorLaunchStatus?.({ avdName: name, launchId: launchId! }) ?? Promise.resolve(undefined),
            'Emulator shutdown verification', timeoutMs,
          );
          if (!stillOwned()) throw new Error('Emulator ownership changed; its window remains open.');
          if (!status || status.avdName !== name || status.launchId !== launchId || !['running', 'exited'].includes(status.state)) {
            throw new Error('The owned emulator launch could not be verified. Its window remains open.');
          }
          return status.state;
        };
        const releaseExited = () => {
          rawSet(state => {
            const avdOwners = { ...state.avdOwners }; const avdLaunchIds = { ...state.avdLaunchIds };
            delete avdOwners[name]; delete avdLaunchIds[name]; return { avdOwners, avdLaunchIds };
          });
        };
        if (launchId) {
          if (await readStatus() === 'exited') { releaseExited(); continue; }
          let devices: unknown;
          try { devices = await withEmulatorDataTimeout(() => window.spalestudio.androidListDevices(), 'Emulator discovery', 2000); }
          catch { devices = get().devices; }
          if (!stillOwned()) throw new Error('Emulator ownership changed; its window remains open.');
          const matches = Array.isArray(devices) ? (devices as AndroidDevice[]).filter(d => d.type === 'emulator' && d.avdName === name) : [];
          const deviceId = matches.length === 1 ? matches[0].id : '';
          const result = await get().stopEmulator({ deviceId, expectedAvdName: name, expectedLaunchId: launchId }, scope);
          if (!result.success) return false;
          continue;
        }
        const devices: unknown = await window.spalestudio.androidListDevices();
        if (!Array.isArray(devices)) throw new Error('Devices could not be verified. The emulator window remains open.');
        const matches = (devices as AndroidDevice[]).filter(d => d.type === 'emulator' && d.avdName === name);
        if (matches.length !== 1) throw new Error(`${name} cannot yet be identified for shutdown. Wait for it to finish starting, then close this window again.`);
        if (!stillOwned()) throw new Error('Emulator ownership changed; its window remains open.');
        const stopped = await get().stopEmulator({ deviceId: matches[0].id, expectedAvdName: name, ...(launchId ? { expectedLaunchId: launchId } : {}) }, scope);
        if (!stopped.success) return false;
      }
      nextBootGeneration(scope);
      rawSet(state => {
        const ownerStates = { ...state.emulatorOwnerStates }; delete ownerStates[ownerKey(scope)];
        return { emulatorOwnerStates: ownerStates,
          ...(state.activeOwnerScope === scope ? { activeOwnerScope: null, ...emptyEmulatorOwner() } : {}) };
      });
      return true;
    } catch (error) {
      patchOwner(scope, { emulatorStopError: error instanceof Error ? error.message : 'The emulator window could not close.' });
      return false;
    } finally { closingEmulatorOwners.delete(scope); }
  },
  toolchain: null,
  isDetectingToolchain: false,

  detectToolchain: async () => {
    set({ isDetectingToolchain: true });
    try {
      const result = await window.spalestudio.androidDetectToolchain();
      set({ toolchain: result, isDetectingToolchain: false });
    } catch (e) {
      console.error('[Android] Toolchain detection failed:', e);
      set({ isDetectingToolchain: false });
    }
  },

  projectInfo: null,
  isDetectingProject: false,

  detectProject: async (projectRoot: string) => {
    const generation = ++androidProjectGeneration;
    const scope = get().activeOwnerScope;
    const current = () => generation === androidProjectGeneration && scope === get().activeOwnerScope;
    set({ isDetectingProject: true });
    try {
      const info = await window.spalestudio.androidDetectProject(projectRoot);
      if (!current()) return;
      set({ projectInfo: info, isDetectingProject: false });

      if (info.isAndroidProject) {
        get().refreshLayoutFiles(projectRoot);
        get().startWatchingLayouts(projectRoot);
      } else {
        get().stopWatchingLayouts();
      }
    } catch (e) {
      console.error('[Android] Project detection failed:', e);
      if (current()) set({ isDetectingProject: false });
    }
  },

  clearProject: () => {
    ++androidProjectGeneration;
    get().stopWatchingLayouts();
    set({ projectInfo: null, layoutFiles: [], layoutXml: null, selectedLayoutFile: null });
  },

  devices: [],
  avds: [],
  selectedDeviceId: null,
  isRefreshingDevices: false,

  avdsError: null,
  refreshDevices: createCoalescedRefresh(async () => {
    set({ isRefreshingDevices: true });
    const [deviceResult, avdResult] = await Promise.allSettled([
      Promise.resolve().then(() => window.spalestudio.androidListDevices()),
      Promise.resolve().then(() => window.spalestudio.androidListAvds()),
    ]);
    if (deviceResult.status === 'fulfilled' && Array.isArray(deviceResult.value)) {
      const devices = deviceResult.value;
      set({ devices });
      for (const [key, snapshot] of Object.entries(get().emulatorOwnerStates)) {
        const scope = key === 'legacy' ? null : key;
        const boot = snapshot.emulatorBoot;
        const waiting = boot && (boot.status === 'starting' || boot.status === 'booting');
        const ready = waiting && devices.find((d: AndroidDevice) => d.avdName === boot.avdName && d.status === 'online' && d.bootCompleted === true);
        if (ready) {
          patchOwner(scope, { emulatorBoot: { ...boot, status: 'ready', deviceId: ready.id, error: undefined }, selectedDeviceId: ready.id });
          if (scope === null) localStorage.setItem('adp_lastDeviceId', ready.id);
        } else if (boot?.status === 'ready' && !devices.some((d: AndroidDevice) => d.avdName === boot.avdName || (d.id === boot.deviceId && !d.avdName))) {
          nextBootGeneration(scope); patchOwner(scope, { emulatorBoot: null, selectedDeviceId: null });
        }
        if (!waiting && !devices.some((d: AndroidDevice) => d.id === snapshot.selectedDeviceId && d.status === 'online')) {
          if (scope === null) {
            const lastId = localStorage.getItem('adp_lastDeviceId');
            const chosen = devices.find((d: AndroidDevice) => d.id === lastId && d.status === 'online')
              ?? devices.find((d: AndroidDevice) => d.status === 'online');
            patchOwner(scope, { selectedDeviceId: chosen?.id ?? null });
          } else patchOwner(scope, { selectedDeviceId: null });
        }
      }
    } else {
      console.error('[Android] Device refresh failed:', deviceResult.status === 'rejected' ? deviceResult.reason : 'Invalid device list.');
    }
    if (avdResult.status === 'fulfilled' && Array.isArray(avdResult.value)) {
      set({ avds: avdResult.value, avdsError: null });
    } else {
      const detail = avdResult.status === 'rejected' ? avdResult.reason : (avdResult.value as unknown as { error?: string })?.error;
      set({ avdsError: detail instanceof Error ? detail.message : typeof detail === 'string' ? detail : 'The emulator list could not be loaded. Try refreshing it.' });
    }
    set({ isRefreshingDevices: false });
  }),

  restartAdb: async () => {
    set({ isRefreshingDevices: true });
    try {
      const devices = await window.spalestudio.androidRestartAdb();
      const avds = await window.spalestudio.androidListAvds();
      if (Array.isArray(devices)) set({ devices });
      await get().refreshDevices({ afterCurrent: true });
      if (Array.isArray(avds)) set({ avds, avdsError: null });
      else set({ avdsError: (avds as unknown as { error?: string })?.error || 'The emulator list could not be loaded. Try refreshing it.' });
      set({ isRefreshingDevices: false });
    } catch (e) {
      console.error('[Android] ADB restart failed:', e);
      set({ isRefreshingDevices: false });
    }
  },

  selectDevice: (id) => {
    const scope = get().activeOwnerScope;
    emulatorSelectionGenerations.set(scope, (emulatorSelectionGenerations.get(scope) ?? 0) + 1);
    const boot = get().emulatorBoot;
    const selected = get().devices.find(d => d.id === id);
    if (boot && (!id || selected?.avdName !== boot.avdName)) {
      nextBootGeneration(get().activeOwnerScope);
      set({ emulatorBoot: null });
    }
    if (id && get().activeOwnerScope === null) localStorage.setItem('adp_lastDeviceId', id);
    set({ selectedDeviceId: id, previewManuallyStopped: false });
  },

  emulatorBoot: null,
  stoppingEmulator: null,
  emulatorStopError: null,
  previewManuallyStopped: false,
  setPreviewManuallyStopped: (stopped) => set({ previewManuallyStopped: stopped }),
  stopEmulator: async (target, ownerScope = get().activeOwnerScope) => {
    if (typeof target?.deviceId !== 'string' || typeof target?.expectedAvdName !== 'string' || !target.expectedAvdName.trim()) {
      const error = 'Refresh Devices to identify this emulator before stopping it.';
      patchOwner(ownerScope, { emulatorStopError: error }); return { success: false, error };
    }
    const refused = (error: string): EmulatorStopResult => { patchOwner(ownerScope, { emulatorStopError: error }); return { success: false, error }; };
    const assigned = get().avdOwners[target.expectedAvdName];
    if (assigned && assigned !== ownerScope) return refused('This emulator belongs to another workspace.');
    const launchId = get().avdLaunchIds[target.expectedAvdName];
    if (target.expectedLaunchId && target.expectedLaunchId !== launchId) return refused('This emulator launch has changed. Refresh Devices.');
    if (pendingEmulatorStop) {
      const pending = pendingEmulatorStop;
      if (pending.scope === ownerScope && pending.deviceId === target.deviceId && pending.avdName === target.expectedAvdName && pending.launchId === launchId) return pending.promise;
      return { success: false, error: 'Another emulator is stopping. Wait for it to finish.' };
    }
    const request = { ...target, ...(launchId ? { expectedLaunchId: launchId } : {}) };
    const ownerGeneration = emulatorSelectionGenerations.get(ownerScope);
    const owner = readOwner(ownerScope);
    const selectedForStop = owner.selectedDeviceId === target.deviceId || owner.emulatorBoot?.avdName === target.expectedAvdName;
    const stillOwned = () => get().avdOwners[target.expectedAvdName] === assigned && get().avdLaunchIds[target.expectedAvdName] === launchId;
    const sameSelection = () => emulatorSelectionGenerations.get(ownerScope) === ownerGeneration;
    const verifyOwner = () => { if (!stillOwned()) throw new Error('Emulator ownership changed; its window remains open.'); };
    const readStatus = async (timeoutMs = 2000) => {
      const status = await withEmulatorDataTimeout(
        () => window.spalestudio.androidEmulatorLaunchStatus?.({ avdName: target.expectedAvdName, launchId: launchId! }) ?? Promise.resolve(undefined),
        'Emulator shutdown verification', timeoutMs,
      );
      verifyOwner();
      if (!status || status.avdName !== target.expectedAvdName || status.launchId !== launchId || !['running', 'exited'].includes(status.state)) {
        throw new Error('The owned emulator launch could not be verified. Its window remains open.');
      }
      return status.state;
    };
    set({ stoppingEmulator: target.deviceId || target.expectedAvdName }); patchOwner(ownerScope, { emulatorStopError: null });
    const operation: Promise<EmulatorStopResult> = Promise.resolve().then(async () => {
      try {
        const alreadyExited = launchId ? await readStatus() === 'exited' : false;
        if (!alreadyExited) {
          const result = await window.spalestudio.androidKillEmulator(request);
          verifyOwner();
          if (!result?.success) {
            const error = typeof result?.error === 'string' ? result.error : 'The emulator could not be stopped. Try again.';
            if (!launchId || !/still stopping/i.test(error)) throw new Error(error);
            const deadline = Date.now() + EMULATOR_STOP_SETTLE_MS;
            for (;;) {
              if (await readStatus(Math.max(1, Math.min(2000, deadline - Date.now()))) === 'exited') break;
              const remaining = deadline - Date.now();
              if (remaining <= 0) throw new Error('Android has not finished shutting down. Its process is still running; check Devices.');
              await new Promise<void>(resolve => setTimeout(resolve, Math.min(250, remaining)));
            }
          }
        }
        verifyOwner();
        rawSet(state => {
          const avdOwners = { ...state.avdOwners }; const avdLaunchIds = { ...state.avdLaunchIds };
          delete avdOwners[target.expectedAvdName]; delete avdLaunchIds[target.expectedAvdName]; return { avdOwners, avdLaunchIds };
        });
        if (selectedForStop && sameSelection()) {
          nextBootGeneration(ownerScope);
          patchOwner(ownerScope, { emulatorBoot: null, selectedDeviceId: null, previewManuallyStopped: true, emulatorStopError: null });
        }
        await get().refreshDevices({ afterCurrent: true }); return { success: true };
      } catch (failure) {
        const error = failure instanceof Error ? failure.message : 'The emulator could not be stopped. Try again.';
        if (stillOwned() && sameSelection()) patchOwner(ownerScope, { emulatorStopError: error });
        return { success: false, error };
      } finally {
        if (pendingEmulatorStop?.promise === operation) {
          pendingEmulatorStop = null;
          set({ stoppingEmulator: null });
        }
      }
    });
    pendingEmulatorStop = { scope: ownerScope, deviceId: target.deviceId, avdName: target.expectedAvdName, launchId, promise: operation };
    return operation;
  },
  reportEmulatorCrash: (avdName, error, launchId) => {
    const currentLaunchId = get().avdLaunchIds[avdName];
    if (currentLaunchId ? launchId !== currentLaunchId : !!launchId) return false;
    let accepted = false;
    for (const [key, snapshot] of Object.entries(get().emulatorOwnerStates)) {
      const boot = snapshot.emulatorBoot; if (boot?.avdName !== avdName || boot.launchId !== currentLaunchId) continue;
      accepted = true;
      const scope = key === 'legacy' ? null : key; nextBootGeneration(scope);
      patchOwner(scope, { emulatorBoot: { ...boot, status: 'failed', error: error || 'The emulator stopped before it was ready.' } });
    }
    return accepted;
  },
  checkEmulatorBoot: async (scope = get().activeOwnerScope) => {
    const boot = readOwner(scope).emulatorBoot; if (!boot) return;
    const generation = nextBootGeneration(scope), startedAt = Date.now();
    const current = () => emulatorBootGenerations.get(scope) === generation && !!get().emulatorOwnerStates[ownerKey(scope)];
    patchOwner(scope, { emulatorBoot: { ...boot, status: 'booting', startedAt, error: undefined } });
    try {
      while (current() && Date.now() - startedAt < 300_000) {
        await get().refreshDevices({ afterCurrent: true });
        if (!current() || readOwner(scope).emulatorBoot?.status === 'ready') return;
        await new Promise(resolve => setTimeout(resolve, 2500));
      }
      if (!current()) return;
      let detail = '';
      try { detail = (await window.spalestudio.androidGetEmulatorLaunchDiagnostics?.(boot.avdName))?.detail?.trim() || ''; } catch { }
      if (!current()) return;
      patchOwner(scope, { emulatorBoot: { ...boot, startedAt, status: 'failed', error: `${boot.avdName} has not finished starting. Check again or open Devices to inspect it.${detail ? '\n' + detail : ''}` } });
    } catch (error) {
      if (current()) patchOwner(scope, { emulatorBoot: { ...boot, startedAt, status: 'failed', error: error instanceof Error ? error.message : 'The emulator could not be checked.' } });
    }
  },
  launchEmulator: async (avdName: string) => {
    const scope = get().activeOwnerScope;
    if (get().stoppingEmulator || pendingEmulatorLaunch) return { success: false, error: 'Wait for the current emulator operation to finish.' };
    if (scope && closingEmulatorOwners.has(scope)) return { success: false, error: 'This emulator window is closing.' };
    if (get().avdOwners[avdName] && get().avdOwners[avdName] !== scope) return { success: false, error: 'This emulator belongs to another workspace.' };
    const generation = nextBootGeneration(scope);
    const boot: EmulatorBootState = { avdName, status: 'starting', startedAt: Date.now() };
    patchOwner(scope, { emulatorBoot: boot, previewManuallyStopped: false, emulatorStopError: null });
    const run = (async () => {
      try {
        const devices: unknown = await window.spalestudio.androidListDevices();
        if (!Array.isArray(devices)) throw new Error('Devices could not be verified before starting the emulator.');
        if ((devices as AndroidDevice[]).some(d => d.type === 'emulator' && d.avdName === avdName)) throw new Error('This emulator is already running. Select it in Devices instead.');
        const result = await window.spalestudio.androidLaunchEmulator(avdName, { headless: true });
        const launchId = typeof result.launchId === 'string' && result.launchId.trim() ? result.launchId : undefined;
        if (result.success) rawSet(state => {
          const avdLaunchIds = { ...state.avdLaunchIds }; if (launchId) avdLaunchIds[avdName] = launchId; else delete avdLaunchIds[avdName];
          return { ...(scope ? { avdOwners: { ...state.avdOwners, [avdName]: scope } } : {}), avdLaunchIds };
        });
        const witnessedBoot = launchId ? { ...boot, launchId } : boot;
        if (generation !== emulatorBootGenerations.get(scope)) return { success: false, error: 'This emulator launch is no longer selected.' };
        if (!result.success) patchOwner(scope, { emulatorBoot: { ...boot, status: 'failed', error: result.error || 'The emulator could not start.' } });
        else { patchOwner(scope, { emulatorBoot: witnessedBoot }); void get().checkEmulatorBoot(scope); }
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The emulator could not start.';
        if (generation === emulatorBootGenerations.get(scope)) patchOwner(scope, { emulatorBoot: { ...boot, status: 'failed', error: message } });
        return { success: false, error: message };
      }
    })();
    pendingEmulatorLaunch = { scope, promise: run };
    try { return await run; } finally { if (pendingEmulatorLaunch?.promise === run) pendingEmulatorLaunch = null; }
  },

  isBuildRunning: false,
  lastBuildStatus: 'idle',
  lastApkPath: null,
  buildVariant: (localStorage.getItem('adp_buildVariant') as 'debug' | 'release') || 'debug',
  lastBuildTimestamp: null,

  setBuildRunning: (running) => set({ isBuildRunning: running, lastBuildStatus: running ? 'building' : get().lastBuildStatus }),
  setBuildStatus: (status) => {
    const update: any = { lastBuildStatus: status, isBuildRunning: status === 'building' };
    if (status === 'success' || status === 'failed') update.lastBuildTimestamp = Date.now();
    set(update);
  },
  setBuildVariant: (variant) => {
    localStorage.setItem('adp_buildVariant', variant);
    set({ buildVariant: variant });
  },

  findApk: async (projectRoot: string) => {
    const apkPath = await window.spalestudio.androidFindApk(projectRoot);
    set({ lastApkPath: apkPath });
  },

  selectedLayoutFile: null,
  layoutXml: null,
  layoutFiles: [],
  isWatchingLayouts: false,

  selectLayoutFile: (filePath) => {
    set({ selectedLayoutFile: filePath });
    if (filePath) get().loadLayoutXml(filePath);
  },

  loadLayoutXml: async (filePath: string) => {
    const generation = androidProjectGeneration;
    try {
      const xml = await window.spalestudio.androidReadLayoutXml(filePath);
      if (generation !== androidProjectGeneration || get().selectedLayoutFile !== filePath) return;
      set({ layoutXml: xml, selectedLayoutFile: filePath });
    } catch (e) {
      console.error('[Android] Failed to load layout XML:', e);
    }
  },

  refreshLayoutFiles: async (projectRoot: string) => {
    const generation = androidProjectGeneration;
    try {
      const files = await window.spalestudio.androidListLayoutFiles(projectRoot);
      if (generation !== androidProjectGeneration) return;
      set({ layoutFiles: files });
      if (files.length > 0 && !get().selectedLayoutFile) {
        get().selectLayoutFile(files[0]);
      }
    } catch (e) {
      console.error('[Android] Failed to list layouts:', e);
    }
  },

  startWatchingLayouts: (projectRoot: string) => {
    if (get().isWatchingLayouts) return;

    const cleanup = window.spalestudio.onAndroidLayoutFileChanged((evt) => {
      const { selectedLayoutFile } = get();

      if (evt.type === 'remove' && evt.filePath === selectedLayoutFile) {
        get().refreshLayoutFiles(projectRoot);
        return;
      }

      if (evt.isLayout && (evt.type === 'add' || evt.type === 'remove')) {
        get().refreshLayoutFiles(projectRoot);
      }

      if (selectedLayoutFile) {
        get().loadLayoutXml(selectedLayoutFile);
      }
    });

    window.spalestudio.androidWatchLayoutDir(projectRoot);
    set({ isWatchingLayouts: true });

    (window as any).__layoutWatcherCleanup = cleanup;
  },

  stopWatchingLayouts: () => {
    if (!(window as any).__layoutWatcherCleanup) return;
    (window as any).__layoutWatcherCleanup();
    (window as any).__layoutWatcherCleanup = null;
    window.spalestudio.androidUnwatchLayoutDir();
    set({ isWatchingLayouts: false });
  },

  getBuildCommand: async (projectRoot, variant) => {
    return window.spalestudio.androidGetBuildCommand(projectRoot, variant);
  },

  getRunCommand: async (projectRoot, deviceId, packageName) => {
    return window.spalestudio.androidGetRunCommand(projectRoot, deviceId, packageName);
  },

  getCleanCommand: async (projectRoot) => {
    return window.spalestudio.androidGetCleanCommand(projectRoot);
  },

  createProject: async (options) => {
    return window.spalestudio.androidCreateProject(options);
  },

  systemImages: [],
  deviceProfiles: [],
  isLoadingSystemImages: false,
  isLoadingDeviceProfiles: false,
  systemImagesError: null,
  deviceProfilesError: null,
  isLoadingEmulatorData: false,

  loadEmulatorData: async (target = 'all') => {
    const loadImages = async () => {
      const generation = ++systemImagesGeneration;
      set({ isLoadingSystemImages: true, systemImagesError: null, isLoadingEmulatorData: true });
      try {
        const images: unknown = await withEmulatorDataTimeout(
          () => window.spalestudio.androidListSystemImages(), 'System image loading', 90_000,
        );
        if (images && typeof images === 'object' && 'error' in images && typeof images.error === 'string') {
          throw new Error(images.error);
        }
        if (!Array.isArray(images)) throw new Error('Invalid system image catalogue returned by Android SDK.');
        if (generation === systemImagesGeneration) set({ systemImages: images.map(normalizeSystemImage) });
      } catch (error) {
        console.error('[Android] Failed to load system images:', error);
        if (generation === systemImagesGeneration) set({ systemImagesError: error instanceof Error ? error.message : String(error) });
      } finally {
        if (generation === systemImagesGeneration) {
          set({ isLoadingSystemImages: false, isLoadingEmulatorData: get().isLoadingDeviceProfiles });
        }
      }
    };
    const loadProfiles = async () => {
      const generation = ++deviceProfilesGeneration;
      set({ isLoadingDeviceProfiles: true, deviceProfilesError: null, isLoadingEmulatorData: true });
      try {
        const profiles = await withEmulatorDataTimeout(
          () => window.spalestudio.androidListDeviceProfiles(), 'Device profile loading', 30_000,
        );
        if (!Array.isArray(profiles)) throw new Error('Invalid device profile catalogue returned by Android SDK.');
        if (generation === deviceProfilesGeneration) set({ deviceProfiles: profiles });
      } catch (error) {
        console.error('[Android] Failed to load device profiles:', error);
        if (generation === deviceProfilesGeneration) set({ deviceProfilesError: error instanceof Error ? error.message : String(error) });
      } finally {
        if (generation === deviceProfilesGeneration) {
          set({ isLoadingDeviceProfiles: false, isLoadingEmulatorData: get().isLoadingSystemImages });
        }
      }
    };
    await Promise.all([
      ...(target !== 'profiles' ? [loadImages()] : []),
      ...(target !== 'images' ? [loadProfiles()] : []),
    ]);
  },

  createAvd: async (options) => {
    const result = await window.spalestudio.androidCreateAvd(options) as { success: boolean; error?: string; created?: boolean };
    if (result.success || result.created) {
      await get().refreshDevices({ afterCurrent: true });
      if (result.success && (get().avdsError || !get().avds.some(avd => avd.name === options.name))) {
        return { success: false, created: true, error: get().avdsError || 'Creation finished, but the emulator is not visible in the device list. Refresh the list before trying to create it again.' };
      }
    }
    return result;
  },

  deleteAvd: async (avdName: string) => {
    const result = await window.spalestudio.androidDeleteAvd(avdName);
    if (result.success) {
      get().refreshDevices();
    }
    return result;
  },

  installSystemImage: async (imageId: string) => {
    const result = await window.spalestudio.androidInstallSystemImage(imageId);
    if (result.success) {
      get().loadEmulatorData();
    }
    return result;
  },


  modules: [],
  buildVariants: [],
  buildConfig: getDefaultBuildConfig(''),
  buildProgress: {
    isRunning: false,
    status: 'idle',
    currentStep: 'preparing',
    steps: DEFAULT_BUILD_STEPS(),
    logs: [],
    startTime: null,
    endTime: null,
    outputPath: null,
    finalOutputPath: null,
    config: null,
    terminalId: null,
  },
  buildPresets: loadPresets(),
  showBuildModal: false,
  showBuildProgress: false,
  showDevicePicker: false,
  devicePickerCallback: null,

  setShowBuildModal: (show) => set({ showBuildModal: show }),
  setShowBuildProgress: (show) => set({ showBuildProgress: show }),
  setShowDevicePicker: (show, callback) => set({ showDevicePicker: show, devicePickerCallback: callback || null }),

  detectModules: async (projectRoot: string) => {
    try {
      const modules = await window.spalestudio.androidDetectModules(projectRoot);
      set({ modules: modules || [] });
      const appMod = modules?.find((m: ModuleInfo) => m.isApp);
      if (appMod) {
        get().updateBuildConfig({ module: appMod.name });
      }
    } catch (e) {
      console.error('[Android] Module detection failed:', e);
    }
  },

  detectBuildVariants: async (projectRoot: string, moduleName?: string) => {
    try {
      const variants = await window.spalestudio.androidDetectBuildVariants(projectRoot, moduleName);
      set({ buildVariants: variants || [] });
    } catch (e) {
      console.error('[Android] Variant detection failed:', e);
    }
  },

  updateBuildConfig: (partial) => {
    const current = get().buildConfig;
    set({ buildConfig: { ...current, ...partial } });
  },

  resetBuildConfig: (projectRoot: string) => {
    const last = loadLastBuildConfig();
    if (last) {
      set({ buildConfig: { ...getDefaultBuildConfig(last.projectRoot || projectRoot), ...last } });
    } else {
      set({ buildConfig: getDefaultBuildConfig(projectRoot) });
    }
  },

  loadPreset: (preset) => {
    const current = get().buildConfig;
    set({ buildConfig: { ...current, ...preset.config } });
  },

  savePreset: (name, reviewedConfig) => {
    const config = reviewedConfig ?? get().buildConfig;
    const presets = [...get().buildPresets];
    const id = `preset_${Date.now()}`;
    presets.push({ id, name, config: { ...config, keystorePassword: undefined, keyPassword: undefined } });
    set({ buildPresets: presets });
    savePresets(presets);
  },

  deletePreset: (id) => {
    const presets = get().buildPresets.filter(p => p.id !== id);
    set({ buildPresets: presets });
    savePresets(presets);
  },

  startAdvancedBuild: async () => {
    const config = get().buildConfig;

    let validation: any;
    try {
      validation = await window.spalestudio.androidValidateBuildConfig(config);
    } catch (e: any) {
      console.error('[Android] Build validation threw:', e);
      nativeNotifyUnlessMuted('Build Error', `Validation failed: ${e.message || 'Unknown error'}`);
      return;
    }
    if (!validation.valid) {
      const errMsg = (validation.errors || []).join(', ') || 'Unknown validation error';
      console.error('[Android] Build validation failed:', errMsg);
      nativeNotifyUnlessMuted('Build Error', `Config invalid: ${errMsg}`);
      return;
    }

    saveLastBuildConfig(config);

    const cmd = await window.spalestudio.androidGetAdvancedBuildCommand(config);

    const steps = DEFAULT_BUILD_STEPS();
    if (!config.cleanBefore) {
      steps[1].status = 'done';
    }

    set({
      showBuildModal: false,
      showBuildProgress: true,
      buildProgress: {
        isRunning: true,
        status: 'building',
        currentStep: 'preparing',
        steps,
        logs: [],
        startTime: Date.now(),
        endTime: null,
        outputPath: null,
        finalOutputPath: null,
        config,
        terminalId: null,
      },
    });

    get().updateBuildStep('preparing', 'active');

    try {
      const session = await window.spalestudio.terminalCreate({
        cwd: config.projectRoot,
        name: `▶ Build ${config.module}:${config.buildVariant} (${config.outputType.toUpperCase()})`,
      });

      const { useTerminalStore } = await import('./terminal-store');
      useTerminalStore.getState().addSession(session, true);

      set(state => ({
        buildProgress: { ...state.buildProgress, terminalId: session.id },
      }));

      let buildFinished = false;
      let hasAutoRetried = false;
      let recentOutput = '';
      const dataCleanup = window.spalestudio.onTerminalData((id, data) => {
        if (id !== session.id || buildFinished) return;
        get().addBuildLog(data);

        const lower = data.toLowerCase();
        recentOutput += data;
        if (recentOutput.length > 5000) recentOutput = recentOutput.slice(-3000);

        if (lower.includes('build successful') || lower.includes('build succeeded')) {
          buildFinished = true;
          dataCleanup();
          exitCleanup();
          get().setBuildResult(true);
          return;
        }
        if (lower.includes('build failed') || lower.includes('execution failed') || lower.includes('failure: build failed')) {
          const recentLower = recentOutput.toLowerCase();
          const isRecoverable = recentLower.includes('cannot snapshot') ||
            recentLower.includes('not a regular file') ||
            recentLower.includes('unable to delete directory') ||
            recentLower.includes('failed to delete some children') ||
            recentLower.includes('could not read workspace metadata') ||
            recentLower.includes('metadata.bin') ||
            recentLower.includes('java.io.ioexception') ||
            recentLower.includes('could not resolve all files') && recentLower.includes('transform');

          if (isRecoverable && !hasAutoRetried) {
            hasAutoRetried = true;
            get().addBuildLog('\n⚡ Detected corrupted Gradle cache — auto-fixing and retrying...\n');
            (async () => {
              try {
                const result = await window.spalestudio.androidFixGradleCache(config.projectRoot);
                if (result.cleaned.length > 0) {
                  get().addBuildLog('🧹 ' + result.cleaned.join(', ') + '\n');
                }
                get().addBuildLog('🔄 Retrying build...\n');
                for (const step of get().buildProgress.steps) {
                  get().updateBuildStep(step.step, 'pending');
                }
                get().updateBuildStep('preparing', 'done');
                get().updateBuildStep('resolving', 'active');
                setTimeout(() => {
                  writeTerminal(session.id, cmd + '\r');
                }, 1000);
              } catch (e: any) {
                get().addBuildLog('❌ Auto-fix failed: ' + (e.message || 'Unknown error') + '\n');
                buildFinished = true;
                dataCleanup();
                exitCleanup();
                get().setBuildResult(false);
              }
            })();
            return;
          }

          buildFinished = true;
          dataCleanup();
          exitCleanup();
          get().setBuildResult(false);
          return;
        }

        if (lower.includes('clean') || lower.includes('deleting')) {
          get().updateBuildStep('preparing', 'done');
          get().updateBuildStep('cleaning', 'active');
        } else if (lower.includes('resolv') || lower.includes('download') || lower.includes('configur')) {
          get().updateBuildStep('cleaning', 'done');
          get().updateBuildStep('resolving', 'active');
        } else if (lower.includes('compil') || lower.includes(':compile') || lower.includes('kapt') || lower.includes('kotlin')) {
          get().updateBuildStep('resolving', 'done');
          get().updateBuildStep('compiling', 'active');
        } else if (lower.includes('package') || lower.includes('merge') || lower.includes('assemble') || lower.includes('bundle')) {
          get().updateBuildStep('compiling', 'done');
          get().updateBuildStep('packaging', 'active');
        } else if (lower.includes('sign') || lower.includes('zipalign') || lower.includes('v1sign') || lower.includes('v2sign')) {
          get().updateBuildStep('packaging', 'done');
          get().updateBuildStep('signing', 'active');
        }
      });

      const exitCleanup = window.spalestudio.onTerminalExit((id, code) => {
        if (id !== session.id || buildFinished) return;
        buildFinished = true;
        dataCleanup();
        exitCleanup();

        if (code === 0) {
          get().setBuildResult(true);
        } else {
          get().setBuildResult(false);
        }
      });

      get().updateBuildStep('preparing', 'done');
      if (config.cleanBefore) {
        get().updateBuildStep('cleaning', 'active');
      } else {
        get().updateBuildStep('resolving', 'active');
      }

      setTimeout(() => {
        writeTerminal(session.id, cmd + '\r');
      }, 500);

    } catch (e: any) {
      console.error('[Android] Build failed to start:', e);
      get().addBuildLog(`\n❌ Build failed to start: ${e.message || 'Unknown error'}\n`);
      get().setBuildResult(false);
    }
  },

  startBuildAndRun: async (projectRoot, packageName) => {
    const state = get();
    const onlineDevices = state.devices.filter(d => d.status === 'online');

    const doInstallAndRun = async (deviceId: string, apkPath: string) => {
      get().selectDevice(deviceId);
      try {
        const installResult = await window.spalestudio.androidInstallApk(apkPath, deviceId);
        if (installResult.success && packageName) {
          await window.spalestudio.androidLaunchApp(deviceId, packageName);
          nativeNotifyUnlessMuted('App Launched', `${packageName} installed and running on device.`);
        } else {
          nativeNotifyUnlessMuted('Install Failed', installResult.error || 'APK installation failed.');
        }
      } catch (e: any) {
        console.error('[Android] Install & Run failed:', e);
        nativeNotifyUnlessMuted('Install Failed', e.message || 'Unknown error');
      }
    };

    const doBuildAndRun = (deviceId: string) => {
      get().selectDevice(deviceId);
      get().updateBuildConfig({
        projectRoot,
        outputType: 'apk',
        buildVariant: 'debug',
        signingMode: 'debug',
        cleanBefore: false,
        autoInstall: true,
      });
      get().startAdvancedBuild();
    };

    let existingApk: string | null = null;
    try {
      const config = { projectRoot, module: 'app', outputType: 'apk', buildVariant: 'debug' };
      const found = await window.spalestudio.androidFindBuildOutput(config);
      if (found) existingApk = found;
    } catch { }

    if (onlineDevices.length === 0) {
      get().updateBuildConfig({ projectRoot, autoInstall: false });
      get().setShowBuildModal(true);
      return;
    }

    const pickAndRun = (action: (deviceId: string) => void) => {
      if (onlineDevices.length === 1) {
        action(onlineDevices[0].id);
      } else {
        get().setShowDevicePicker(true, (deviceId: string) => {
          action(deviceId);
        });
      }
    };

    if (existingApk) {
      pickAndRun((deviceId) => doInstallAndRun(deviceId, existingApk!));
    } else {
      pickAndRun(doBuildAndRun);
    }
  },

  updateBuildStep: (step, status) => {
    set(state => {
      const steps = state.buildProgress.steps.map(s => {
        if (s.step === step) return { ...s, status };
        return s;
      });
      return {
        buildProgress: {
          ...state.buildProgress,
          steps,
          currentStep: status === 'active' ? step : state.buildProgress.currentStep,
        },
      };
    });
  },

  addBuildLog: (line) => {
    set(state => ({
      buildProgress: {
        ...state.buildProgress,
        logs: [...state.buildProgress.logs.slice(-500), line],
      },
    }));
  },

  setBuildResult: async (success, outputPath) => {
    const { buildProgress } = get();
    const config = buildProgress.config;
    const elapsed = buildProgress.startTime
      ? Math.round((Date.now() - buildProgress.startTime) / 1000)
      : 0;
    const elapsedStr = elapsed >= 60
      ? `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`
      : `${elapsed}s`;

    set(state => {
      const steps = state.buildProgress.steps.map(s => {
        if (s.status === 'active') return { ...s, status: success ? 'done' as const : 'failed' as const };
        if (s.status === 'pending' && success) return { ...s, status: 'done' as const };
        return s;
      });

      return {
        isBuildRunning: false,
        lastBuildStatus: success ? 'success' : 'failed',
        lastBuildTimestamp: Date.now(),
        buildProgress: {
          ...state.buildProgress,
          isRunning: false,
          status: success ? 'success' : 'failed',
          endTime: Date.now(),
          steps,
          currentStep: 'completed',
        },
      };
    });

    const variant = config?.buildVariant || 'debug';
    const outputType = (config?.outputType || 'apk').toUpperCase();
    if (success) {
      nativeNotifyUnlessMuted(
        `Build Successful`,
        `${outputType} (${variant}) built in ${elapsedStr}. Click to open SpaleStudio.`,
      );
    } else {
      nativeNotifyUnlessMuted(
        `Build Failed`,
        `${outputType} (${variant}) failed after ${elapsedStr}. Click to see errors.`,
      );
      const { useNotificationStore } = await import('./notification-store');
      useNotificationStore.getState().notify({
        title: 'Build Failed',
        body: `${outputType} (${variant}) — ${elapsedStr}`,
        type: 'build-failed',
      });
    }

    if (success && config) {
      try {
        const output = await window.spalestudio.androidFindBuildOutput(config);
        let finalPath = output;

        if (output && config.outputDir) {
          const copyResult = await window.spalestudio.androidCopyBuildOutput(
            output,
            config.outputDir,
            config.renameOutput ? config.outputNameTemplate : undefined,
            config,
          );
          if (copyResult.success && copyResult.path) {
            finalPath = copyResult.path;
          }
        }

        set(state => ({
          buildProgress: {
            ...state.buildProgress,
            outputPath: output,
            finalOutputPath: finalPath || output,
          },
          lastApkPath: finalPath || output,
        }));

        const { useNotificationStore } = await import('./notification-store');
        useNotificationStore.getState().notify({
          title: 'Build Successful',
          body: `${outputType} (${variant}) — ${elapsedStr}`,
          type: 'build-complete',
          apkPath: finalPath || output || undefined,
          actionLabel: config.outputType === 'apk' ? 'Install on Device' : 'Open Folder',
        });

        if (config.autoInstall && finalPath && config.outputType === 'apk') {
          const deviceId = get().selectedDeviceId;
          if (deviceId) {
            const installResult = await window.spalestudio.androidInstallApk(finalPath, deviceId);
            if (installResult.success) {
              const pkgName = get().projectInfo?.packageName;
              if (pkgName) {
                await window.spalestudio.androidLaunchApp(deviceId, pkgName);
              }
            }
          }
        }

        if (config.openFolderAfterBuild && finalPath) {
          const dir = finalPath.replace(/[/\\][^/\\]+$/, '');
          await window.spalestudio.androidRevealInExplorer(dir);
        }
      } catch (e) {
        console.error('[Android] Post-build actions failed:', e);
      }
    }
  },
});
});
