import {
  Check,
  ChevronUp,
  CopyPlus,
  EyeOff,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Route,
  ScanEye,
} from 'lucide-react';
import CueIcon from '@/components/CueIcon';
import type {
  BallStyleId,
  ClothSpeedId,
  CueSpeed,
  CueTipState,
  ShotCueMode,
  ShotSimulationResult,
} from '@/types/tangent';
import { describeCueElevation, describeCueTip, getSpeedColor } from '@/lib/geometry';
import Ball from './Ball';
import AimDial from './AimDial';
import { PATH_MODE_LABELS, type PathMode } from '@/lib/storage';
import SpeedSlider from './SpeedSlider';

/** Temporarily takes the header's place so the path and pockets stay clear. */
export function CuePullMeter({ speed }: { speed: number | null }) {
  const color = speed == null ? '#ebd3a0' : getSpeedColor(speed);
  return (
    <div className="tg-top pointer-events-none justify-center" data-testid="cue-pull-meter">
      <div className="w-full max-w-sm rounded-xl bg-[#0e0d0b]/95 px-3 py-1.5">
        <div className="flex items-baseline justify-between gap-2 text-xs font-bold">
          <span>{speed == null ? 'Pull back to shoot' : 'Release to shoot'}</span>
          <span className="text-[11px] font-medium text-zinc-300">
            {speed == null ? 'Release to cancel' : 'Slide forward to cancel'}
          </span>
          <span className="tabular-nums" style={{ color }}>{speed?.toFixed(1) ?? '–'} / 5</span>
        </div>
        <div className="mt-1.5 h-1.5 rounded-full bg-white/15 overflow-hidden">
          <div className="h-full rounded-full" style={{ width: `${(speed ?? 0) * 20}%`, backgroundColor: color }} />
        </div>
      </div>
    </div>
  );
}

interface ShotLabBarProps {
  cueTip: CueTipState;
  ballStyleId: BallStyleId;
  hasCueBall: boolean;
  clothSpeedId?: ClothSpeedId;
  hasObstacleAhead?: boolean;
  /** Active simulation result once the user has hit Shoot (null while aiming) */
  simulation: ShotSimulationResult | null;
  currentTime: number;
  isPlaying: boolean;
  playbackRate: 0.25 | 0.5 | 1;
  onChangeSpeed: (speed: CueSpeed, speedFine: number) => void;
  onCycleClothSpeed?: () => void;
  /** How much of the ball paths is drawn, and the tap that cycles it */
  pathMode?: PathMode;
  onCyclePathMode?: () => void;
  /** Fine-aim dial: turn the aim line by a fraction of a degree */
  onNudgeAim?: (deg: number) => void;
  onChangeShotMode?: (mode: ShotCueMode) => void;
  onPlaceCueBall?: () => void;
  onProjectToAr?: () => void;
  onOpenSpinPad: () => void;
  onShoot: () => void;
  onTogglePlay: () => void;
  onScrub: (t: number) => void;
  onCyclePlaybackRate: () => void;
  onReAim: () => void;
  onKeepResult: () => void;
  onSaveAsNextFrame: () => void;
  /** Game Mode: live shot rolling (auto-advances when balls settle, with optional fast-forward) */
  matchRolling?: { onSkip: () => void };
  /** Game Mode: reviewing a recorded shot snapshot */
  matchReview?: { label: string; onReshoot: () => void; onBackToLive: () => void };
  /**
   * Single-row variant that sits inside the bottom dock on short landscape
   * phones, so the Shot Lab never covers the table.
   */
  inline?: boolean;
  /**
   * After a shot, tapping away from the replay panel tucks it into a slim pill so the
   * whole table shows. Only applies to the stacked (portrait) replay panel.
   */
  collapsed?: boolean;
  onExpand?: () => void;
}

const CLOTH_SHORT_LABELS: Record<ClothSpeedId, string> = {
  fast: 'Fast',
  medium: 'Med',
  slow: 'Slow',
};

