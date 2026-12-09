import {
  Check,
  CopyPlus,
  Pause,
  Play,
  RotateCcw,
  Zap,
} from 'lucide-react';
import type {
  BallStyleId,
  CueSpeed,
  CueTipState,
  ShotSimulationResult,
} from '@/types/tangent';
import { describeCueTip, SPEED_LABELS } from '@/lib/geometry';
import Ball from './Ball';

interface ShotLabBarProps {
  cueTip: CueTipState;
  ballStyleId: BallStyleId;
  hasCueBall: boolean;
  /** Active simulation result once the user has hit Shoot (null while aiming) */
  simulation: ShotSimulationResult | null;
  currentTime: number;
  isPlaying: boolean;
  playbackRate: 0.25 | 0.5 | 1;
  onChangeSpeed: (speed: CueSpeed) => void;
  onOpenSpinPad: () => void;
  onShoot: () => void;
  onTogglePlay: () => void;
  onScrub: (t: number) => void;
  onCyclePlaybackRate: () => void;
  onReAim: () => void;
  onKeepResult: () => void;
  onSaveAsNextFrame: () => void;
}

export default function ShotLabBar({
  cueTip,
  ballStyleId,
  hasCueBall,
  simulation,
  currentTime,
  isPlaying,
  playbackRate,
  onChangeSpeed,
  onOpenSpinPad,
  onShoot,
  onTogglePlay,
  onScrub,
  onCyclePlaybackRate,
  onReAim,
  onKeepResult,
  onSaveAsNextFrame,
}: ShotLabBarProps) {
  // REPLAY & SCRUBBER STATE
  if (simulation) {
    const duration = Math.max(0.05, simulation.duration);
    return (
      <div
        data-testid="shot-replay-bar"
        className="flex-shrink-0 z-30 px-2 sm:px-4 pb-[max(0.55rem,env(safe-area-inset-bottom))] pt-1"
      >
        <div className="mx-auto max-w-3xl rounded-2xl bg-zinc-900/95 border border-sky-400/35 backdrop-blur-md shadow-2xl px-3 py-2 space-y-2">
          {/* Row 1: Play/Pause + Timeline Forward/Reverse Scrubber + Slow-Mo Rate */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
              className="w-9 h-9 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 flex items-center justify-center flex-shrink-0 shadow-sm transition-colors"
            >
              {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
            </button>

            <div className="flex-1 flex flex-col gap-0.5 min-w-0">
              <input
                type="range"
                aria-label="Scrub shot timeline forward or reverse"
                min={0}
                max={duration}
                step={0.01}
                value={Math.min(currentTime, duration)}
                onChange={(e) => onScrub(parseFloat(e.target.value))}
                className="w-full h-2 accent-emerald-400 cursor-pointer"
              />
              <div className="flex items-center justify-between text-[10px] text-zinc-400 tabular-nums px-0.5">
                <span>{currentTime.toFixed(2)}s</span>
                <span className="text-sky-300 font-medium">Scrub Forward / Reverse</span>
                <span>{duration.toFixed(2)}s</span>
              </div>
            </div>

            <button
              type="button"
              onClick={onCyclePlaybackRate}
              title="Toggle Slow-Motion Speed"
              className="h-9 px-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-xs font-bold text-sky-200 tabular-nums flex-shrink-0"
            >
              {playbackRate}×
            </button>
          </div>

          {/* Row 2: Pocketed Summary + Re-Aim / Keep / + Next Shot */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 min-w-0">
              {simulation.scratched && (
                <span className="px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-400/40 text-rose-200 text-[11px] font-bold">
                  SCRATCH
                </span>
              )}
              {simulation.pocketed.filter((p) => p.ballType !== 'cue').length > 0 ? (
                <div className="flex items-center gap-1">
                  <span className="text-[11px] text-emerald-300 font-medium">Pocketed:</span>
                  {simulation.pocketed
                    .filter((p) => p.ballType !== 'cue')
                    .map((p) => (
                      <svg key={p.id} width="20" height="20" viewBox="-12 -12 24 24">
                        <Ball ballType={p.ballType} radius={10} ballStyle={ballStyleId} showShadow={false} />
                      </svg>
                    ))}
                </div>
              ) : (
                !simulation.scratched && (
                  <span className="text-[11px] text-zinc-400">No balls pocketed</span>
                )
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onReAim}
                className="h-8 px-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-zinc-200 text-xs font-medium flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Re-Aim</span>
              </button>
              <button
                type="button"
                onClick={onKeepResult}
                className="h-8 px-2.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 text-xs font-semibold flex items-center gap-1"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Keep</span>
              </button>
              <button
                type="button"
                onClick={onSaveAsNextFrame}
                className="h-8 px-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-bold flex items-center gap-1"
              >
                <CopyPlus className="w-3.5 h-3.5" />
                <span>+ Next Shot</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // AIMING & SHOT SETUP STATE
  return (
    <div
      data-testid="shot-aim-bar"
      className="flex-shrink-0 z-30 px-2 sm:px-4 pb-[max(0.55rem,env(safe-area-inset-bottom))] pt-1"
    >
      <div className="mx-auto max-w-3xl rounded-2xl bg-zinc-900/95 border border-emerald-500/35 backdrop-blur-md shadow-2xl px-2.5 sm:px-3 py-2 flex items-center justify-between gap-2">
        {/* Mini Cue-Ball Contact Trigger */}
        <button
          type="button"
          onClick={onOpenSpinPad}
          title="Adjust English / Follow / Draw contact point"
          className="flex items-center gap-2 px-2 py-1 rounded-xl bg-zinc-950/80 hover:bg-zinc-800 border border-white/10 transition-colors flex-shrink-0"
        >
          <svg width="30" height="30" viewBox="-16 -16 32 32">
            <circle cx="0" cy="0" r="14" fill="#faf7ef" stroke="rgba(255,255,255,0.35)" strokeWidth="1.2" />
            <line x1="-10" y1="0" x2="10" y2="0" stroke="rgba(0,0,0,0.18)" strokeWidth="0.8" />
            <line x1="0" y1="-10" x2="0" y2="10" stroke="rgba(0,0,0,0.18)" strokeWidth="0.8" />
            <circle cx={cueTip.tipX * 13} cy={-cueTip.tipY * 13} r="3.4" fill="#dc2626" />
          </svg>
          <div className="text-left leading-tight">
            <div className="text-[11px] font-semibold text-white whitespace-nowrap">
              {describeCueTip(cueTip.tipX, cueTip.tipY)}
            </div>
            <div className="text-[10px] text-emerald-300">Tap for Spin</div>
          </div>
        </button>

        {/* Speed 1-5 Selector */}
        <div className="flex items-center gap-1 flex-1 justify-center max-w-[230px]">
          <span className="hidden sm:inline text-[11px] text-zinc-400 mr-1 whitespace-nowrap">
            {SPEED_LABELS[cueTip.speed]}
          </span>
          {([1, 2, 3, 4, 5] as CueSpeed[]).map((spd) => (
            <button
              key={spd}
              type="button"
              onClick={() => onChangeSpeed(spd)}
              title={`Speed ${spd}: ${SPEED_LABELS[spd]}`}
              className={`w-8 h-8 sm:w-8 sm:h-8 rounded-lg text-xs font-bold transition-colors ${
                cueTip.speed === spd
                  ? 'bg-emerald-500 text-zinc-950 shadow-sm'
                  : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-white/10'
              }`}
            >
              {spd}
            </button>
          ))}
        </div>

        {/* Big Thumb-Friendly SHOOT Button */}
        <button
          type="button"
          data-testid="shoot-action-button"
          onClick={onShoot}
          disabled={!hasCueBall}
          className="h-10 px-4 sm:px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 text-xs sm:text-sm font-extrabold flex items-center gap-1.5 shadow-lg shadow-emerald-950/50 flex-shrink-0 transition-all active:scale-95"
        >
          <Zap className="w-4 h-4 fill-current" />
          <span>SHOOT</span>
        </button>
      </div>
    </div>
  );
}
