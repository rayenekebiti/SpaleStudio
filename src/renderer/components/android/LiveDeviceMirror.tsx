import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Smartphone, Play, Square, Loader, ChevronLeft, Home, Layers, Volume2, Power, MousePointer, Keyboard, Activity, Settings, Maximize2, Minimize2 } from 'lucide-react';
import { useAndroidStore } from '../../stores/android-store';
import { observeResizeFrame } from '../../lib/observe-resize-frame';
import { devicePoint, TouchQueue, mirrorRenderer } from '../../lib/android/mirror-runtime';
const KEYS: Record<string, number> = { Backspace: 67, Delete: 112, Enter: 66, Tab: 61, Escape: 111, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22, ' ': 62 };
interface Props {
    deviceId: string | null;
    zoom: number;
    setZoom: (fn: (z: number) => number) => void;
    darkMode: boolean;
}
const presetSize = { low: 480, balanced: 720, high: 1080 };
type Quality = keyof typeof presetSize;
const LiveDeviceMirrorContent: React.FC<Props> = ({ deviceId }) => {
    const device = useAndroidStore(s => s.devices.find(d => d.id === deviceId));
    const stopping = useAndroidStore(s => !!deviceId && s.stoppingEmulator === deviceId);
    const previewManuallyStopped = useAndroidStore(s => s.previewManuallyStopped);
    const activeDevice = useRef(deviceId);
    const mounted = useRef(true);
    activeDevice.current = deviceId;
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const [running, setRunning] = useState(false), [starting, setStarting] = useState(false), [visible, setVisible] = useState(!document.hidden);
    const [error, setError] = useState<string | null>(null), [provider, setProvider] = useState(''), [fallback, setFallback] = useState(false);
    const [touchEnabled, setTouchEnabled] = useState(true), [keyboard, setKeyboard] = useState(false), [fullscreen, setFullscreen] = useState(false);
    const [showSettings, setShowSettings] = useState(false), [showStats, setShowStats] = useState(false);
    const [quality, setQuality] = useState<Quality>(() => { const q = localStorage.getItem('ldm_quality'); return q === 'low' || q === 'high' ? q : 'balanced'; });
    const [fps, setFps] = useState(() => localStorage.getItem('ldm_fpsPreset') === '60' ? 60 : 30);
    const [stats, setStats] = useState({ fps: 0, dropped: 0, frames: 0, latency: 0, bitrate: 0 });
    const [debug, setDebug] = useState(false), [debugInfo, setDebugInfo] = useState<unknown>(null);
    const rootRef = useRef<HTMLDivElement>(null), viewportRef = useRef<HTMLDivElement>(null), canvasRef = useRef<HTMLCanvasElement>(null);
    const naturalRef = useRef({ w: 0, h: 0 }), sizeRef = useRef({ width: 0, height: 0 }), pointerRef = useRef<number | null>(null);
    const rendererRef = useRef<ReturnType<typeof mirrorRenderer> | null>(null), touchRef = useRef<TouchQueue | null>(null);
    const wheelGeneration = useRef(0);
    const fault = useCallback((code: string) => { void window.spalestudio.androidPreviewFault(code).catch(() => { }); }, []);
    useEffect(() => { localStorage.setItem('ldm_quality', quality); localStorage.setItem('ldm_fpsPreset', String(fps)); }, [quality, fps]);
    useEffect(() => { const ready = !!deviceId && device?.status === 'online' && !previewManuallyStopped; setRunning(ready); setStarting(ready); setFallback(false); setError(null); }, [deviceId, device?.status, previewManuallyStopped]);
    useEffect(() => {
        let intersects = true;
        const update = () => setVisible(!document.hidden && intersects);
        document.addEventListener('visibilitychange', update);
        const observer = new IntersectionObserver(entries => { intersects = entries[0]?.isIntersecting ?? true; update(); });
        if (rootRef.current)
            observer.observe(rootRef.current);
        return () => { observer.disconnect(); document.removeEventListener('visibilitychange', update); };
    }, []);
    const scale = useCallback(() => {
        const canvas = canvasRef.current, view = viewportRef.current, { w, h } = naturalRef.current;
        if (!canvas || !view || !w || !h)
            return;
        const r = view.getBoundingClientRect(), fit = Math.min(Math.max(1, r.width - 48) / w, Math.max(1, r.height - 48) / h);
        const width = Math.round(w * fit) + 'px', height = Math.round(h * fit) + 'px';
        if (canvas.style.width !== width) canvas.style.width = width;
        if (canvas.style.height !== height) canvas.style.height = height;
    }, []);
    useEffect(() => {
        const viewport = viewportRef.current;
        if (!viewport) return;
        const stopObserving = observeResizeFrame(viewport, scale);
        scale();
        return stopObserving;
    }, [scale, fullscreen, running]);
    useEffect(() => {
        if (!running || !visible || !deviceId || !canvasRef.current)
            return;
        const sessionId = crypto.randomUUID();
        let cancelled = false, received = false;
        let reportedSize: Awaited<ReturnType<typeof window.spalestudio.androidGetDeviceScreenSize>> = null;
        const setInputSize = (transport: string) => {
            if (!reportedSize) return;
            const physical = transport === 'emulator'
                && Number.isSafeInteger(reportedSize.physicalWidth) && reportedSize.physicalWidth! > 0
                && Number.isSafeInteger(reportedSize.physicalHeight) && reportedSize.physicalHeight! > 0;
            sizeRef.current = physical
                ? { width: reportedSize.physicalWidth!, height: reportedSize.physicalHeight! }
                : { width: reportedSize.width, height: reportedSize.height };
        };
        setStarting(true);
        setError(null);
        setStats({ fps: 0, dropped: 0, frames: 0, latency: 0, bitrate: 0 });
        naturalRef.current = { w: 0, h: 0 };
        sizeRef.current = { width: 0, height: 0 };
        const queue = new TouchQueue((phase, p) => window.spalestudio.androidDeviceTouch(deviceId, phase, p.x, p.y), () => fault('touch-failed'));
        touchRef.current = queue;
        const renderer = mirrorRenderer(canvasRef.current, (w, h) => {
            const previous = naturalRef.current;
            if (previous.w && ((previous.w > previous.h) !== (w > h))) {
                ++wheelGeneration.current;
                touchRef.current?.end();
                pointerRef.current = null;
            }
            naturalRef.current = { w, h }; scale();
        }, meta => {
            if (cancelled)
                return;
            received = true;
            setInputSize(meta.provider);
            setStarting(false);
            setProvider(p => p === meta.provider ? p : meta.provider);
        }, () => { if (cancelled)
            return; fault('decode-error'); if (!fallback)
            setFallback(true);
        else {
            setError('Android image could not be decoded. Restart preview.');
            setStarting(false);
        } });
        rendererRef.current = renderer;
        const unsubscribe = window.spalestudio.onAndroidStreamFrame((bytes, meta) => { if (!cancelled && (!meta.sessionId || meta.sessionId === sessionId))
            renderer.frame(bytes, meta); });
        const offState = window.spalestudio.onAndroidStreamState((state) => { if (!cancelled && state === 'error') {
            setError('Android preview disconnected. Restart preview.');
            setStarting(false);
        } });
        const timer = setTimeout(() => { if (!cancelled && !received) {
            fault('preview-timeout');
            setError('No Android image received. Restart preview.');
            setStarting(false);
        } }, 15000);
        void (async () => {
            try {
                const size = await window.spalestudio.androidGetDeviceScreenSize(deviceId);
                if (cancelled)
                    return;
                reportedSize = size;
                setInputSize('');
                const result = await window.spalestudio.androidStartStreamMirror(deviceId, { sessionId, maxFps: fps, maxSize: presetSize[quality], bitrate: quality === 'low' ? 4000000 : quality === 'high' ? 12000000 : 8000000, quality, lowLatency: true, forceScreenshot: fallback });
                if (cancelled) {
                    await window.spalestudio.androidStopStreamMirror(sessionId);
                    return;
                }
                if (!result?.success) {
                    fault('capture-failed');
                    setError(result?.error || 'Could not start Android preview.');
                    setStarting(false);
                }
                else if (!received) {
                    setInputSize(result.provider || '');
                    setProvider(result.provider || '');
                }
            }
            catch {
                if (!cancelled) {
                    fault('capture-failed');
                    setError('Could not connect to Android.');
                    setStarting(false);
                }
            }
        })();
        return () => {
            cancelled = true;
            clearTimeout(timer);
            unsubscribe();
            offState();
            renderer.close();
            rendererRef.current = null;
            if (touchRef.current === queue)
                touchRef.current = null;
            pointerRef.current = null;
            ++wheelGeneration.current;
            void queue.close().finally(() => window.spalestudio.androidStopStreamMirror(sessionId)).catch(() => { });
        };
    }, [running, visible, deviceId, fallback, scale, fault, quality, fps]);
    useEffect(() => {
        if (!running || !visible)
            return;
        const timer = setInterval(() => {
            const c = rendererRef.current?.take();
            if (!c)
                return;
            setStats(s => ({ fps: c.rendered, dropped: s.dropped + c.dropped, frames: s.frames + c.rendered, latency: c.captureSamples ? Math.round(c.captureMs / c.captureSamples) : 0, bitrate: c.bytes * 8 }));
        }, 1000);
        return () => clearInterval(timer);
    }, [running, visible]);
    const point = useCallback((x: number, y: number) => {
        const c = canvasRef.current, f = naturalRef.current;
        if (!c)
            return null;
        const s = sizeRef.current.width ? sizeRef.current : { width: f.w, height: f.h };
        return devicePoint(x, y, c.getBoundingClientRect(), s, f);
    }, []);
    const release = useCallback(() => { ++wheelGeneration.current; touchRef.current?.end(); pointerRef.current = null; }, []);
    useEffect(() => { window.addEventListener('blur', release); return () => window.removeEventListener('blur', release); }, [release]);
    useEffect(() => { if (!touchEnabled)
        release(); }, [touchEnabled, release]);
    const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!touchEnabled || starting || pointerRef.current !== null || !deviceId)
            return;
        if (e.button === 1 || e.button === 2) {
            e.preventDefault();
            void window.spalestudio.androidDeviceKeyEvent(deviceId, e.button === 2 ? 4 : 3);
            return;
        }
        const p = point(e.clientX, e.clientY);
        if (e.button !== 0 || !p) return;
        release();
        if (!touchRef.current?.start(p))
            return;
        e.preventDefault();
        pointerRef.current = e.pointerId;
        e.currentTarget.focus();
        try {
            e.currentTarget.setPointerCapture(e.pointerId);
        }
        catch { }
    };
    const move = (e: React.PointerEvent<HTMLCanvasElement>) => { if (pointerRef.current !== e.pointerId)
        return; const p = point(e.clientX, e.clientY); if (p)
        touchRef.current?.move(p); };
    const up = (e: React.PointerEvent<HTMLCanvasElement>) => { if (pointerRef.current !== e.pointerId)
        return; touchRef.current?.end(point(e.clientX, e.clientY) || undefined); pointerRef.current = null; try {
        e.currentTarget.releasePointerCapture(e.pointerId);
    }
    catch { } };
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !running)
            return;
        let busy = false, cancelled = false, pending = 0;
        let anchor: { x: number; y: number } | null = null;
        const wheel = (e: WheelEvent) => {
            if (!touchEnabled || starting || pointerRef.current !== null || !e.deltaY) return;
            const p = point(e.clientX, e.clientY), q = touchRef.current;
            if (!p || !q) return;
            e.preventDefault();
            const rect = canvas.getBoundingClientRect(), f = naturalRef.current, s = sizeRef.current;
            let h = s.height || f.h;
            if (s.width && ((s.width > s.height) !== (f.w > f.h))) h = s.width;
            const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1);
            pending = Math.max(-h * 2, Math.min(h * 2, pending + pixels * h / rect.height));
            anchor = p;
            if (busy || Math.abs(pending) < 1) return;
            busy = true;
            const generation = ++wheelGeneration.current;
            void (async () => {
                try {
                    while (!cancelled && generation === wheelGeneration.current && Math.abs(pending) >= 1 && anchor) {
                        const distance = Math.max(-h * .6, Math.min(h * .6, pending));
                        pending -= distance;
                        const origin = anchor;
                        const start = { x: origin.x, y: Math.max(0, Math.min(h - 1, Math.round(origin.y + distance / 2))) };
                        if (!q.start(start)) break;
                        try {
                            for (let n = 1; n <= 5 && !cancelled && generation === wheelGeneration.current; n++) {
                                await new Promise(resolve => setTimeout(resolve, 16));
                                if (!cancelled && generation === wheelGeneration.current) q.move({ x: origin.x, y: Math.max(0, Math.min(h - 1, Math.round(start.y - distance * n / 5))) });
                            }
                        } finally {
                            if (generation === wheelGeneration.current) q.end();
                        }
                    }
                } finally { pending = 0; busy = false; }
            })();
        };
        canvas.addEventListener('wheel', wheel, { passive: false });
        return () => { cancelled = true; pending = 0; ++wheelGeneration.current; touchRef.current?.end(); canvas.removeEventListener('wheel', wheel); };
    }, [running, visible, touchEnabled, starting, point]);
    useEffect(() => {
        if (!import.meta.env.DEV || !debug)
            return;
        const timer = setInterval(() => { void window.spalestudio.androidDebug({}).then(setDebugInfo).catch(() => { }); }, 2000);
        return () => clearInterval(timer);
    }, [debug]);
    useEffect(() => () => { if (import.meta.env.DEV)
        void window.spalestudio.androidDebug({ enabled: false }).catch(() => { }); }, []);
    const key = (code: number) => { if (deviceId)
        void window.spalestudio.androidDeviceKeyEvent(deviceId, code); };
    const stopPreview = async () => {
        if (stopping) return;
        useAndroidStore.getState().setPreviewManuallyStopped(true);
        release();
        setRunning(false);
        setStarting(false);
        setError(null);
        if (device?.type !== 'emulator' || !deviceId) return;
        const owner = deviceId;
        const result = await useAndroidStore.getState().stopEmulator({ deviceId: owner, expectedAvdName: device.avdName || '' });
        if (!result.success && mounted.current && activeDevice.current === owner) {
            setError(result.error || 'Could not stop the emulator.');
        }
    };
    const restart = () => { useAndroidStore.getState().setPreviewManuallyStopped(false); setFallback(false); setRunning(true); setStarting(true); setError(null); };
    const full = () => { const next = !fullscreen; setFullscreen(next); if (next)
        void rootRef.current?.requestFullscreen?.().catch(() => { });
    else if (document.fullscreenElement)
        void document.exitFullscreen().catch(() => { }); };
    useEffect(() => { const change = () => { if (!document.fullscreenElement)
        setFullscreen(false); }; document.addEventListener('fullscreenchange', change); return () => document.removeEventListener('fullscreenchange', change); }, []);
    const online = !!deviceId && device?.status === 'online';
    return <div className={'ldm-root ' + (fullscreen ? 'ldm-fullscreen' : '')} ref={rootRef}>
  <div className="ldm-header"><div className="ldm-header-left">
   {running ? <button className="ldm-btn-stop" onClick={() => void stopPreview()} disabled={stopping} aria-label={device?.type === 'emulator' ? 'Stop preview and emulator' : 'Stop preview'}><Square size={12}/>Stop</button> : <button className="ldm-btn-start" disabled={!online || stopping} onClick={restart}><Play size={14}/>{stopping ? 'Stopping emulator' : 'Start Preview'}</button>}
   {running && <div className="ldm-status"><span className="ldm-status-dot"/><span className="ldm-status-label">{starting ? 'Connecting' : 'LIVE'}</span><span className="ldm-status-fps">{stats.fps} fps</span><span className="ldm-status-provider">{provider === 'emulator' ? 'Android Emulator' : provider === 'screenrecord' ? 'H.264' : 'Compatibility'}</span></div>}
  </div><div className="ldm-header-right">
    {device?.type === 'emulator' && online && (
      <button className="ldm-icon-btn" title="Shut down Android emulator" aria-label="Shut down Android emulator"
        disabled={stopping} onClick={() => void stopPreview()}>
        <Power size={14}/>
      </button>
    )}
    <button className={'ldm-icon-btn ' + (touchEnabled ? 'active' : '')} title="Touch input" aria-label="Touch input" aria-pressed={touchEnabled} onClick={() => setTouchEnabled(!touchEnabled)}><MousePointer size={14}/></button>
    <button className={'ldm-icon-btn ' + (keyboard ? 'active' : '')} title="Keyboard capture" aria-label="Keyboard capture" aria-pressed={keyboard} onClick={() => { setKeyboard(!keyboard); canvasRef.current?.focus(); }}><Keyboard size={14}/></button>
    <button className={'ldm-icon-btn ' + (showStats ? 'active' : '')} title="Stream statistics" aria-label="Stream statistics" onClick={() => setShowStats(!showStats)}><Activity size={14}/></button>
    <button className="ldm-icon-btn" title="Quality settings" aria-label="Quality settings" onClick={() => setShowSettings(!showSettings)}><Settings size={14}/></button>
    <button className="ldm-icon-btn" title="Fullscreen" aria-label="Fullscreen" onClick={full}>{fullscreen ? <Minimize2 size={14}/> : <Maximize2 size={14}/>}</button>
  </div></div>
  {showSettings && <div className="ldm-settings-panel">
   <div className="ldm-settings-section"><label className="ldm-settings-label">Quality</label><div className="ldm-quality-presets">{(['low', 'balanced', 'high'] as const).map(q => <button key={q} className={'ldm-quality-btn ' + (quality === q ? 'active' : '')} onClick={() => setQuality(q)}><span className="ldm-quality-name">{q[0].toUpperCase() + q.slice(1)}</span><span className="ldm-quality-desc">{presetSize[q]}p</span></button>)}</div></div>
   <div className="ldm-settings-section"><label className="ldm-settings-label">Maximum frame rate</label><div className="ldm-fps-selector">{[30, 60].map(n => <button key={n} className={'ldm-fps-opt ' + (fps === n ? 'active' : '')} onClick={() => setFps(n)}>{n} fps</button>)}</div></div>
   {running && <div className="ldm-settings-note">Changes apply to the active preview.</div>}
   {import.meta.env.DEV && <div className="ldm-settings-section"><button className="ldm-btn-start" aria-label="Developer diagnostics" aria-pressed={debug} onClick={() => void window.spalestudio.androidDebug({ enabled: !debug }).then(r => { setDebug(r?.enabled === true); setDebugInfo(r); })}>Developer diagnostics</button>{debug && <pre style={{ maxHeight: 160, overflow: 'auto', fontSize: 11 }}>{JSON.stringify(debugInfo, null, 2)}</pre>}</div>}
  </div>}
  <div className="ldm-viewport" ref={viewportRef}>
   {running ? <div className="ldm-device-frame"><canvas ref={canvasRef} className={'ldm-display ' + (touchEnabled ? 'interactive' : '')} style={{ touchAction: 'none' }} tabIndex={0} aria-label="Android emulator screen" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={release} onLostPointerCapture={release} onContextMenu={e => e.preventDefault()} onKeyDown={e => { if (!keyboard || !deviceId)
        return; e.preventDefault(); e.stopPropagation(); if (KEYS[e.key] !== undefined)
        key(KEYS[e.key]);
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey)
        void window.spalestudio.androidDeviceInputText(deviceId, e.key); }}/></div> : <div className="ldm-idle"><Smartphone size={32}/><span className="ldm-idle-title">{stopping ? 'Stopping emulator' : online ? 'Ready to preview' : 'Android Emulator'}</span><span className="ldm-idle-desc">{stopping ? 'Waiting for Android to finish closing.' : online ? 'Start preview to use Android inside SpaleStudio.' : 'Start an emulator or select a connected device in Devices.'}</span></div>}
   {starting && running && <div className="ldm-connecting"><Loader size={24} className="spin"/><span>Connecting to Android…</span></div>}
   {error && <div className="ldm-error-toast" role="alert">{error}</div>}
   {showStats && running && <div className="ldm-stats"><div className="ldm-stats-title">Preview statistics</div><div>{stats.fps} rendered fps · {stats.latency} ms capture latency</div><div>{stats.frames} rendered · {stats.dropped} dropped</div><div>{(stats.bitrate / 1000000).toFixed(1)} Mbps</div></div>}
  </div>
  {online && <div className="ldm-nav">{[[4, 'Back', ChevronLeft], [3, 'Home', Home], [187, 'Recent apps', Layers], [24, 'Volume up', Volume2], [25, 'Volume down', Volume2], [26, 'Power', Power]].map(([code, label, Icon]) => { const Glyph = Icon as typeof Home; return <button className="ldm-nav-btn" key={String(code)} title={String(label)} aria-label={String(label)} onClick={() => key(Number(code))}><Glyph size={17}/></button>; })}</div>}
 </div>;
};


class MirrorBoundary extends React.Component<{children:React.ReactNode},{failed:boolean}> {
    state={failed:false};
    static getDerivedStateFromError(){return {failed:true};}
    componentDidCatch(){void window.spalestudio.androidPreviewFault('renderer-error').catch(()=>{});}
    render(){
        if(this.state.failed)return <div className="ldm-empty" role="alert">
            <span className="ldm-empty-title">Android preview could not render</span>
            <button className="ldm-btn-start" onClick={()=>this.setState({failed:false})}>Restart preview</button>
        </div>;
        return this.props.children;
    }
}
export const LiveDeviceMirror:React.FC<Props>=(props)=><MirrorBoundary key={props.deviceId||'offline'}><LiveDeviceMirrorContent {...props}/></MirrorBoundary>;
