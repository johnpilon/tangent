import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import type { ShotFrame } from '@/types/tangent';

interface SceneStripProps {
  frames: readonly ShotFrame[];
  activeIndex: number;
  onSelectFrame: (index: number) => void;
  onAddNextFrame: () => void;
  onDeleteFrame: (index: number) => void;
}

/** Every shot of the play-by-play as a chip: jump to one, delete one, add the next */
export default function SceneStrip({
  frames,
  activeIndex,
  onSelectFrame,
  onAddNextFrame,
  onDeleteFrame,
}: SceneStripProps) {
  return (
    <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-950/95 border border-zinc-700 shadow-lg max-w-full overflow-x-auto no-scrollbar">
      {frames.length > 1 && (
        <button
          type="button"
          onClick={() => onSelectFrame(Math.max(0, activeIndex - 1))}
          disabled={activeIndex === 0}
          aria-label="Previous shot"
          className="w-8 h-8 flex-shrink-0 rounded-lg flex items-center justify-center text-zinc-200 hover:bg-zinc-800 disabled:text-zinc-600"
        >
          <ChevronLeft className="w-4 h-4 stroke-[2.4]" />
        </button>
      )}

      {frames.map((frame, idx) => {
        const active = idx === activeIndex;
        return (
          <div
            key={frame.id}
            className={`flex-shrink-0 h-8 flex items-center rounded-lg border ${
              active
                ? 'bg-emerald-300 border-emerald-200 text-zinc-950'
                : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectFrame(idx)}
              className="h-full pl-2.5 pr-1.5 text-[12px] font-semibold whitespace-nowrap"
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
                className={`h-full pr-2 pl-0.5 ${
                  active ? 'text-zinc-700 hover:text-rose-700' : 'text-zinc-500 hover:text-rose-300'
                }`}
              >
                <X className="w-3.5 h-3.5" />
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
          aria-label="Next shot"
          className="w-8 h-8 flex-shrink-0 rounded-lg flex items-center justify-center text-zinc-200 hover:bg-zinc-800 disabled:text-zinc-600"
        >
          <ChevronRight className="w-4 h-4 stroke-[2.4]" />
        </button>
      )}

      <button
        type="button"
        onClick={onAddNextFrame}
        title="Copy this layout into the next shot"
        className="flex-shrink-0 h-8 flex items-center gap-1 px-2.5 rounded-lg text-emerald-200 hover:bg-zinc-800 text-[12px] font-semibold whitespace-nowrap"
      >
        <Plus className="w-3.5 h-3.5 stroke-[2.6]" />
        <span>Shot</span>
      </button>
    </div>
  );
}
