import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';

interface ShotStepperProps {
  /** Zero-based position of the shot on the table */
  index: number;
  count: number;
  /** 'Shot' for a play-by-play, 'Drill' while a drill is loaded */
  noun?: string;
  /** When set, stepping past the last shot adds a new one instead of stopping */
  onAdd?: () => void;
  onPrev: () => void;
  onNext: () => void;
  /** Tapping the counter (e.g. to list every shot) */
  onOpenList?: () => void;
  listOpen?: boolean;
}

/**
 * Previous / next shot, always in the same spot above the dock. The forward button is the one
 * solid ivory control in the strip so it reads as "the next thing to do".
 */
export default function ShotStepper({
  index,
  count,
  noun = 'Shot',
  onAdd,
  onPrev,
  onNext,
  onOpenList,
  listOpen = false,
}: ShotStepperProps) {
  const atFirst = index <= 0;
  const atLast = index >= count - 1;
  const adds = atLast && !!onAdd;
  const nextDisabled = atLast && !onAdd;

  return (
    <div
      data-testid="shot-stepper"
      className="h-10 flex items-stretch rounded-xl border border-zinc-600 bg-zinc-950/90 shadow-lg overflow-hidden"
    >
      <button
        type="button"
        data-testid="shot-prev"
        onClick={onPrev}
        disabled={atFirst}
        aria-label={`Previous ${noun.toLowerCase()}`}
        title={`Previous ${noun.toLowerCase()}`}
        className="w-10 flex items-center justify-center text-zinc-100 active:bg-zinc-800 disabled:text-zinc-600"
      >
        <ChevronLeft className="w-5 h-5 stroke-[2.6]" />
      </button>

      <button
        type="button"
        data-testid="shot-counter"
        onClick={onOpenList}
        disabled={!onOpenList}
        aria-expanded={onOpenList ? listOpen : undefined}
        aria-label={`${noun} ${index + 1} of ${count}`}
        className={`min-w-[52px] px-1.5 border-x border-zinc-700 flex flex-col items-center justify-center leading-none ${
          listOpen ? 'bg-zinc-800' : ''
        }`}
      >
        <span className="uppercase text-[9.5px] tracking-[0.12em] text-zinc-500">{noun}</span>
        <span className="font-display text-[17px] font-semibold tabular-nums text-zinc-50 mt-0.5">
          {index + 1}
          <span className="text-zinc-500">/{count}</span>
        </span>
      </button>

      <button
        type="button"
        data-testid="shot-next"
        onClick={adds ? onAdd : onNext}
        disabled={nextDisabled}
        aria-label={adds ? `Add next ${noun.toLowerCase()}` : `Next ${noun.toLowerCase()}`}
        title={adds ? 'Add the next shot from this layout' : `Next ${noun.toLowerCase()}`}
        className={`pl-2.5 pr-1.5 flex items-center gap-0.5 uppercase text-[14px] tracking-[0.06em] ${
          nextDisabled
            ? 'text-zinc-600'
            : adds
              ? 'text-emerald-200 active:bg-zinc-800'
              : 'bg-emerald-300 text-zinc-950 active:bg-emerald-200'
        }`}
      >
        {adds ? (
          <>
            <Plus className="w-4 h-4 stroke-[2.6]" />
            <span className="pr-1.5">Shot</span>
          </>
        ) : (
          <>
            <span>Next</span>
            <ChevronRight className="w-5 h-5 stroke-[2.6]" />
          </>
        )}
      </button>
    </div>
  );
}
