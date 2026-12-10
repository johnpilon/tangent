import type { SimSoundEvent } from '@/types/tangent';
import ballClack1Url from '@/assets/sounds/ball-clack-1.mp3';
import ballClack2Url from '@/assets/sounds/ball-clack-2.mp3';
import cueStrikeUrl from '@/assets/sounds/cue-strike.mp3';
import cushionThudUrl from '@/assets/sounds/cushion-thud.mp3';
import pocketDropUrl from '@/assets/sounds/pocket-drop.mp3';

/**
 * Real recorded pool-hall audio samples (CC0 1.0 Public Domain, Freesound):
 *  - ball-clack-1: "billiard ball clack" by Za-Games (Freesound #539854, CC0)
 *  - ball-clack-2: "pool ball hits pool ball" by Hankof (Freesound #655629, CC0)
 *  - cue-strike:   "Pool Ball Strike" by ChloePieterse (Freesound, CC0)
 *  - cushion-thud: "pool-ball-bounce-off-rail" (Freesound, CC0)
 *  - pocket-drop:  "B_1 pool ball falling" by Yarmonics (Freesound, CC0)
 *
 * Preloaded into decoded Web Audio buffers for zero-latency playback with
 * velocity-mapped gain, low-pass timbre shaping, and subtle pitch randomization;
 * falls back seamlessly to procedural synthesis if a sample hasn't decoded yet.
 */
type SampleKey = 'ball1' | 'ball2' | 'cue' | 'cushion' | 'pocket';

const SAMPLE_URLS: Record<SampleKey, string> = {
  ball1: ballClack1Url,
  ball2: ballClack2Url,
  cue: cueStrikeUrl,
  cushion: cushionThudUrl,
  pocket: pocketDropUrl,
};

let audio: { ctx: AudioContext; masterBus: DynamicsCompressorNode } | null = null;
let noiseBuffer: AudioBuffer | null = null;
let sampleBuffers: Partial<Record<SampleKey, AudioBuffer>> = {};
let sampleLoadStartedFor: AudioContext | null = null;
let lastBallSampleIdx = 0;

function loadSamplesFor(ctx: AudioContext): void {
  if (sampleLoadStartedFor === ctx || typeof fetch !== 'function') return;
  sampleLoadStartedFor = ctx;
  sampleBuffers = {};

  (Object.keys(SAMPLE_URLS) as SampleKey[]).forEach((key) => {
    fetch(SAMPLE_URLS[key])
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((arr) => (arr ? ctx.decodeAudioData(arr) : null))
      .then((decoded) => {
        if (decoded && sampleLoadStartedFor === ctx) {
          sampleBuffers[key] = decoded;
        }
      })
      .catch(() => {
        // Offline or decode unavailable — procedural fallback covers it seamlessly
      });
  });
}

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;

  if (!audio || audio.ctx.state === 'closed') {
    try {
      const ctx = new Ctor();
      const masterBus = ctx.createDynamicsCompressor();
      masterBus.threshold.value = -12;
      masterBus.knee.value = 8;
      masterBus.ratio.value = 5;
      masterBus.attack.value = 0.0015;
      masterBus.release.value = 0.075;

      // Preserve crisp attack on single hits and round off summed break-shot peaks.
      const output = ctx.createWaveShaper();
      output.curve = Float32Array.from({ length: 1025 }, (_, i) => {
        const x = i / 512 - 1;
        return x - (x * x * x) / 3;
      });
      masterBus.connect(output);
      output.connect(ctx.destination);
      audio = { ctx, masterBus };
    } catch {
      return null;
    }
  }
  if (audio.ctx.state === 'suspended') {
    audio.ctx.resume().catch(() => {});
  }
  loadSamplesFor(audio.ctx);
  return audio;
}

/** Eagerly unlock & decode pool samples on an early gesture (e.g. entering Shoot mode) */
export function preloadPoolAudio(): void {
  getAudioContext();
}

function strength(intensity: number, floor: number): number {
  return Math.max(floor, Math.min(1, Number.isNaN(intensity) ? floor : intensity));
}

function playSample(
  ctx: AudioContext,
  bus: AudioNode,
  buffer: AudioBuffer,
  options: { gain: number; rate: number; lowpassHz?: number; at?: number }
): void {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = Math.max(0.5, Math.min(2, options.rate));

  const g = ctx.createGain();
  g.gain.value = Math.max(0.01, Math.min(1.6, options.gain));

  if (options.lowpassHz !== undefined && options.lowpassHz < 16000) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = options.lowpassHz;
    lp.Q.value = 0.5;
    src.connect(lp);
    lp.connect(g);
  } else {
    src.connect(g);
  }
  g.connect(bus);
  src.start(options.at ?? ctx.currentTime);
}

