import { useSettingsStore } from '../../stores/settings-store';
import { CHIME_MIN_GAP_MS, CHIME_RECIPE, chimeDurationMs, MASTER_GAIN, REFERENCE_VOLUME } from './chime-recipe';
import type { Voice } from './chime-recipe';
import type { NotifyKind } from './types';

let context: AudioContext | null = null;
let master: GainNode | null = null;
let lastChimeAt = -Infinity;
let playingUntil = 0;

function audioGraph(): AudioContext | null {
  if (context) return context;
  try {
    const ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!ctor) return null;
    const next = new ctor();
    const gain = next.createGain();
    gain.connect(next.destination);
    context = next;
    master = gain;
    return next;
  } catch { return null; }
}

function schedule(audio: AudioContext, output: GainNode, start: number, tone: Voice): void {
  const oscillator = audio.createOscillator();
  const envelope = audio.createGain();
  const at = start + tone.startOffsetMs / 1000;
  const length = tone.durationMs / 1000;
  oscillator.type = 'sine';
  oscillator.frequency.setValueAtTime(tone.frequency, at);
  oscillator.frequency.exponentialRampToValueAtTime(tone.endFrequency, at + length);
  envelope.gain.setValueAtTime(0, at);
  envelope.gain.linearRampToValueAtTime(tone.gain, at + 0.01);
  envelope.gain.linearRampToValueAtTime(tone.gain * 0.65, at + length * 0.4);
  envelope.gain.linearRampToValueAtTime(0, at + length);
  oscillator.connect(envelope);
  envelope.connect(output);
  oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
  oscillator.start(at);
  oscillator.stop(at + length + 0.01);
}

export function playChime(kind: NotifyKind, options?: { force?: boolean }): boolean {
  const prefs = useSettingsStore.getState().settings?.notifications;
  if (prefs?.soundEnabled === false) return false;
  const value = prefs?.soundVolume;
  const volume = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : REFERENCE_VOLUME;
  if (volume === 0) return false;
  const now = Date.now();
  if (!options?.force && now - lastChimeAt < CHIME_MIN_GAP_MS) return false;
  const audio = audioGraph();
  if (!audio || !master || audio.currentTime < playingUntil) return false;
  try {
    if (audio.state === 'suspended') void audio.resume().catch(() => undefined);
    const start = audio.currentTime + 0.01;
    master.gain.value = MASTER_GAIN * (volume / REFERENCE_VOLUME);
    for (const tone of CHIME_RECIPE[kind]) schedule(audio, master, start, tone);
    playingUntil = start + chimeDurationMs(kind) / 1000;
    lastChimeAt = now;
    return true;
  } catch { return false; }
}

export function resetChimeLimit(): void { lastChimeAt = -Infinity; }
