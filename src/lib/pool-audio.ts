import type { SimSoundEvent } from '@/types/tangent';

let audio: { ctx: AudioContext; masterBus: DynamicsCompressorNode } | null = null;
let noiseBuffer: AudioBuffer | null = null;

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
      masterBus.threshold.value = -14;
      masterBus.knee.value = 9;
      masterBus.ratio.value = 5;
      masterBus.attack.value = 0.002;
      masterBus.release.value = 0.075;

      // Preserve the attack on single hits and round off summed break-shot peaks.
      // The curve has unity slope near silence and a ceiling of -3.5 dBFS.
      const output = ctx.createWaveShaper();
      output.curve = Float32Array.from({ length: 1025 }, (_, i) => {
        const x = i / 512 - 1;
        return x - x * x * x / 3;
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
  return audio;
}

function strength(intensity: number, floor: number): number {
  return Math.max(floor, Math.min(1, Number.isNaN(intensity) ? floor : intensity));
}

// Each mode starts at a zero crossing, then loses 60 dB within its stated duration.
function bodyMode(bus: AudioNode, at: number, fromHz: number, toHz: number,
                  duration: number, gain: number, wave: OscillatorType = 'sine'): void {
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

// The compressed contact patch loads and releases in less than a millisecond
// on hard hits. A much quieter, irregular tail gives the attack some texture.
function contactShock(bus: AudioNode, at: number, width: number, hz: number, gain: number): void {
  const ctx = bus.context;
  const duration = 0.005;
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) {
    const t = i / ctx.sampleRate;
    const load = t < width ? Math.sin(Math.PI * t / width) ** 1.5 : 0;
    const noise = Math.random() * 2 - 1;
    const tail = 0.11 * Math.min(1, t / width) * Math.exp(-7 * t / duration);
    samples[i] = gain * (load * (0.75 + 0.55 * noise) + tail * noise);
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(bandpass(bus, hz, 0.7));
  source.start(at);
}

// Sample a different patch of band-limited noise for each cloth, chalk or liner impact.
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

/** Chalked leather contact, followed by the flex of the maple shaft. */
export function playCueStrike(intensity: number = 0.7): void {
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
  const v = strength(intensity, 0.12);
  const at = ctx.currentTime;
  materialSlap(masterBus, at, 1100 + 1250 * v, 0.011, 0.58 * v);
  bodyMode(masterBus, at, 760, 510, 0.006, 0.10 * v);
  bodyMode(masterBus, at + 0.001, 210, 105, 0.036, 0.24 * v, 'triangle');
}

/** Phenolic contact shock, two short resin modes and a little weight from the bed. */
export function playBallClick(intensity: number = 0.7): void {
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
  const v = strength(intensity, 0.08);
  const at = ctx.currentTime;
  contactShock(masterBus, at, 0.0012 - 0.0009 * v, 1400 + 1800 * v, 0.95 * v);
  const low = 1350 * (0.94 + 0.12 * Math.random());
  const high = 2450 * (0.94 + 0.12 * Math.random());
  bodyMode(masterBus, at, low, low, 0.008, 0.15 * v);
  bodyMode(masterBus, at, high, high, 0.0055, 0.085 * v);
  bodyMode(masterBus, at + 0.0007, 280 + 85 * v, 180, 0.016, 0.11 * v);
}

/** Rubber compression with a quieter knock transmitted to the hardwood frame. */
export function playCushionThud(intensity: number = 0.6): void {
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
  const v = strength(intensity, 0.08);
  const at = ctx.currentTime;
  bodyMode(masterBus, at, 145 + 45 * v, 64, 0.058, 0.40 * v);
  bodyMode(masterBus, at + 0.002, 405, 305, 0.018, 0.13 * v, 'triangle');
  materialSlap(masterBus, at + 0.002, 680 + 220 * v, 0.012, 0.17 * v);
}

/** A lined pocket catches the ball, then two smaller, closer-spaced contacts settle it. */
export function playPocketDrop(intensity: number = 0.8): void {
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
  const v = strength(intensity, 0.2);
  const at = ctx.currentTime;
  const rebound = 0.062 + 0.024 * v + Math.random() * 0.009;
  const settle = at + rebound * 1.55;
  bodyMode(masterBus, at, 165, 65, 0.066, 0.38 * v, 'triangle');
  materialSlap(masterBus, at, 780, 0.031, 0.43 * v);
  bodyMode(masterBus, at + rebound, 205, 105, 0.035, 0.17 * v);
  materialSlap(masterBus, at + rebound, 1150, 0.015, 0.23 * v);
  bodyMode(masterBus, settle, 185, 110, 0.022, 0.08 * v);
  materialSlap(masterBus, settle, 930, 0.010, 0.13 * v);
}

/** Subtle clean confirmation chime when an AR target ring locks green */
export function playArLockChime(): void {
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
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

/** Hard jump-tip crack followed by downward compression into the slate. */
export function playJumpStrike(intensity: number = 0.8): void {
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
  const v = strength(intensity, 0.15);
  const at = ctx.currentTime;
  contactShock(masterBus, at, 0.0006, 2600 + 1000 * v, 1.15 * v);
  bodyMode(masterBus, at, 1450, 1000, 0.006, 0.14 * v);
  bodyMode(masterBus, at + 0.0025, 285, 90, 0.043, 0.42 * v, 'triangle');
}

/** Cloth slap over the low, damped impact of a ball landing on slate. */
export function playSlateBounce(intensity: number = 0.6): void {
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
  const v = strength(intensity, 0.06);
  const at = ctx.currentTime;
  materialSlap(masterBus, at, 570 + 420 * v, 0.017, 0.31 * v);
  bodyMode(masterBus, at, 180, 75, 0.046, 0.39 * v, 'triangle');
}

/** Distinct low two-tone alert when the wrong numbered ball is placed on an AR target ring */
export function playArWrongBallTone(): void {
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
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
  const audio = getAudioContext();
  if (!audio) return;
  const { ctx, masterBus } = audio;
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
