import { ChevronLeft, ChevronRight, CopyPlus, X } from 'lucide-react';
import type { ShotFrame } from '@/types/tangent';

interface SceneStripProps {
  frames: readonly ShotFrame[];
  activeIndex: number;
  onSelectFrame: (index: number) => void;
  onAddNextFrame: () => void;
  onDeleteFrame: (index: number) => void;
}

export default function SceneStrip({
  frames,
  activeIndex,
  onSelectFrame,
  onAddNextFrame,
  onDeleteFrame,
}: SceneStripProps) {
  return (
    <div className="flex items-center gap-1 px-2 py-1 rounded-xl bg-zinc-900/90 border border-white/10 backdrop-blur-md shadow-lg max-w-full overflow-x-auto no-scrollbar">
      {frames.length > 1 && (
        <button
          type="button"
          onClick={() => onSelectFrame(Math.max(0, activeIndex - 1))}
          disabled={activeIndex === 0}
          aria-label="Previous shot frame"
          className="w-6 h-6 rounded-lg flex items-center justify-center text-zinc-300 hover:bg-white/10 disabled:opacity-30"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
      )}

      {frames.map((frame, idx) => {
        const active = idx === activeIndex;
        return (
          <div
            key={frame.id}
            className={`flex items-center rounded-lg border transition-colors ${
              active
                ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                : 'bg-zinc-950/60 border-white/10 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectFrame(idx)}
              className="px-2 py-0.5 text-[11px] font-medium whitespace-nowrap"
            >
              {frame.label}
            </button>
            {frames.length > 1 && (
              <button
                type="button"
                aria-label={`Delete ${frame.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteFrame(idx);
                }}
                className="pr-1.5 text-zinc-500 hover:text-rose-400"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        );
      })}

      {frames.length > 1 && (
        <button
          type="button"
          onClick={() => onSelectFrame(Math.min(frames.length - 1, activeIndex + 1))}
          disabled={activeIndex === frames.length - 1}
          aria-label="Next shot frame"
          className="w-6 h-6 rounded-lg flex items-center justify-center text-zinc-300 hover:bg-white/10 disabled:opacity-30"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      )}

      <button
        type="button"
        onClick={onAddNextFrame}
        title="Snapshot current balls into next shot frame"
        className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/5 hover:bg-white/15 text-zinc-200 text-[11px] font-medium whitespace-nowrap transition-colors"
      >
        <CopyPlus className="w-3 h-3 text-emerald-400" />
        <span>+ Shot</span>
      </button>
    </div>
  );
}