// Each mode starts at a zero crossing, then loses 60 dB within its stated duration.
function bodyMode(
  bus: AudioNode,
  at: number,
  fromHz: number,
  toHz: number,
  duration: number,
  gain: number,
  wave: OscillatorType = 'sine'
): void {
  const osc = bus.context.createOscillator();
  osc.type = wave;
  osc.frequency.setValueAtTime(fromHz, at);
  if (fromHz !== toHz) osc.frequency.exponentialRampToValueAtTime(toHz, at + duration * 0.65);
  const envelope = bus.context.createGain();
  envelope.gain.setValueAtTime(gain, at);
  envelope.gain.exponentialRampToValueAtTime(gain * 0.001, at + duration);
  osc.connect(envelope);
  envelope.connect(bus);
  osc.start(at);
  osc.stop(at + duration);
}

function bandpass(bus: AudioNode, hz: number, q: number): BiquadFilterNode {
  const filter = bus.context.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = hz;
  filter.Q.value = q;
  filter.connect(bus);
  return filter;
}

function contactShock(bus: AudioNode, at: number, width: number, hz: number, gain: number): void {
  const ctx = bus.context;
  const duration = 0.005;
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) {
    const t = i / ctx.sampleRate;
    const load = t < width ? Math.sin((Math.PI * t) / width) ** 1.5 : 0;
    const noise = Math.random() * 2 - 1;
    const tail = 0.11 * Math.min(1, t / width) * Math.exp((-7 * t) / duration);
    samples[i] = gain * (load * (0.75 + 0.55 * noise) + tail * noise);
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(bandpass(bus, hz, 0.7));
  source.start(at);
}

function materialSlap(bus: AudioNode, at: number, hz: number, duration: number, gain: number): void {
  const ctx = bus.context;
  if (!noiseBuffer || noiseBuffer.sampleRate !== ctx.sampleRate) {
    noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.12), ctx.sampleRate);
    const samples = noiseBuffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  const source = ctx.createBufferSource();
  source.buffer = noiseBuffer;
  const envelope = ctx.createGain();
  envelope.gain.setValueAtTime(0, at);
  envelope.gain.linearRampToValueAtTime(gain, at + 0.0006);
  envelope.gain.exponentialRampToValueAtTime(gain * 0.001, at + duration);
  source.connect(bandpass(envelope, hz, 0.8));
  envelope.connect(bus);
  source.start(at, Math.random() * (noiseBuffer.duration - duration), duration);
}

/** Real recorded chalked cue strike (falls back to synthesis while loading). */
export function playCueStrike(intensity: number = 0.7): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const v = strength(intensity, 0.12);
  const buf = sampleBuffers.cue;
  if (buf) {
    playSample(ctx, masterBus, buf, {
      gain: 0.2 + 0.95 * Math.pow(v, 1.25),
      rate: 0.94 + Math.random() * 0.08 + (v - 0.5) * 0.1,
      lowpassHz: 2400 + v * 13500,
    });
    return;
  }
  const at = ctx.currentTime;
  materialSlap(masterBus, at, 1100 + 1250 * v, 0.011, 0.58 * v);
  bodyMode(masterBus, at, 760, 510, 0.006, 0.1 * v);
  bodyMode(masterBus, at + 0.001, 210, 105, 0.036, 0.24 * v, 'triangle');
}

/**
 * Authentic recorded phenolic pool-ball clack (alternating two real CC0 recordings
 * with velocity-shaped brightness & subtle pitch variance so break shots sound natural).
 */
export function playBallClick(intensity: number = 0.7): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const v = strength(intensity, 0.08);
  const b1 = sampleBuffers.ball1;
  const b2 = sampleBuffers.ball2;
  if (b1 || b2) {
    let chosen: AudioBuffer;
    if (b1 && b2) {
      // Alternate takes so rapid multi-ball break collisions never sound mechanical
      lastBallSampleIdx = 1 - lastBallSampleIdx;
      chosen = lastBallSampleIdx === 0 ? b1 : b2;
    } else {
      chosen = (b1 ?? b2)!;
    }
    playSample(ctx, masterBus, chosen, {
      gain: 0.16 + 1.05 * Math.pow(v, 1.3),
      rate: 0.94 + Math.random() * 0.11 + (v - 0.5) * 0.08,
      lowpassHz: 2000 + v * 14000,
    });
    return;
  }
  const at = ctx.currentTime;
  contactShock(masterBus, at, 0.0012 - 0.0009 * v, 1400 + 1800 * v, 0.95 * v);
  const low = 1350 * (0.94 + 0.12 * Math.random());
  const high = 2450 * (0.94 + 0.12 * Math.random());
  bodyMode(masterBus, at, low, low, 0.008, 0.15 * v);
  bodyMode(masterBus, at, high, high, 0.0055, 0.085 * v);
  bodyMode(masterBus, at + 0.0007, 280 + 85 * v, 180, 0.016, 0.11 * v);
}