export default function ShotLabBar({
  cueTip,
  ballStyleId,
  hasCueBall,
  clothSpeedId,
  hasObstacleAhead = false,
  pathMode = 'full',
  onCyclePathMode,
  onNudgeAim,
  simulation,
  currentTime,
  isPlaying,
  playbackRate,
  onChangeSpeed,
  onCycleClothSpeed,
  onChangeShotMode,
  onPlaceCueBall,
  onProjectToAr,
  onOpenSpinPad,
  onShoot,
  onTogglePlay,
  onScrub,
  onCyclePlaybackRate,
  onReAim,
  onKeepResult,
  onSaveAsNextFrame,
  matchRolling,
  matchReview,
  inline = false,
  collapsed = false,
  onExpand,
}: ShotLabBarProps) {
  // REPLAY & SCRUBBER STATE
  if (simulation) {
    const duration = Math.max(0.05, simulation.duration);
    const potted = simulation.pocketed.filter((p) => p.ballType !== 'cue');
    const jumpedOffTable = Boolean(simulation.jumpedOffTable);
    const jumpCleared = (simulation.clearedBallIds?.length ?? 0) > 0 && !simulation.scratched;

    if (matchRolling) {
      const progressPct = Math.max(0, Math.min(100, (currentTime / duration) * 100));
      return (
        <div
          data-testid="match-rolling-pill"
          className="flex-shrink-0 z-30 px-2 sm:px-4 flex justify-center"
        >
          <div className="h-9 px-2.5 rounded-full bg-zinc-950/78 border border-emerald-400/35 backdrop-blur-md shadow-xl flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <div className="w-24 sm:w-32 h-1.5 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-[width] duration-75"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <button
              type="button"
              data-testid="match-skip-roll"
              onClick={matchRolling.onSkip}
              className="h-6 px-2 rounded-full bg-white/10 hover:bg-white/20 text-[10.5px] font-bold text-zinc-200"
            >
              Skip
            </button>
          </div>
        </div>
      );
    }

    if (matchReview) {
      return (
        <div
          data-testid="match-snapshot-replay-bar"
          className="flex-shrink-0 z-30 px-2 sm:px-4"
        >
          <div className="mx-auto max-w-3xl rounded-2xl bg-zinc-950/88 border border-amber-300/40 backdrop-blur-xl shadow-2xl px-2.5 py-2 space-y-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
                className="w-9 h-9 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 flex items-center justify-center flex-shrink-0"
              >
                {isPlaying ? (
                  <Pause className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                )}
              </button>
              <div className="flex-1 flex flex-col gap-0.5 min-w-0">
                <input
                  type="range"
                  aria-label="Scrub recorded shot replay"
                  min={0}
                  max={duration}
                  step={0.01}
                  value={Math.min(currentTime, duration)}
                  onChange={(e) => onScrub(parseFloat(e.target.value))}
                  className="w-full h-2 accent-amber-300 cursor-pointer"
                />
                <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400 tabular-nums">
                  <span>{currentTime.toFixed(2)}s</span>
                  <span className="truncate font-semibold text-amber-200">{matchReview.label}</span>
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
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                data-testid="match-replay-reshoot"
                onClick={matchReview.onReshoot}
                className="h-8 px-3 rounded-xl bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/45 text-amber-200 text-xs font-bold flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Re-shoot from here</span>
              </button>
              <button
                type="button"
                data-testid="match-replay-back-live"
                onClick={matchReview.onBackToLive}
                className="h-8 px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-extrabold"
              >
                Back to Live
              </button>
            </div>
          </div>
        </div>
      );
    }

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
            {isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>
          <input
            type="range"
            aria-label="Scrub shot timeline forward or reverse"
            min={0}
            max={duration}
            step={0.01}
            value={Math.min(currentTime, duration)}
            onChange={(e) => onScrub(parseFloat(e.target.value))}
            className="flex-1 min-w-[60px] h-9 accent-emerald-400 cursor-pointer"
          />
          <button
            type="button"
            onClick={onCyclePlaybackRate}
            title="Slow motion"
            className="h-9 px-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-xs font-bold text-sky-200 tabular-nums flex-shrink-0"
          >
            {playbackRate}×
          </button>
          {jumpedOffTable ? (
            <span className="px-1.5 py-0.5 rounded-full bg-rose-500/25 border border-rose-400/50 text-rose-200 text-[10px] font-extrabold flex-shrink-0 whitespace-nowrap">
              FOUL · OFF TABLE
            </span>
          ) : (
            simulation.scratched && (
              <span className="px-1.5 py-0.5 rounded-full bg-rose-500/20 border border-rose-400/40 text-rose-200 text-[10px] font-bold flex-shrink-0">
                SCRATCH
              </span>
            )
          )}
          {jumpCleared && (
            <span className="px-1.5 py-0.5 rounded-full bg-violet-500/25 border border-emerald-400/50 text-emerald-200 text-[10px] font-extrabold flex-shrink-0 whitespace-nowrap">
              JUMP CLEAR ✓
            </span>
          )}
          {potted.length > 0 && (
            <div className="flex items-center flex-shrink-0 -space-x-1">
              {potted.slice(0, 4).map((p) => (
                <svg key={p.id} width="20" height="20" viewBox="-12 -12 24 24">
                  <Ball
                    ballType={p.ballType}
                    radius={10}
                    ballStyle={ballStyleId}
                    showShadow={false}
                  />
                </svg>
              ))}
            </div>
          )}
          {onProjectToAr && (
            <button
              type="button"
              data-testid="replay-project-ar-button"
              onClick={onProjectToAr}
              title="Project shot onto real table in AR"
              aria-label="Project shot in AR"
              className="h-9 px-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-xs font-bold flex items-center gap-1 flex-shrink-0"
            >
              <ScanEye className="w-3.5 h-3.5" />
              <span>AR</span>
            </button>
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

    const outcomeBadges = (
      <>
        {jumpedOffTable ? (
          <span className="px-1.5 py-px rounded-full bg-rose-500/25 border border-rose-400/50 text-rose-200 text-[10px] font-extrabold whitespace-nowrap">
            FOUL · OFF TABLE
          </span>
        ) : (
          simulation.scratched && (
            <span className="px-1.5 py-px rounded-full bg-rose-500/20 border border-rose-400/40 text-rose-200 text-[10px] font-bold">
              SCRATCH
            </span>
          )
        )}
        {jumpCleared && (
          <span className="px-1.5 py-px rounded-full bg-violet-500/25 border border-emerald-400/50 text-emerald-200 text-[10px] font-extrabold whitespace-nowrap">
            JUMP CLEAR ✓
          </span>
        )}
        {potted.length > 0 ? (
          <span className="flex items-center flex-shrink-0 -space-x-0.5" title="Pocketed">
            {potted.slice(0, 6).map((p) => (
              <svg key={p.id} width="16" height="16" viewBox="-12 -12 24 24">
                <Ball ballType={p.ballType} radius={10} ballStyle={ballStyleId} showShadow={false} />
              </svg>
            ))}
            {potted.length > 6 && (
              <span className="pl-1.5 text-[10px] font-bold text-emerald-300">
                +{potted.length - 6}
              </span>
            )}
          </span>
        ) : (
          !simulation.scratched &&
          !jumpedOffTable &&
          !jumpCleared && <span className="text-[10px] text-zinc-400">Nothing potted</span>
        )}
      </>
    );

    // Tucked away: one slim pill, the whole table stays in view
    if (collapsed) {
      const progressPct = Math.max(0, Math.min(100, (currentTime / duration) * 100));
      if (isPlaying) {
        return (
          <div
            data-testid="shot-replay-pill"
            data-popover="shot"
            className="flex-shrink-0 z-30 px-2 sm:px-4 flex justify-center"
          >
            <div className="h-9 px-1.5 rounded-full bg-zinc-950/68 border border-sky-400/30 backdrop-blur-md shadow-xl flex items-center gap-2">
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label="Pause replay"
                className="w-7 h-7 rounded-full bg-emerald-500/90 hover:bg-emerald-400 text-zinc-950 flex items-center justify-center flex-shrink-0"
              >
                <Pause className="w-3.5 h-3.5 fill-current" />
              </button>
              <div className="w-20 sm:w-28 h-1.5 rounded-full bg-white/15 overflow-hidden flex-shrink-0">
                <div
                  className="h-full bg-emerald-400 transition-[width] duration-75"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span className="tabular-nums text-[10.5px] font-semibold text-zinc-200">
                {currentTime.toFixed(1)}s
              </span>
              <button
                type="button"
                data-testid="shot-replay-expand"
                onClick={onExpand}
                aria-label="Show shot menu"
                title="Expand replay controls"
                className="w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center text-sky-300 flex-shrink-0"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
            </div>
          </div>
        );
      }

      return (
        <div
          data-testid="shot-replay-pill"
          data-popover="shot"
          className="flex-shrink-0 z-30 px-2 sm:px-4 flex justify-center"
        >
          <div className="h-10 px-1.5 rounded-full bg-zinc-950/86 border border-sky-400/35 backdrop-blur-md shadow-2xl flex items-center gap-1">
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label="Play replay"
              className="w-8 h-8 rounded-full bg-emerald-500 hover:bg-emerald-400 text-zinc-950 flex items-center justify-center flex-shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            </button>
            <button
              type="button"
              data-testid="shot-replay-expand"
              onClick={onExpand}
              aria-label="Show shot menu"
              className="h-8 pl-1.5 pr-2 rounded-full hover:bg-white/10 flex items-center gap-1.5 text-[11px] font-semibold text-zinc-200"
            >
              {outcomeBadges}
              <ChevronUp className="w-3.5 h-3.5 text-sky-300 flex-shrink-0" />
            </button>
            <button
              type="button"
              data-testid="shot-pill-reaim"
              onClick={onReAim}
              aria-label="Re-Aim"
              title="Re-Aim"
              className="w-8 h-8 rounded-full bg-zinc-800/90 hover:bg-zinc-700 border border-white/10 text-zinc-200 flex items-center justify-center flex-shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              data-testid="shot-pill-keep"
              onClick={onKeepResult}
              aria-label="Keep result"
              title="Keep ball positions"
              className="w-8 h-8 rounded-full bg-sky-500/25 hover:bg-sky-500/35 border border-sky-400/45 text-sky-200 flex items-center justify-center flex-shrink-0"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        data-testid="shot-replay-bar"
        data-popover="shot"
        className="flex-shrink-0 z-30 px-2 sm:px-4"
      >
        <div className="mx-auto max-w-3xl min-h-[96px] rounded-2xl bg-zinc-950/86 border border-sky-400/35 backdrop-blur-xl shadow-2xl px-2 sm:px-3 py-1.5 flex flex-col justify-center gap-2">
          {/* Row 1: Play/Pause + Timeline Scrubber (times + outcome underneath) + Slow-Mo Rate */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
              className="w-9 h-9 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 flex items-center justify-center flex-shrink-0 shadow-sm transition-colors"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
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
              <div className="flex items-center justify-between gap-1.5 text-[10px] text-zinc-400 tabular-nums px-0.5 h-[18px]">
                <span className="flex-shrink-0">{currentTime.toFixed(2)}s</span>
                <span className="flex-1 min-w-0 flex items-center justify-center gap-1 overflow-hidden">
                  {outcomeBadges}
                </span>
                <span className="flex-shrink-0">{duration.toFixed(2)}s</span>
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

          {/* Row 2: AR / Re-Aim / Keep / + Next Shot (always one row, even on narrow phones) */}
          <div className="flex items-center gap-1.5 sm:justify-end">
            {onProjectToAr && (
              <button
                type="button"
                data-testid="replay-project-ar-button"
                onClick={onProjectToAr}
                title="Project this layout onto a real table in AR"
                className="h-8 px-2 rounded-xl bg-emerald-500/18 hover:bg-emerald-500/28 border border-emerald-400/40 text-emerald-200 text-xs font-semibold flex items-center justify-center gap-1 flex-shrink-0"
              >
                <ScanEye className="w-3.5 h-3.5" />
                <span>AR</span>
              </button>
            )}
            <button
              type="button"
              onClick={onReAim}
              className="h-8 px-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-white/10 text-zinc-200 text-xs font-medium flex items-center justify-center gap-1 flex-1 sm:flex-none whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5 flex-shrink-0" />
              <span>Re-Aim</span>
            </button>
            <button
              type="button"
              onClick={onKeepResult}
              className="h-8 px-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 text-xs font-semibold flex items-center justify-center gap-1 flex-1 sm:flex-none whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5 flex-shrink-0" />
              <span>Keep</span>
            </button>
            <button
              type="button"
              onClick={onSaveAsNextFrame}
              className="h-8 px-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-bold flex items-center justify-center gap-1 flex-[1.4] sm:flex-none whitespace-nowrap"
            >
              <CopyPlus className="w-3.5 h-3.5 flex-shrink-0" />
              <span>+ Next Shot</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // AIMING & SHOT SETUP STATE
  const speedFine = cueTip.speedFine ?? cueTip.speed;
  const speedColor = getSpeedColor(speedFine);
  const elevDeg = Math.round(cueTip.elevationDeg ?? 5);
  const shotMode: ShotCueMode = cueTip.shotMode ?? 'standard';
  const isElevated = elevDeg > 12 || shotMode !== 'standard';
  const darkTextOnPower = speedFine < 4.55;
  const suggestJumpOver = hasObstacleAhead && shotMode === 'standard';

  const handleShotModeTap = () => {
    if (!onChangeShotMode) return;
    if (suggestJumpOver) {
      onChangeShotMode('jump');
      return;
    }
    const nextMode: ShotCueMode =
      shotMode === 'standard' ? 'jump' : shotMode === 'jump' ? 'masse' : 'standard';
    onChangeShotMode(nextMode);
  };

  const shotModeLabel = suggestJumpOver
    ? 'Jump over?'
    : shotMode === 'jump'
      ? 'Jump'
      : shotMode === 'masse'
        ? 'Massé'
        : 'Normal';

  if (inline) {
    return (
      <div
        data-testid="shot-aim-bar"
        className="h-11 px-1 rounded-2xl bg-zinc-950/85 border border-white/12 backdrop-blur-xl shadow-xl flex items-center gap-1.5"
      >
        <button
          type="button"
          data-testid="shot-spin-trigger"
          onClick={onOpenSpinPad}
          title="Spin and cue angle"
          aria-label="Spin and cue angle"
          className={`h-9 px-1.5 rounded-xl border flex items-center gap-1 flex-shrink-0 ${
            shotMode === 'jump'
              ? 'bg-violet-500/20 border-violet-400/50 text-violet-200'
              : isElevated
                ? 'bg-amber-500/15 border-amber-400/45 text-amber-300'
                : 'bg-zinc-900 border-white/10 text-emerald-300'
          }`}
        >
          <svg width="24" height="24" viewBox="-16 -16 32 32" className="flex-shrink-0">
            <circle
              cx="0"
              cy="0"
              r="14"
              fill="#faf7ef"
              stroke="rgba(255,255,255,0.35)"
              strokeWidth="1.2"
            />
            <circle
              cx={cueTip.tipX * 13}
              cy={-cueTip.tipY * 13}
              r="3.4"
              fill={shotMode === 'jump' ? '#7c3aed' : '#dc2626'}
            />
          </svg>
          <span className="text-[10px] font-bold tabular-nums">{elevDeg}°</span>
        </button>

        {onChangeShotMode && (
          <button
            type="button"
            data-testid="shot-mode-cycle-button"
            onClick={handleShotModeTap}
            title="Cycle Normal / Jump / Massé shot mode"
            className={`h-9 px-2 rounded-xl border text-[10.5px] font-bold whitespace-nowrap flex-shrink-0 transition-all ${
              suggestJumpOver
                ? 'bg-violet-500/30 border-violet-300 text-violet-100 animate-pulse shadow-[0_0_12px_rgba(168,85,247,0.5)]'
                : shotMode === 'jump'
                  ? 'bg-violet-500 text-white border-violet-300'
                  : shotMode === 'masse'
                    ? 'bg-amber-400 text-zinc-950 border-amber-200'
                    : 'bg-zinc-900 border-white/10 text-zinc-300 hover:text-white'
            }`}
          >
            {shotModeLabel}
          </button>
        )}

        {clothSpeedId && onCycleClothSpeed && (
          <button
            type="button"
            data-testid="shot-cloth-speed-button"
            onClick={onCycleClothSpeed}
            title="Cycle cloth speed (Fast / Medium / Slow)"
            className="h-9 px-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-[10px] font-semibold text-zinc-300 whitespace-nowrap flex-shrink-0"
          >
            {CLOTH_SHORT_LABELS[clothSpeedId]}
          </button>
        )}

        <span
          className="text-xs font-extrabold tabular-nums w-7 text-center flex-shrink-0"
          style={{ color: speedColor }}
        >
          {speedFine.toFixed(1)}
        </span>
        <div className="flex-1 min-w-[68px]">
          <SpeedSlider trackOnly speedFine={speedFine} onChange={onChangeSpeed} />
        </div>

        {!hasCueBall && onPlaceCueBall ? (
          <button
            type="button"
            data-testid="place-cue-ball-button"
            onClick={onPlaceCueBall}
            className="h-9 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-extrabold flex items-center gap-1 flex-shrink-0 active:scale-95"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>Cue Ball</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="shoot-action-button"
            onClick={onShoot}
            disabled={!hasCueBall}
            style={{
              backgroundColor: speedColor,
              color: darkTextOnPower ? '#0e0d0b' : '#ffffff',
            }}
            className="h-9 px-3.5 rounded-xl hover:brightness-110 disabled:opacity-40 text-xs font-extrabold flex items-center gap-1.5 flex-shrink-0 active:scale-95"
          >
            <CueIcon className="w-4 h-4" />
            <span>SHOOT</span>
          </button>
        )}
      </div>
    );
  }

  const fullTipLabel = describeCueTip(cueTip.tipX, cueTip.tipY);
  const compactTipLabel = fullTipLabel
    .replace('Center / Stun', 'Center')
    .replace('Right English', 'Right')
    .replace('Left English', 'Left');
  const fullElevLabel = describeCueElevation(elevDeg, shotMode);
  const compactElevLabel =
    shotMode === 'jump'
      ? `${elevDeg}° Jump`
      : shotMode === 'masse'
        ? `${elevDeg}° Massé`
        : isElevated
          ? `${elevDeg}° Swerve`
          : `${elevDeg}° · Spin`;

  return (
    <div data-testid="shot-aim-bar" data-popover="shot" className="flex-shrink-0 z-30 px-2 sm:px-4">
      <div className="mx-auto max-w-3xl min-h-[96px] rounded-2xl bg-zinc-950/82 border border-white/15 backdrop-blur-xl shadow-2xl px-2 sm:px-3 py-1.5 space-y-1">
        {/* Top Compact Chips Row: Fixed-width chips so cycling options NEVER resizes AimDial or clips text */}
        {(onChangeShotMode || (clothSpeedId && onCycleClothSpeed)) && (
          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            {onChangeShotMode ? (
              <button
                type="button"
                data-testid="shot-mode-cycle-button"
                onClick={handleShotModeTap}
                title="Tap to switch Normal / Jump / Massé"
                className={`h-8 w-[74px] px-1.5 flex-shrink-0 rounded-lg border text-[11.5px] font-semibold flex items-center justify-center gap-0.5 whitespace-nowrap transition-colors ${
                  suggestJumpOver
                    ? 'bg-amber-400/25 border-amber-300 text-amber-100 animate-pulse'
                    : shotMode === 'jump'
                      ? 'bg-sky-300 text-zinc-950 border-sky-200'
                      : shotMode === 'masse'
                        ? 'bg-amber-400 text-zinc-950 border-amber-200'
                        : 'bg-zinc-900 border-zinc-600 text-zinc-200'
                }`}
              >
                <span>{suggestJumpOver ? 'Jump?' : shotMode === 'jump' ? 'Jump' : shotMode === 'masse' ? 'Massé' : 'Normal'}</span>
              </button>
            ) : (
              <span />
            )}

            {onNudgeAim && hasCueBall ? <AimDial onNudge={onNudgeAim} /> : <span className="flex-1" />}

            {onCyclePathMode && (
              <button
                type="button"
                data-testid="shot-path-mode-button"
                onClick={onCyclePathMode}
                aria-label={`Ball paths: ${PATH_MODE_LABELS[pathMode]}. Tap to change`}
                title="Ball paths: guides, aim line only, or none"
                className={`h-8 w-[84px] px-1.5 flex-shrink-0 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                  pathMode === 'full'
                    ? 'bg-zinc-900 border-zinc-600 text-zinc-200'
                    : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                }`}
              >
                {pathMode === 'off' ? (
                  <EyeOff className="w-3.5 h-3.5 flex-shrink-0" />
                ) : (
                  <Route className="w-3.5 h-3.5 flex-shrink-0" />
                )}
                <span>{pathMode === 'full' ? 'Paths' : pathMode === 'aim' ? 'Aim only' : 'No lines'}</span>
              </button>
            )}

            {clothSpeedId && onCycleClothSpeed && (
              <button
                type="button"
                data-testid="shot-cloth-speed-button"
                onClick={onCycleClothSpeed}
                title="Cycle cloth speed (Fast / Medium / Slow)"
                className="h-8 w-[76px] px-1.5 flex-shrink-0 rounded-lg bg-zinc-900 border border-zinc-600 text-[11px] font-semibold text-zinc-200 flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
              >
                <span>{CLOTH_SHORT_LABELS[clothSpeedId]}</span>
                <span className="text-zinc-500">cloth</span>
              </button>
            )}
          </div>
        )}

        {/* Main Controls Row: Spin Trigger + Fine Speed Slider + SHOOT / + Cue Ball */}
        <div className="flex items-center justify-between gap-2">
          {/* Mini Cue-Ball Contact & Elevation Trigger */}
          <button
            type="button"
            data-testid="shot-spin-trigger"
            onClick={onOpenSpinPad}
            title={`${fullTipLabel} · ${fullElevLabel} — Adjust English, Follow/Draw, Jump & Cue Elevation`}
            className={`flex items-center gap-1.5 sm:gap-2 px-2 py-1.5 rounded-xl border transition-colors min-w-0 flex-shrink ${
              shotMode === 'jump'
                ? 'bg-violet-500/18 hover:bg-violet-500/28 border-violet-400/50'
                : isElevated
                  ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/45'
                  : 'bg-zinc-950/80 hover:bg-zinc-800 border-white/10'
            }`}
          >
            <svg width="28" height="28" viewBox="-16 -16 32 32" className="flex-shrink-0">
              <circle
                cx="0"
                cy="0"
                r="14"
                fill="#faf7ef"
                stroke="rgba(255,255,255,0.35)"
                strokeWidth="1.2"
              />
              <line
                x1="-10"
                y1="0"
                x2="10"
                y2="0"
                stroke="rgba(0,0,0,0.18)"
                strokeWidth="0.8"
              />
              <line
                x1="0"
                y1="-10"
                x2="0"
                y2="10"
                stroke="rgba(0,0,0,0.18)"
                strokeWidth="0.8"
              />
              <circle
                cx={cueTip.tipX * 13}
                cy={-cueTip.tipY * 13}
                r="3.4"
                fill={shotMode === 'jump' ? '#7c3aed' : '#dc2626'}
              />
            </svg>
            <div className="text-left leading-tight min-w-0">
              <div className="text-[10.5px] sm:text-[11px] font-semibold text-white whitespace-nowrap max-w-[98px] sm:max-w-[125px] truncate">
                <span className="sm:hidden">{compactTipLabel}</span>
                <span className="hidden sm:inline">{fullTipLabel}</span>
              </div>
              <div
                className={`text-[9.5px] sm:text-[10px] font-semibold whitespace-nowrap truncate ${
                  shotMode === 'jump'
                    ? 'text-violet-300'
                    : isElevated
                      ? 'text-amber-300'
                      : 'text-emerald-300'
                }`}
              >
                <span className="sm:hidden">{compactElevLabel}</span>
                <span className="hidden sm:inline">{fullElevLabel}</span>
              </div>
            </div>
          </button>

          {/* Continuous Color-Coded Fine Speed Slider + 1-5 Detents */}
          <div className="flex-1 min-w-[108px] max-w-[260px]">
            <SpeedSlider compact speedFine={speedFine} onChange={onChangeSpeed} />
          </div>

          {/* Prominent + Cue Ball (Ball in Hand) OR Power-Tinted SHOOT Button */}
          {!hasCueBall && onPlaceCueBall ? (
            <button
              type="button"
              data-testid="place-cue-ball-button"
              onClick={onPlaceCueBall}
              className="h-11 px-3 sm:px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs sm:text-sm font-extrabold flex items-center gap-1 flex-shrink-0 shadow-lg shadow-emerald-500/25 transition-all active:scale-95 whitespace-nowrap"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>Cue Ball</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="shoot-action-button"
              onClick={onShoot}
              disabled={!hasCueBall}
              style={{
                backgroundColor: speedColor,
                color: darkTextOnPower ? '#0e0d0b' : '#ffffff',
                boxShadow:
                  shotMode === 'jump'
                    ? `0 0 0 2px rgba(168,85,247,0.7), 0 6px 20px ${speedColor}44`
                    : `0 6px 20px ${speedColor}44`,
              }}
              className="h-11 px-3.5 sm:px-5 rounded-xl hover:brightness-110 disabled:opacity-40 text-xs sm:text-sm font-extrabold flex items-center gap-1.5 flex-shrink-0 transition-all active:scale-95"
            >
              <CueIcon className="w-4 h-4" />
              <span>SHOOT</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
