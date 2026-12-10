import type { SimSoundEvent } from '@/types/tangent';

let audioCtx: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const len = Math.floor(ctx.sampleRate * 0.12);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBuffer = buf;
  return buf;
}

/** Crisp leather cue-tip strike with subtle maple shaft body resonance */
export function playCueStrike(intensity: number = 0.7): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const vol = Math.max(0.12, Math.min(1, intensity));
  const now = ctx.currentTime;

  // Short leather-tip transient burst
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1450, now);
  filter.Q.setValueAtTime(1.8, now);

  const gNoise = ctx.createGain();
  gNoise.gain.setValueAtTime(0.32 * vol, now);
  gNoise.gain.exponentialRampToValueAtTime(0.001, now + 0.032);

  src.connect(filter);
  filter.connect(gNoise);
  gNoise.connect(ctx.destination);
  src.start(now);
  src.stop(now + 0.036);

  // Subtle maple shaft thump
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(240, now);
  osc.frequency.exponentialRampToValueAtTime(95, now + 0.045);

  const gOsc = ctx.createGain();
  gOsc.gain.setValueAtTime(0.24 * vol, now);
  gOsc.gain.exponentialRampToValueAtTime(0.001, now + 0.05);

  osc.connect(gOsc);
  gOsc.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.055);
}

/** Unmistakable Aramith phenolic resin ball-to-ball click */
export function playBallClick(intensity: number = 0.7): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const vol = Math.max(0.08, Math.min(1, intensity));
  const now = ctx.currentTime;

  // Dual high-Q phenolic modes (sharp crisp glass-resin click)
  const freqs = [3350, 5850];
  freqs.forEach((f, idx) => {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f + (Math.random() - 0.5) * 140, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime((idx === 0 ? 0.28 : 0.16) * vol, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + 0.022);

    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.026);
  });

  // Micro impulse transient
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.setValueAtTime(2400, now);

  const gN = ctx.createGain();
  gN.gain.setValueAtTime(0.36 * vol, now);
  gN.gain.exponentialRampToValueAtTime(0.001, now + 0.012);

  src.connect(hp);
  hp.connect(gN);
  gN.connect(ctx.destination);
  src.start(now);
  src.stop(now + 0.015);
}

/** Deep damped rubber cushion rebound thud */
export function playCushionThud(intensity: number = 0.6): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const vol = Math.max(0.08, Math.min(1, intensity));
  const now = ctx.currentTime;

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(125, now);
  osc.frequency.exponentialRampToValueAtTime(52, now + 0.075);

  const g = ctx.createGain();
  g.gain.setValueAtTime(0.35 * vol, now);
  g.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

  osc.connect(g);
  g.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.09);
}

/** Realistic leather pocket drop rattle */
export function playPocketDrop(intensity: number = 0.8): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const vol = Math.max(0.2, Math.min(1, intensity));
  const now = ctx.currentTime;

  [0, 0.065].forEach((offset, i) => {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(i === 0 ? 190 : 145, now + offset);
    osc.frequency.exponentialRampToValueAtTime(68, now + offset + 0.08);

    const g = ctx.createGain();
    g.gain.setValueAtTime((i === 0 ? 0.28 : 0.16) * vol, now + offset);
    g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.09);

    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now + offset);
    osc.stop(now + offset + 0.095);
  });
}

/** Subtle clean confirmation chime when an AR target ring locks green */
export function playArLockChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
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
    g.connect(ctx.destination);
    osc.start(now + i * 0.065);
    osc.stop(now + i * 0.065 + 0.18);
  });
}

/** Sharp phenolic jump-cue strike with bright resin crack and downward slate thock */
export function playJumpStrike(intensity: number = 0.8): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const vol = Math.max(0.15, Math.min(1, intensity));
  const now = ctx.currentTime;

  // Crisp high-frequency phenolic tip crack
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(2550, now);
  bp.Q.setValueAtTime(2.4, now);

  const gNoise = ctx.createGain();
  gNoise.gain.setValueAtTime(0.42 * vol, now);
  gNoise.gain.exponentialRampToValueAtTime(0.001, now + 0.024);

  src.connect(bp);
  bp.connect(gNoise);
  gNoise.connect(ctx.destination);
  src.start(now);
  src.stop(now + 0.028);

  // Phenolic ferrule ping
  const ping = ctx.createOscillator();
  ping.type = 'sine';
  ping.frequency.setValueAtTime(1280, now);
  ping.frequency.exponentialRampToValueAtTime(760, now + 0.026);
  const gPing = ctx.createGain();
  gPing.gain.setValueAtTime(0.22 * vol, now);
  gPing.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
  ping.connect(gPing);
  gPing.connect(ctx.destination);
  ping.start(now);
  ping.stop(now + 0.034);

  // Downward slate compression thock
  const slate = ctx.createOscillator();
  slate.type = 'triangle';
  slate.frequency.setValueAtTime(205, now);
  slate.frequency.exponentialRampToValueAtTime(78, now + 0.055);
  const gSlate = ctx.createGain();
  gSlate.gain.setValueAtTime(0.32 * vol, now);
  gSlate.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
  slate.connect(gSlate);
  gSlate.connect(ctx.destination);
  slate.start(now);
  slate.stop(now + 0.065);
}

/** Dense cloth-covered slate touchdown bounce when an airborne jump ball lands */
export function playSlateBounce(intensity: number = 0.6): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const vol = Math.max(0.06, Math.min(1, intensity));
  const now = ctx.currentTime;

  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(220, now);
  osc.frequency.exponentialRampToValueAtTime(74, now + 0.06);

  const g = ctx.createGain();
  g.gain.setValueAtTime(0.34 * vol, now);
  g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);

  osc.connect(g);
  g.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.075);

  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  const lp = ctx.createBiquadFilter();
  lp.type = 'bandpass';
  lp.frequency.setValueAtTime(780, now);
  lp.Q.setValueAtTime(1.5, now);
  const gN = ctx.createGain();
  gN.gain.setValueAtTime(0.18 * vol, now);
  gN.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
  src.connect(lp);
  lp.connect(gN);
  gN.connect(ctx.destination);
  src.start(now);
  src.stop(now + 0.026);
}

/** Distinct low two-tone alert when the wrong numbered ball is placed on an AR target ring */
export function playArWrongBallTone(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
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
    g.connect(ctx.destination);
    osc.start(now + i * 0.085);
    osc.stop(now + i * 0.085 + 0.12);
  });
}

/** Parking-sensor style blip while a ball homes in on its spot (closeness 0 = far, 1 = on it) */
export function playArProximityTick(closeness: number): void {
  const ctx = getAudioContext();
  if (!ctx) return;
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
  g.connect(ctx.destination);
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