/** Real recorded cushion rail thud (falls back to synthesis while loading). */
export function playCushionThud(intensity: number = 0.6): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const v = strength(intensity, 0.08);
  const buf = sampleBuffers.cushion;
  if (buf) {
    playSample(ctx, masterBus, buf, {
      gain: 0.16 + 0.85 * Math.pow(v, 1.25),
      rate: 0.93 + Math.random() * 0.12 + (v - 0.5) * 0.08,
      lowpassHz: 1400 + v * 7500,
    });
    return;
  }
  const at = ctx.currentTime;
  bodyMode(masterBus, at, 145 + 45 * v, 64, 0.058, 0.4 * v);
  bodyMode(masterBus, at + 0.002, 405, 305, 0.018, 0.13 * v, 'triangle');
  materialSlap(masterBus, at + 0.002, 680 + 220 * v, 0.012, 0.17 * v);
}

/** Real recorded pocket drop (falls back to synthesis while loading). */
export function playPocketDrop(intensity: number = 0.8): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const v = strength(intensity, 0.2);
  const buf = sampleBuffers.pocket;
  if (buf) {
    playSample(ctx, masterBus, buf, {
      gain: 0.35 + 0.72 * v,
      rate: 0.96 + Math.random() * 0.08,
    });
    return;
  }
  const at = ctx.currentTime;
  const rebound = 0.062 + 0.024 * v + Math.random() * 0.009;
  const settle = at + rebound * 1.55;
  bodyMode(masterBus, at, 165, 65, 0.066, 0.38 * v, 'triangle');
  materialSlap(masterBus, at, 780, 0.031, 0.43 * v);
  bodyMode(masterBus, at + rebound, 205, 105, 0.035, 0.17 * v);
  materialSlap(masterBus, at + rebound, 1150, 0.015, 0.23 * v);
  bodyMode(masterBus, settle, 185, 110, 0.022, 0.08 * v);
  materialSlap(masterBus, settle, 930, 0.01, 0.13 * v);
}

/** Subtle clean confirmation chime when an AR target ring locks green */
export function playArLockChime(): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const now = ctx.currentTime;

  [880, 1318.5].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + i * 0.065);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now + i * 0.065);
    g.gain.linearRampToValueAtTime(0.11, now + i * 0.065 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0008, now + i * 0.065 + 0.16);

    osc.connect(g);
    g.connect(masterBus);
    osc.start(now + i * 0.065);
    osc.stop(now + i * 0.065 + 0.18);
  });
}

/** Hard phenolic jump-tip crack followed by downward compression into the slate. */
export function playJumpStrike(intensity: number = 0.8): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const v = strength(intensity, 0.15);
  const at = ctx.currentTime;
  const clack = sampleBuffers.ball1 ?? sampleBuffers.cue;
  if (clack) {
    playSample(ctx, masterBus, clack, {
      gain: 0.45 + 0.65 * v,
      rate: 1.24 + Math.random() * 0.08,
      at,
    });
  } else {
    contactShock(masterBus, at, 0.0006, 2600 + 1000 * v, 1.15 * v);
    bodyMode(masterBus, at, 1450, 1000, 0.006, 0.14 * v);
  }
  bodyMode(masterBus, at + 0.0025, 285, 90, 0.043, 0.36 * v, 'triangle');
}

/** Cloth slap over the low, damped impact of a ball landing on slate. */
export function playSlateBounce(intensity: number = 0.6): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const v = strength(intensity, 0.06);
  const at = ctx.currentTime;
  materialSlap(masterBus, at, 570 + 420 * v, 0.017, 0.31 * v);
  bodyMode(masterBus, at, 180, 75, 0.046, 0.39 * v, 'triangle');
}

/** Distinct low two-tone alert when the wrong numbered ball is placed on an AR target ring */
export function playArWrongBallTone(): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const now = ctx.currentTime;

  [310, 225].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now + i * 0.085);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now + i * 0.085);
    g.gain.linearRampToValueAtTime(0.12, now + i * 0.085 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0008, now + i * 0.085 + 0.11);

    osc.connect(g);
    g.connect(masterBus);
    osc.start(now + i * 0.085);
    osc.stop(now + i * 0.085 + 0.12);
  });
}

/** Parking-sensor style blip while a ball homes in on its spot (closeness 0 = far, 1 = on it) */
export function playArProximityTick(closeness: number): void {
  const a = getAudioContext();
  if (!a) return;
  const { ctx, masterBus } = a;
  const now = ctx.currentTime;
  const c = Math.max(0, Math.min(1, closeness));
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(480 + 780 * c, now);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(0.075, now + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0008, now + 0.055);
  osc.connect(g);
  g.connect(masterBus);
  osc.start(now);
  osc.stop(now + 0.07);
}

export function playSimSoundEvent(ev: SimSoundEvent): void {
  switch (ev.kind) {
    case 'cue':
      playCueStrike(ev.intensity);
      break;
    case 'jump-cue':
      playJumpStrike(ev.intensity);
      break;
    case 'ball':
      playBallClick(ev.intensity);
      break;
    case 'cushion':
      playCushionThud(ev.intensity);
      break;
    case 'pocket':
      playPocketDrop(ev.intensity);
      break;
    case 'slate-bounce':
      playSlateBounce(ev.intensity);
      break;
    case 'rail-foul':
      playArWrongBallTone();
      break;
  }
}
