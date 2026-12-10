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
import { describeCueElevation, describeCueTip, getSpeedColor } from '@/lib/geometry';
import Ball from './Ball';
import SpeedSlider from './SpeedSlider';

interface ShotLabBarProps {
  cueTip: CueTipState;
  ballStyleId: BallStyleId;
  hasCueBall: boolean;
  /** Active simulation result once the user has hit Shoot (null while aiming) */
  simulation: ShotSimulationResult | null;
  currentTime: number;
  isPlaying: boolean;
  playbackRate: 0.25 | 0.5 | 1;
  onChangeSpeed: (speed: CueSpeed, speedFine: number) => void;
  onOpenSpinPad: () => void;
  onShoot: () => void;
  onTogglePlay: () => void;
  onScrub: (t: number) => void;
  onCyclePlaybackRate: () => void;
  onReAim: () => void;
  onKeepResult: () => void;
  onSaveAsNextFrame: () => void;
  /**
   * Single-row variant that sits inside the bottom dock on short landscape
   * phones, so the Shot Lab never covers the table.
   */
  inline?: boolean;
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
  inline = false,
}: ShotLabBarProps) {
  // REPLAY & SCRUBBER STATE
  if (simulation) {
    const duration = Math.max(0.05, simulation.duration);
    const potted = simulation.pocketed.filter((p) => p.ballType !== 'cue');

    if (inline) {
      return (
        <div
          data-testid="shot-replay-bar"
          className="h-11 px-1 rounded-2xl bg-zinc-950/85 border border-sky-400/35 backdrop-blur-xl shadow-xl flex items-center gap-1.5"
        >
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
            className="w-9 h-9 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 flex items-center justify-center flex-shrink-0"
          >
            {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
          </button>
          <input
            type="range"
            aria-label="Scrub shot timeline forward or reverse"
            min={0}
            max={duration}
            step={0.01}
            value={Math.min(currentTime, duration)}
            onChange={(e) => onScrub(parseFloat(e.target.value))}
            className="flex-1 min-w-[70px] h-9 accent-emerald-400 cursor-pointer"
          />
          <button
            type="button"
            onClick={onCyclePlaybackRate}
            title="Slow motion"
            className="h-9 px-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-xs font-bold text-sky-200 tabular-nums flex-shrink-0"
          >
            {playbackRate}×
          </button>
          {simulation.scratched && (
            <span className="px-1.5 py-0.5 rounded-full bg-rose-500/20 border border-rose-400/40 text-rose-200 text-[10px] font-bold flex-shrink-0">
              SCRATCH
            </span>
          )}
          {potted.length > 0 && (
            <div className="flex items-center flex-shrink-0 -space-x-1">
              {potted.slice(0, 4).map((p) => (
                <svg key={p.id} width="20" height="20" viewBox="-12 -12 24 24">
                  <Ball ballType={p.ballType} radius={10} ballStyle={ballStyleId} showShadow={false} />
                </svg>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={onReAim}
            title="Aim again"
            aria-label="Aim again"
            className="h-9 w-9 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-zinc-200 flex items-center justify-center flex-shrink-0"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onKeepResult}
            title="Keep where the balls stopped"
            aria-label="Keep result"
            className="h-9 w-9 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 flex items-center justify-center flex-shrink-0"
          >
            <Check className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onSaveAsNextFrame}
            title="Save as the next shot"
            className="h-9 px-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-bold flex items-center gap-1 flex-shrink-0"
          >
            <CopyPlus className="w-3.5 h-3.5" />
            <span>Next</span>
          </button>
        </div>
      );
    }

    return (
      <div data-testid="shot-replay-bar" className="flex-shrink-0 z-30 px-2 sm:px-4">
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
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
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
                  <span className="text-[11px] text-zinc-400 truncate">Nothing potted</span>
                )
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-shrink-0">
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
  const speedFine = cueTip.speedFine ?? cueTip.speed;
  const speedColor = getSpeedColor(speedFine);
  const elevDeg = Math.round(cueTip.elevationDeg ?? 5);
  const isElevated = elevDeg > 12;
  const darkTextOnPower = speedFine < 4.55;

  if (inline) {
    return (
      <div
        data-testid="shot-aim-bar"
        className="h-11 px-1 rounded-2xl bg-zinc-950/85 border border-white/12 backdrop-blur-xl shadow-xl flex items-center gap-2"
      >
        <button
          type="button"
          data-testid="shot-spin-trigger"
          onClick={onOpenSpinPad}
          title="Spin and cue angle"
          aria-label="Spin and cue angle"
          className={`h-9 px-1.5 rounded-xl border flex items-center gap-1 flex-shrink-0 ${
            isElevated
              ? 'bg-amber-500/15 border-amber-400/45 text-amber-300'
              : 'bg-zinc-900 border-white/10 text-emerald-300'
          }`}
        >
          <svg width="26" height="26" viewBox="-16 -16 32 32" className="flex-shrink-0">
            <circle cx="0" cy="0" r="14" fill="#faf7ef" stroke="rgba(255,255,255,0.35)" strokeWidth="1.2" />
            <circle cx={cueTip.tipX * 13} cy={-cueTip.tipY * 13} r="3.4" fill="#dc2626" />
          </svg>
          <span className="text-[10.5px] font-bold tabular-nums">{elevDeg}°</span>
        </button>
        <span
          className="text-xs font-extrabold tabular-nums w-7 text-center flex-shrink-0"
          style={{ color: speedColor }}
        >
          {speedFine.toFixed(1)}
        </span>
        <div className="flex-1 min-w-[80px]">
          <SpeedSlider trackOnly speedFine={speedFine} onChange={onChangeSpeed} />
        </div>
        <button
          type="button"
          data-testid="shoot-action-button"
          onClick={onShoot}
          disabled={!hasCueBall}
          style={{
            backgroundColor: speedColor,
            color: darkTextOnPower ? '#090b0f' : '#ffffff',
          }}
          className="h-9 px-3.5 rounded-xl hover:brightness-110 disabled:opacity-40 text-xs font-extrabold flex items-center gap-1.5 flex-shrink-0 active:scale-95"
        >
          <Zap className="w-4 h-4 fill-current" />
          <span>SHOOT</span>
        </button>
      </div>
    );
  }

  return (
    <div data-testid="shot-aim-bar" className="flex-shrink-0 z-30 px-2 sm:px-4">
      <div className="mx-auto max-w-3xl rounded-2xl bg-zinc-900/95 border border-white/15 backdrop-blur-md shadow-2xl px-2 sm:px-3 py-2 flex items-center justify-between gap-2">
        {/* Mini Cue-Ball Contact & Elevation Trigger */}
        <button
          type="button"
          data-testid="shot-spin-trigger"
          onClick={onOpenSpinPad}
          title="Adjust English, Follow/Draw & Cue Elevation"
          className={`flex items-center gap-1.5 sm:gap-2 px-2 py-1.5 rounded-xl border transition-colors min-w-0 flex-shrink ${
            isElevated
              ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/45'
              : 'bg-zinc-950/80 hover:bg-zinc-800 border-white/10'
          }`}
        >
          <svg width="28" height="28" viewBox="-16 -16 32 32" className="flex-shrink-0">
            <circle cx="0" cy="0" r="14" fill="#faf7ef" stroke="rgba(255,255,255,0.35)" strokeWidth="1.2" />
            <line x1="-10" y1="0" x2="10" y2="0" stroke="rgba(0,0,0,0.18)" strokeWidth="0.8" />
            <line x1="0" y1="-10" x2="0" y2="10" stroke="rgba(0,0,0,0.18)" strokeWidth="0.8" />
            <circle cx={cueTip.tipX * 13} cy={-cueTip.tipY * 13} r="3.4" fill="#dc2626" />
          </svg>
          <div className="text-left leading-tight min-w-0">
            <div className="text-[10.5px] sm:text-[11px] font-semibold text-white whitespace-nowrap max-w-[78px] sm:max-w-[115px] truncate">
              {describeCueTip(cueTip.tipX, cueTip.tipY)}
            </div>
            <div
              className={`text-[9.5px] sm:text-[10px] font-semibold whitespace-nowrap truncate ${
                isElevated ? 'text-amber-300' : 'text-emerald-300'
              }`}
            >
              {isElevated ? `${elevDeg}° ${describeCueElevation(elevDeg)}` : `${elevDeg}° · Spin`}
            </div>
          </div>
        </button>

        {/* Continuous Color-Coded Fine Speed Slider + 1-5 Detents */}
        <div className="flex-1 min-w-[112px] max-w-[260px]">
          <SpeedSlider
            compact
            speedFine={speedFine}
            onChange={onChangeSpeed}
          />
        </div>

        {/* Big Thumb-Friendly Power-Tinted SHOOT Button */}
        <button
          type="button"
          data-testid="shoot-action-button"
          onClick={onShoot}
          disabled={!hasCueBall}
          style={{
            backgroundColor: speedColor,
            color: darkTextOnPower ? '#090b0f' : '#ffffff',
            boxShadow: `0 6px 20px ${speedColor}44`,
          }}
          className="h-11 px-3.5 sm:px-5 rounded-xl hover:brightness-110 disabled:opacity-40 text-xs sm:text-sm font-extrabold flex items-center gap-1.5 flex-shrink-0 transition-all active:scale-95"
        >
          <Zap className="w-4 h-4 fill-current" />
          <span>SHOOT</span>
        </button>
      </div>
    </div>
  );
}
