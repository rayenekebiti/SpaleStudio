export interface FrameMeta {
    provider: string;
    pipeline?: string;
    codec?: string;
    sessionId?: string;
    keyframe: boolean;
    frameNum: number;
    timestamp: number;
    captureLatencyMs: number;
    byteSize: number;
    width?: number;
    height?: number;
}
export function devicePoint(clientX: number, clientY: number, rect: {
    left: number;
    top: number;
    width: number;
    height: number;
}, size: {
    width: number;
    height: number;
}, frame: {
    w: number;
    h: number;
}) {
    if (!rect.width || !rect.height || !size.width || !size.height || !frame.w || !frame.h)
        return null;
    let { width: w, height: h } = size;
    if ((w > h) !== (frame.w > frame.h))
        [w, h] = [h, w];
    return { x: Math.max(0, Math.min(w - 1, Math.round((clientX - rect.left) / rect.width * w))), y: Math.max(0, Math.min(h - 1, Math.round((clientY - rect.top) / rect.height * h))) };
}
export type Point = {
    x: number;
    y: number;
};
type Phase = 'start' | 'move' | 'end';
export class TouchQueue {
    private pending: {
        phase: Phase;
        point: Point;
    }[] = [];
    private pumping: Promise<void> | null = null;
    private pressed = false;
    private point: Point = { x: 0, y: 0 };
    private closed = false;
    private recovering = false;
    constructor(private send: (phase: Phase, p: Point) => Promise<{
        success: boolean;
    }>, private fault: () => void) { }
    start(point: Point) { if (this.closed || this.recovering || this.pressed || this.pending.length >= 16)
        return false; this.pressed = true; this.point = point; this.put('start', point); return true; }
    move(point: Point) { if (this.closed || !this.pressed)
        return; this.point = point; this.put('move', point); }
    end(point = this.point) { if (!this.pressed)
        return; this.pressed = false; this.point = point; this.put('end', point); }
    private put(phase: Phase, point: Point) {
        if (phase === 'move' && this.pending.at(-1)?.phase === 'move')
            this.pending[this.pending.length - 1] = { phase, point };
        else
            this.pending.push({ phase, point });
        if (!this.pumping)
            this.pumping = Promise.resolve().then(() => this.pump());
    }
    private async pump() {
        try {
            while (this.pending.length) {
                const e = this.pending.shift()!;
                const r = await this.send(e.phase, e.point);
                if (!r?.success)
                    throw Error('touch');
            }
        }
        catch {
            this.recovering = true;
            this.pending = [];
            this.pressed = false;
            this.fault();
            try {
                await this.send('end', this.point);
            }
            catch { }
        }
        finally {
            this.recovering = false;
            this.pumping = null;
        }
    }
    async close() { this.end(); this.closed = true; await this.pumping; }
}
export interface MirrorCounts {
    rendered: number;
    dropped: number;
    decodeErrors: number;
    captureMs: number;
    captureSamples: number;
    bytes: number;
}
export const emptyCounts = (): MirrorCounts => ({ rendered: 0, dropped: 0, decodeErrors: 0, captureMs: 0, captureSamples: 0, bytes: 0 });
export function mirrorRenderer(canvas: HTMLCanvasElement, onSize: (w: number, h: number) => void, onFrame: (meta: FrameMeta) => void, onFault: () => void) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx)
        throw Error('Canvas unavailable');
    let closed = false, raf = 0, latest: any = null, latestMeta: FrameMeta | null = null, decoder: any = null, codec = '', decoding = false;
    let pending: {
        data: Uint8Array;
        meta: FrameMeta;
    } | null = null;
    let counts = emptyCounts();
    let failed = false;
    let lastEncodedFrame: number | null = null;
    const drop = (f: any) => { try {
        f?.close?.();
    }
    catch { } };
    const fault = () => { counts.decodeErrors++; if (!failed) {
        failed = true;
        onFault();
    } };
    const ready = (frame: any, meta: FrameMeta) => {
        if (closed) {
            drop(frame);
            return;
        }
        if (latest) {
            drop(latest);
            counts.dropped++;
        }
        latest = frame;
        latestMeta = meta;
        if (!raf)
            raf = requestAnimationFrame(() => {
                raf = 0;
                const f = latest, m = latestMeta;
                latest = null;
                latestMeta = null;
                if (!f || !m)
                    return;
                try {
                    const w = f.displayWidth || f.codedWidth || f.width, h = f.displayHeight || f.codedHeight || f.height;
                    if (w > 0 && h > 0) {
                        if (canvas.width !== w || canvas.height !== h) {
                            canvas.width = w;
                            canvas.height = h;
                            onSize(w, h);
                        }
                        ctx.drawImage(f, 0, 0, w, h);
                        counts.rendered++;
                        onFrame(m);
                    }
                }
                catch {
                    fault();
                }
                finally {
                    drop(f);
                }
            });
    };
    const image = async (data: Uint8Array, meta: FrameMeta) => {
        decoding = true;
        try {
            const bmp = await createImageBitmap(new Blob([data as BlobPart], { type: 'image/png' }));
            ready(bmp, meta);
        }
        catch {
            if (!closed)
                fault();
        }
        finally {
            decoding = false;
            const p = pending;
            pending = null;
            if (p && !closed)
                void image(p.data, p.meta);
        }
    };
    return {
        frame(data: Uint8Array, meta: FrameMeta) {
            if (closed)
                return;
            counts.bytes += data.byteLength;
            counts.captureMs += Math.max(0, meta.captureLatencyMs || 0);
            counts.captureSamples++;
            if (meta.provider === 'screenshot' || meta.provider === 'emulator' || meta.pipeline === 'png') {
                if (decoding) {
                    if (pending)
                        counts.dropped++;
                    pending = { data, meta };
                }
                else
                    void image(data, meta);
                return;
            }
            if (lastEncodedFrame !== null && meta.frameNum !== lastEncodedFrame + 1 && !meta.keyframe) {
                counts.dropped++; fault(); return;
            }
            lastEncodedFrame = meta.frameNum;
            const api = globalThis as any;
            if (!api.VideoDecoder || !api.EncodedVideoChunk) {
                fault();
                return;
            }
            try {
                if (!decoder || decoder.state === 'closed' || (meta.keyframe && meta.codec && codec !== meta.codec)) {
                    if (!meta.keyframe)
                        return;
                    try {
                        decoder?.close();
                    }
                    catch { }
                    codec = meta.codec || 'avc1.42E01E';
                    decoder = new api.VideoDecoder({ output: (f: any) => ready(f, meta), error: () => { if (!closed)
                            fault(); } });
                    decoder.configure({ codec, optimizeForLatency: true });
                }
                if (decoder.decodeQueueSize > 4) {
                    counts.dropped++;
                    fault();
                    return;
                }
                decoder.decode(new api.EncodedVideoChunk({ type: meta.keyframe ? 'key' : 'delta', timestamp: meta.timestamp * 1000, data }));
            }
            catch {
                fault();
            }
        },
        take() { const c = counts; counts = emptyCounts(); return c; },
        close() { closed = true; cancelAnimationFrame(raf); drop(latest); latest = null; pending = null; try {
            decoder?.close();
        }
        catch { } },
    };
}
