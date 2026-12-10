import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Camera,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  RotateCcw,
  ScanEye,
  X,
} from 'lucide-react';
import type { Drill, DrillProgress } from '@/types/tangent';
import type { DrillScanGrade } from '@/lib/table-scanner';
import { describeCueElevation, describeCueTip, SPEED_LABELS } from '@/lib/geometry';
import { BACK_PRIORITY, useBackDismiss } from '@/lib/back-stack';

interface DrillCoachBarProps {
  drill: Drill;
  stepIndex: number;
  showGuide: boolean;
  progress: DrillProgress;
  scanGrade?: DrillScanGrade | null;
  faded?: boolean;
  onSelectStep: (index: number) => void;
  onToggleGuide: () => void;
  onRecordMade: () => void;
  onRecordMissed: () => void;
  onResetStepBalls: () => void;
  onArSpotSetup: () => void;
  onScanAfterShot: () => void;
  onDismissGrade?: () => void;
  onExitDrill: () => void;
}

export default function DrillCoachBar({
  drill,
  stepIndex,
  showGuide,
  progress,
  scanGrade,
  faded = false,
  onSelectStep,
  onToggleGuide,
  onRecordMade,
  onRecordMissed,
  onResetStepBalls,
  onArSpotSetup,
  onScanAfterShot,
  onDismissGrade,
  onExitDrill,
}: DrillCoachBarProps) {
  const [expanded, setExpanded] = useState(false);
  const step = drill.steps[stepIndex] ?? drill.steps[0];
  const total = progress.made + progress.missed;
  const pct = total > 0 ? Math.round((progress.made / total) * 100) : null;
  const hasNextStep = stepIndex < drill.steps.length - 1;

  // Collapse popover automatically whenever switching to a different drill
  useEffect(() => {
    setExpanded(false);
  }, [drill.id]);

  // Android Back dismisses the expanded coaching popover before exiting the drill
  useBackDismiss(expanded, () => setExpanded(false), BACK_PRIORITY.panel);

  // Escape closes the expanded coaching popover first without exiting the drill
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.preventDefault();
        setExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [expanded]);

  const elevDeg = Math.round(step.cueTip.elevationDeg ?? 5);
  const shotMode = step.cueTip.shotMode ?? 'standard';
  const modeSuffix =
    shotMode === 'jump'
      ? ` · Jump ${elevDeg}°`
      : shotMode === 'masse'
        ? ` · Massé ${elevDeg}°`
        : elevDeg > 12
          ? ` · ${describeCueElevation(elevDeg)}`
          : '';

  return (
    <>
      {/* Tap-anywhere transparent backdrop so touching the table immediately dismisses the popover */}
      {expanded && (
        <div
          aria-hidden="true"
          data-testid="drill-popover-backdrop"
          onPointerDown={() => setExpanded(false)}
          className="fixed inset-0 z-40 bg-zinc-950/35 backdrop-blur-[1px]"
        />
      )}

      <div
        className={`fixed top-[max(0.4rem,env(safe-area-inset-top))] md:top-[calc(max(0.4rem,env(safe-area-inset-top))+42px)] inset-x-0 px-2 sm:px-4 pointer-events-none flex flex-col items-center gap-1.5 transition-opacity duration-150 ${
          expanded ? 'z-50 opacity-100' : faded ? 'z-30 opacity-15' : 'z-30 opacity-100'
        }`}
      >
        {/* Ultra-Slim ~36px Single-Row Collapsed Floating Pill */}
        <div
          data-testid="drill-coach-pill"
          onPointerDown={(e) => e.stopPropagation()}
          className={`pointer-events-auto h-9 max-w-[calc(100vw-16px)] rounded-full bg-zinc-950/90 border backdrop-blur-xl shadow-xl pl-1.5 pr-1 flex items-center gap-1 transition-colors ${
            expanded ? 'border-emerald-400/70' : 'border-emerald-500/35'
          }`}
        >
          {/* Left Toggle Button: Cue Tip SVG + Drill Name + Step Badge + Chevron */}
          <button
            type="button"
            data-testid="drill-pill-toggle"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse drill coaching card' : 'Expand drill coaching card'}
            onClick={() => setExpanded((v) => !v)}
            className="h-7 pl-0.5 pr-1.5 rounded-full hover:bg-white/10 flex items-center gap-1.5 min-w-0 transition-colors"
          >
            <svg width="20" height="20" viewBox="-16 -16 32 32" className="flex-shrink-0">
              <circle
                cx="0"
                cy="0"
                r="14"
                fill="#faf7ef"
                stroke="rgba(255,255,255,0.4)"
                strokeWidth="1.4"
              />
              <line x1="-9" y1="0" x2="9" y2="0" stroke="rgba(0,0,0,0.18)" strokeWidth="0.9" />
              <line x1="0" y1="-9" x2="0" y2="9" stroke="rgba(0,0,0,0.18)" strokeWidth="0.9" />
              <circle
                cx={step.cueTip.tipX * 13}
                cy={-step.cueTip.tipY * 13}
                r="3.6"
                fill="#dc2626"
              />
            </svg>
            <span className="text-[11.5px] sm:text-xs font-semibold text-white truncate max-w-[104px] sm:max-w-[190px]">
              {drill.name}
            </span>
            <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/35 text-[10px] font-bold text-emerald-300 tabular-nums flex-shrink-0">
              {stepIndex + 1}/{drill.steps.length}
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-zinc-400 flex-shrink-0 transition-transform duration-150 ${
                expanded ? 'rotate-180 text-emerald-300' : ''
              }`}
            />
          </button>

          <div className="w-px h-4 bg-white/12 flex-shrink-0" />

          {/* Right Inline Quick Controls: AR Cast · ✓ ✕ Score/Streak ↺ X */}
          <div className="flex items-center gap-0.5 flex-shrink-0">
            <button
              type="button"
              data-testid="drill-pill-ar-cast"
              onClick={() => {
                setExpanded(false);
                onArSpotSetup();
              }}
              title="Cast this drill onto a real table in AR"
              aria-label="Cast drill in AR"
              className="h-7 px-2 rounded-full bg-felt-500/25 hover:bg-felt-500/40 border border-felt-400/55 text-felt-200 flex items-center gap-1 text-[10.5px] font-bold transition-colors mr-0.5"
            >
              <ScanEye className="w-3.5 h-3.5 flex-shrink-0" />
              <span>AR</span>
            </button>
            <button
              type="button"
              data-testid="drill-record-made"
              onClick={onRecordMade}
              title="Log a Made shot"
              aria-label="Log made shot"
              className="w-7 h-7 rounded-full bg-felt-500/20 hover:bg-felt-500/35 border border-felt-400/40 text-felt-200 flex items-center justify-center transition-colors"
            >
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
            </button>
            <button
              type="button"
              data-testid="drill-record-missed"
              onClick={onRecordMissed}
              title="Log a Missed shot"
              aria-label="Log missed shot"
              className="w-7 h-7 rounded-full bg-rose-500/18 hover:bg-rose-500/30 border border-rose-400/35 text-rose-200 flex items-center justify-center transition-colors"
            >
              <X className="w-3.5 h-3.5 stroke-[2.5]" />
            </button>

            {total > 0 && (
              <span className="px-1.5 text-[10.5px] font-semibold text-zinc-200 tabular-nums whitespace-nowrap">
                {progress.made}/{total}
                {progress.streak >= 2 && (
                  <span className="text-amber-300 ml-1">×{progress.streak} run</span>
                )}
              </span>
            )}

            <button
              type="button"
              data-testid="drill-reset-balls"
              onClick={onResetStepBalls}
              title="Reset drill balls"
              aria-label="Reset drill balls"
              className="w-7 h-7 rounded-full hover:bg-white/10 text-zinc-300 hover:text-white flex items-center justify-center transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              data-testid="drill-exit-button"
              onClick={() => {
                setExpanded(false);
                onExitDrill();
              }}
              title="End drill (keep balls on table)"
              aria-label="End drill (keep balls on table)"
              className="w-7 h-7 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Compact Auto-Grade / Photo-Grade Result Banner (when not obscured by expanded popover) */}
        {scanGrade && !expanded && (
          <div
            data-testid="drill-grade-banner"
            onPointerDown={(e) => e.stopPropagation()}
            className={`pointer-events-auto max-w-[min(560px,calc(100vw-16px))] px-3 py-1.5 rounded-2xl border backdrop-blur-xl shadow-2xl flex items-center justify-between gap-2 text-xs ${
              scanGrade.passed
                ? 'bg-felt-950/90 border-felt-400/45 text-felt-100'
                : 'bg-amber-950/90 border-amber-400/45 text-amber-100'
            }`}
          >
            <div className="min-w-0 leading-snug">
              <span className="font-bold mr-1.5">{scanGrade.title}</span>
              <span className="text-zinc-200 text-[11px]">{scanGrade.detail}</span>
            </div>

            <div className="flex items-center gap-1 flex-shrink-0">
              {scanGrade.passed && hasNextStep && (
                <button
                  type="button"
                  data-testid="drill-next-step-button"
                  onClick={() => {
                    onDismissGrade?.();
                    onSelectStep(stepIndex + 1);
                  }}
                  className="h-7 px-2.5 rounded-full bg-emerald-400 hover:bg-emerald-300 text-zinc-950 text-[11px] font-extrabold flex items-center gap-1 whitespace-nowrap transition-colors"
                >
                  <span>Next Step</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
              {!scanGrade.passed && (
                <button
                  type="button"
                  data-testid="drill-try-again-button"
                  onClick={() => {
                    onDismissGrade?.();
                    onResetStepBalls();
                  }}
                  className="h-7 px-2.5 rounded-full bg-amber-400 hover:bg-amber-300 text-zinc-950 text-[11px] font-extrabold flex items-center gap-1 whitespace-nowrap transition-colors"
                >
                  <span>Try Again</span>
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
              {onDismissGrade && (
                <button
                  type="button"
                  onClick={onDismissGrade}
                  aria-label="Dismiss grade"
                  className="w-6 h-6 rounded-full hover:bg-white/10 flex items-center justify-center text-zinc-300 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Expanded Coaching & Step-Ladder Popover Card (Tap-Away Dismissible) */}
        {expanded && (
          <div
            role="dialog"
            aria-label={`${drill.name} coaching tips`}
            data-testid="drill-coach-popover"
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto relative z-50 w-full max-w-lg max-h-[72dvh] overflow-y-auto no-scrollbar rounded-2xl bg-zinc-950/95 border border-emerald-500/35 backdrop-blur-xl shadow-2xl p-3 space-y-2.5 text-xs"
          >
            {/* Multi-Step Ladder Pills with Per-Step Mastery & Streak */}
            {drill.steps.length > 1 && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  <span>Drill Steps</span>
                  {pct !== null && (
                    <span className="text-emerald-300 tabular-nums">
                      Overall {progress.made}/{total} ({pct}%)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {drill.steps.map((s, idx) => {
                    const stat = progress.stepStats?.[idx];
                    const active = idx === stepIndex;
                    return (
                      <button
                        key={s.label}
                        type="button"
                        onClick={() => {
                          onSelectStep(idx);
                          setExpanded(false);
                        }}
                        className={`px-2.5 py-1 rounded-xl text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
                          active
                            ? 'bg-emerald-500 text-zinc-950 font-bold shadow-sm'
                            : 'bg-zinc-900 text-zinc-300 hover:text-white border border-white/10 hover:border-white/25'
                        }`}
                      >
                        <span>{s.label}</span>
                        {stat && stat.made > 0 && (
                          <span
                            className={`text-[10px] font-bold tabular-nums ${
                              active ? 'text-zinc-900' : 'text-emerald-300'
                            }`}
                          >
                            ✓{stat.made}
                            {stat.streak >= 2 ? ` ×${stat.streak}` : ''}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Step Goal + Cue Tip & Speed/Mode Badge */}
            <div className="rounded-xl bg-zinc-900/80 border border-white/10 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-bold text-white">{step.label}</span>
                <span
                  className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${
                    shotMode === 'jump'
                      ? 'bg-violet-500/20 border-violet-400/40 text-violet-200'
                      : shotMode === 'masse'
                        ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                        : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                  }`}
                >
                  {describeCueTip(step.cueTip.tipX, step.cueTip.tipY)} ·{' '}
                  {SPEED_LABELS[step.cueTip.speed]}
                  {modeSuffix}
                </span>
              </div>
              <p className="text-zinc-200 leading-relaxed">{step.goal}</p>
            </div>

            {/* Good Outcome & Common Mistake Cards */}
            <div className="grid sm:grid-cols-2 gap-2">
              <div className="rounded-xl bg-emerald-950/35 border border-emerald-500/25 p-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 mb-1">
                  Good Outcome
                </div>
                <p className="text-zinc-200 leading-relaxed">{step.goodOutcome}</p>
              </div>
              <div className="rounded-xl bg-amber-950/30 border border-amber-500/25 p-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300 mb-1">
                  Common Mistake &amp; Fix
                </div>
                <p className="text-zinc-200 leading-relaxed">{step.commonMistake}</p>
              </div>
            </div>

            {/* Pass Criteria */}
            <div className="text-[11px] text-zinc-400 px-0.5">
              <span className="font-semibold text-zinc-300">Pass Criteria:</span>{' '}
              {drill.passCriteria}
            </div>

            {/* Action Buttons: Guide Toggle · AR Setup · Grade Photo */}
            <div className="grid grid-cols-3 gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={onToggleGuide}
                className={`h-8 px-2 rounded-xl border text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                  showGuide
                    ? 'bg-sky-500/20 border-sky-400/45 text-sky-200'
                    : 'bg-zinc-900 border-white/10 text-zinc-300 hover:text-white'
                }`}
              >
                {showGuide ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>Guide {showGuide ? 'On' : 'Off'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setExpanded(false);
                  onArSpotSetup();
                }}
                className="h-8 px-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
              >
                <ScanEye className="w-3.5 h-3.5" />
                <span>AR Setup</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setExpanded(false);
                  onScanAfterShot();
                }}
                className="h-8 px-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Grade Photo</span>
              </button>
            </div>

            {/* Footer: Clear End Drill & Keep Balls Button */}
            <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2">
              <span className="text-[10.5px] text-zinc-500">
                Tap anywhere on table to close
              </span>
              <button
                type="button"
                data-testid="drill-end-keep-balls"
                onClick={() => {
                  setExpanded(false);
                  onExitDrill();
                }}
                className="h-8 px-3 rounded-xl bg-zinc-800 hover:bg-rose-500/25 border border-white/12 hover:border-rose-400/45 text-zinc-200 hover:text-rose-200 text-[11px] font-semibold transition-colors"
              >
                End Drill &amp; Keep Balls
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
