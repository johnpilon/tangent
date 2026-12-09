import { useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  RotateCcw,
  ScanEye,
  X,
  XCircle,
} from 'lucide-react';
import type { Drill, DrillProgress } from '@/types/tangent';
import type { DrillScanGrade } from '@/lib/table-scanner';
import { describeCueTip, SPEED_LABELS } from '@/lib/geometry';

interface DrillCoachBarProps {
  drill: Drill;
  stepIndex: number;
  showGuide: boolean;
  progress: DrillProgress;
  scanGrade?: DrillScanGrade | null;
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

  return (
    <div className="flex-shrink-0 z-30 px-2 sm:px-4 pt-1">
      <div className="mx-auto max-w-4xl rounded-2xl bg-zinc-900/92 border border-emerald-500/30 backdrop-blur-md shadow-xl overflow-hidden">
        {/* Compact Header Strip */}
        <div className="px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {/* Inline Mini Cue Ball Tip Graphic */}
            <svg width="28" height="28" viewBox="-16 -16 32 32" className="flex-shrink-0">
              <circle cx="0" cy="0" r="14" fill="#faf7ef" stroke="rgba(255,255,255,0.35)" strokeWidth="1.2" />
              <line x1="-10" y1="0" x2="10" y2="0" stroke="rgba(0,0,0,0.18)" strokeWidth="0.8" />
              <line x1="0" y1="-10" x2="0" y2="10" stroke="rgba(0,0,0,0.18)" strokeWidth="0.8" />
              <circle
                cx={step.cueTip.tipX * 13}
                cy={-step.cueTip.tipY * 13}
                r="3.2"
                fill="#dc2626"
              />
            </svg>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs sm:text-sm font-semibold text-white truncate">
                  {drill.name}
                </span>
                <span className="text-[11px] font-medium text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-full whitespace-nowrap">
                  {describeCueTip(step.cueTip.tipX, step.cueTip.tipY)} · {SPEED_LABELS[step.cueTip.speed]}
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-zinc-300 line-clamp-2 sm:truncate mt-0.5">{step.goal}</p>
            </div>
          </div>

          {/* Right Controls: Score + Guide Toggle + Expand + Exit */}
          <div className="flex items-center justify-between sm:justify-end gap-1 flex-shrink-0">
            <button
              type="button"
              onClick={onRecordMade}
              title="Log a Made shot"
              className="h-7 px-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-xs font-semibold flex items-center gap-1 transition-colors"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Made</span>
            </button>
            <button
              type="button"
              onClick={onRecordMissed}
              title="Log a Missed shot"
              className="h-7 px-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-rose-200 text-xs font-semibold flex items-center gap-1 transition-colors"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Miss</span>
            </button>

            {total > 0 && (
              <span className="px-2 text-[11px] font-semibold text-zinc-300 tabular-nums">
                {progress.made}/{total} ({pct}%)
                {progress.streak >= 2 && (
                  <span className="text-amber-300 ml-1">🔥{progress.streak}</span>
                )}
              </span>
            )}

            <button
              type="button"
              onClick={onArSpotSetup}
              title="Project AR target rings onto a real table to set up this drill"
              className="h-7 px-2 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-xs font-semibold flex items-center gap-1 transition-colors"
            >
              <ScanEye className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">AR Setup</span>
            </button>

            <button
              type="button"
              onClick={onScanAfterShot}
              title="Scan real table after shot to grade accuracy"
              className="h-7 px-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 text-xs font-semibold flex items-center gap-1 transition-colors"
            >
              <Camera className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Grade Photo</span>
            </button>

            <button
              type="button"
              onClick={onToggleGuide}
              title={showGuide ? 'Hide drill guide overlay' : 'Show drill guide overlay'}
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${
                showGuide
                  ? 'bg-sky-500/20 text-sky-300 border border-sky-400/30'
                  : 'bg-white/5 text-zinc-400 hover:text-white'
              }`}
            >
              {showGuide ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={onResetStepBalls}
              title="Reset drill balls"
              className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 flex items-center justify-center transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? 'Collapse coaching tips' : 'Expand coaching tips'}
              className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 flex items-center justify-center transition-colors"
            >
              {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onExitDrill}
              title="Exit drill back to free diagram"
              aria-label="Exit drill"
              className="w-7 h-7 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white flex items-center justify-center transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Step Tabs (when multi-step drill) */}
        {drill.steps.length > 1 && (
          <div className="px-3 pb-2 flex items-center gap-1 overflow-x-auto no-scrollbar">
            {drill.steps.map((s, idx) => (
              <button
                key={s.label}
                type="button"
                onClick={() => onSelectStep(idx)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors ${
                  idx === stepIndex
                    ? 'bg-emerald-500 text-zinc-950 font-semibold'
                    : 'bg-zinc-950/70 text-zinc-400 hover:text-zinc-200 border border-white/5'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}

        {/* Before / After Photo Scan Grade Result Banner */}
        {scanGrade && (
          <div
            className={`px-3 py-2 border-t flex items-center justify-between gap-2 text-xs ${
              scanGrade.passed
                ? 'bg-emerald-950/60 border-emerald-500/35 text-emerald-100'
                : 'bg-amber-950/50 border-amber-500/35 text-amber-100'
            }`}
          >
            <div className="min-w-0">
              <span className="font-bold mr-1.5">{scanGrade.title}:</span>
              <span className="text-zinc-200">{scanGrade.detail}</span>
            </div>
            {onDismissGrade && (
              <button
                type="button"
                onClick={onDismissGrade}
                aria-label="Dismiss grade"
                className="w-6 h-6 rounded-md hover:bg-white/10 flex items-center justify-center flex-shrink-0 text-zinc-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Expanded Coaching Guidance */}
        {expanded && (
          <div className="px-3.5 pb-3 pt-2 border-t border-white/10 grid sm:grid-cols-2 gap-2.5 text-xs bg-zinc-950/60">
            <div className="rounded-xl bg-emerald-950/35 border border-emerald-500/25 p-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 mb-1">
                What a Good Outcome Looks Like
              </div>
              <p className="text-zinc-200 leading-relaxed">{step.goodOutcome}</p>
            </div>
            <div className="rounded-xl bg-amber-950/30 border border-amber-500/25 p-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300 mb-1">
                Common Mistake & Fix
              </div>
              <p className="text-zinc-200 leading-relaxed">{step.commonMistake}</p>
            </div>
            <div className="sm:col-span-2 text-[11px] text-zinc-400">
              <span className="font-semibold text-zinc-300">Pass Criteria:</span> {drill.passCriteria}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
