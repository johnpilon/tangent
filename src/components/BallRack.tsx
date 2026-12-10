import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Dices, Trash2 } from 'lucide-react';
import type { BallStyleId, BallType } from '@/types/tangent';
import Ball from './Ball';

export type QuickRackPreset = '8-ball' | '9-ball' | '10-ball' | 'snooker';

const QUICK_RACK_ITEMS: ReadonlyArray<{ id: QuickRackPreset; label: string }> = [
  { id: '8-ball', label: '8-Ball' },
  { id: '9-ball', label: '9-Ball' },
  { id: '10-ball', label: '10-Ball' },
  { id: 'snooker', label: 'Snooker' },
];

const POOL_BALLS: BallType[] = [
  'cue', '1', '2', '3', '4', '5', '6', '7',
  '8', '9', '10', '11', '12', '13', '14', '15',
];

const SNOOKER_BALLS: BallType[] = [
  'cue', 'red', 'yellow', 'green', 'brown', 'blue', 'pink', 'black',
];

const MAX_SNOOKER_REDS = 15;

interface RackDragState {
  ballType: BallType;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  isLifted: boolean;
  isTouch: boolean;
  abortedToScroll: boolean;
}

interface BallRackProps {
  activeBallTypes: readonly BallType[];
  ballStyleId: BallStyleId;
  isSnooker?: boolean;
  isDraggingTableBall: boolean;
  isOverRemoveZone: boolean;
  floating?: boolean;
  removeZoneRef: React.RefObject<HTMLDivElement>;
  onToggleBall: (ballType: BallType) => void;
  onDropFromRack: (ballType: BallType, clientX: number, clientY: number) => void;
  onRackLiftChange?: (lifting: boolean) => void;
  /** Throw the balls to random spots (shows a dice button at the front of the tray) */
  onRandomize?: () => void;
  /** 1-tap quick rack presets (8-Ball / 9-Ball / 10-Ball / Snooker) */
  onQuickRack?: (preset: QuickRackPreset) => void;
}

export default function BallRack({
  activeBallTypes,
  ballStyleId,
  isSnooker = false,
  isDraggingTableBall,
  isOverRemoveZone,
  floating = false,
  removeZoneRef,
  onToggleBall,
  onDropFromRack,
  onRackLiftChange,
  onRandomize,
  onQuickRack,
}: BallRackProps) {
  const activeSet = new Set(activeBallTypes);
  const redCountOnTable = activeBallTypes.filter((t) => t === 'red').length;
  const rackBalls = isSnooker ? SNOOKER_BALLS : POOL_BALLS;
  const dragRef = useRef<RackDragState | null>(null);
  const [diceRolls, setDiceRolls] = useState(0);
  const [quickRackOpen, setQuickRackOpen] = useState(false);
  const [liftedBall, setLiftedBall] = useState<{
    ballType: BallType;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (isDraggingTableBall) setQuickRackOpen(false);
  }, [isDraggingTableBall]);

  useEffect(() => {
    if (!quickRackOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuickRackOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickRackOpen]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>, ballType: BallType) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const isTouch = e.pointerType === 'touch';
    dragRef.current = {
      ballType,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
      isLifted: false,
      isTouch,
      abortedToScroll: false,
    };

    if (!isTouch) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || drag.abortedToScroll) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    drag.clientX = e.clientX;
    drag.clientY = e.clientY;

    if (!drag.isLifted) {
      if (drag.isTouch) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
          drag.abortedToScroll = true;
          return;
        }
        if (dy < -14 && Math.abs(dy) > Math.abs(dx)) {
          drag.isLifted = true;
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          onRackLiftChange?.(true);
          setLiftedBall({ ballType: drag.ballType, x: e.clientX, y: e.clientY - 38 });
        }
      } else if (Math.hypot(dx, dy) > 6) {
        drag.isLifted = true;
        onRackLiftChange?.(true);
        setLiftedBall({ ballType: drag.ballType, x: e.clientX, y: e.clientY });
      }
    } else {
      e.preventDefault();
      setLiftedBall({
        ballType: drag.ballType,
        x: e.clientX,
        y: drag.isTouch ? e.clientY - 38 : e.clientY,
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    const wasLifted = drag.isLifted;
    const wasScrolled = drag.abortedToScroll;
    const { ballType, clientX, clientY, isTouch } = drag;

    dragRef.current = null;
    setLiftedBall(null);
    if (wasLifted) onRackLiftChange?.(false);

    if (wasLifted) {
      onDropFromRack(ballType, clientX, isTouch ? clientY - 38 : clientY);
    } else if (!wasScrolled) {
      onToggleBall(ballType);
    }
  };

  const handlePointerCancel = () => {
    const wasLifted = dragRef.current?.isLifted;
    dragRef.current = null;
    setLiftedBall(null);
    if (wasLifted) onRackLiftChange?.(false);
  };

  return (
    <>
      {liftedBall && (
        <div
          className="fixed pointer-events-none z-[80]"
          style={{
            left: liftedBall.x,
            top: liftedBall.y,
            transform: 'translate(-50%, -50%) scale(1.18)',
          }}
        >
          <svg width="46" height="46" viewBox="-23 -23 46 46">
            <Ball
              ballType={liftedBall.ballType}
              radius={18}
              ballStyle={ballStyleId}
              showShadow={false}
            />
          </svg>
        </div>
      )}

      <div
        ref={removeZoneRef}
        data-testid="ball-rack"
        className={`relative flex-shrink-0 z-30 transition-opacity duration-150 ${
          floating
            ? 'px-2'
            : 'px-2 sm:px-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1'
        } ${liftedBall ? 'opacity-15 pointer-events-none' : 'opacity-100'}`}
      >
        <div className="mx-auto max-w-3xl relative">
          {isDraggingTableBall ? (
            <div
              data-testid="remove-drop-zone"
              className={`h-[48px] rounded-2xl border flex items-center justify-center gap-2 text-xs sm:text-sm font-semibold transition-all duration-150 ${
                isOverRemoveZone
                  ? 'bg-rose-500/30 border-rose-400/80 text-rose-100 scale-[1.01] shadow-lg shadow-rose-950/60 backdrop-blur-xl'
                  : 'bg-zinc-950/82 border-white/15 text-zinc-300 backdrop-blur-xl'
              }`}
            >
              <Trash2 className={`w-4 h-4 ${isOverRemoveZone ? 'text-rose-300' : 'text-zinc-400'}`} />
              <span>
                {isOverRemoveZone ? 'Release to return ball to rack' : 'Drop down here to return to rack'}
              </span>
            </div>
          ) : (
            <div className="relative">
              {/* 1-tap Quick Rack Popover Chip Strip */}
              {quickRackOpen && onQuickRack && (
                <>
                  <div
                    aria-hidden="true"
                    onPointerDown={() => setQuickRackOpen(false)}
                    className="fixed inset-0 z-30"
                  />
                  <div
                    data-testid="quick-rack-popover"
                    onPointerDown={(e) => e.stopPropagation()}
                    className="absolute bottom-full left-0 mb-1.5 z-40 flex items-center gap-1 p-1 rounded-2xl bg-zinc-950/95 border border-emerald-400/40 backdrop-blur-xl shadow-2xl"
                  >
                    {QUICK_RACK_ITEMS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`quick-rack-${item.id}`}
                        onClick={() => {
                          onQuickRack(item.id);
                          setQuickRackOpen(false);
                        }}
                        className="h-7 px-2.5 rounded-xl bg-zinc-900 hover:bg-emerald-500 hover:text-zinc-950 border border-white/10 text-[11px] font-bold text-zinc-100 whitespace-nowrap transition-colors"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <div className="relative rounded-2xl bg-zinc-950/82 border border-white/15 backdrop-blur-xl shadow-2xl overflow-hidden flex items-stretch">
                {onRandomize && (
                  <button
                    type="button"
                    data-testid="randomize-layout-button"
                    aria-label="Randomize ball layout"
                    title="Randomize: throw the balls to new random spots"
                    onClick={() => {
                      setDiceRolls((n) => n + 1);
                      setQuickRackOpen(false);
                      onRandomize();
                    }}
                    className="flex-shrink-0 w-11 flex items-center justify-center border-r border-white/10 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 active:bg-sky-500/35 transition-colors"
                  >
                    <Dices
                      className="w-5 h-5 transition-transform duration-300 ease-out"
                      style={{ transform: `rotate(${diceRolls * 180}deg)` }}
                    />
                  </button>
                )}
                {onQuickRack && (
                  <button
                    type="button"
                    data-testid="quick-rack-toggle"
                    aria-expanded={quickRackOpen}
                    aria-label="Quick rack presets"
                    title="1-tap 8-Ball, 9-Ball, 10-Ball, or Snooker rack"
                    onClick={() => setQuickRackOpen((v) => !v)}
                    className={`flex-shrink-0 px-2.5 flex items-center justify-center gap-0.5 border-r border-white/10 text-[11px] font-bold transition-colors whitespace-nowrap ${
                      quickRackOpen
                        ? 'bg-emerald-500 text-zinc-950'
                        : 'bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/22'
                    }`}
                  >
                    <span>Rack</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform duration-150 ${
                        quickRackOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                )}
                <div className="relative flex-1 min-w-0">
              <div className="pointer-events-none absolute inset-y-0 left-0 w-4 bg-gradient-to-r from-zinc-900/95 to-transparent z-10 md:hidden" />
              <div className="pointer-events-none absolute inset-y-0 right-0 w-4 bg-gradient-to-l from-zinc-900/95 to-transparent z-10 md:hidden" />

              <div className="flex items-center md:justify-center gap-0.5 sm:gap-1 px-2 py-1 overflow-x-auto no-scrollbar">
                {rackBalls.map((ballType) => {
                  const isMultiRed = ballType === 'red';
                  const redsRemaining = MAX_SNOOKER_REDS - redCountOnTable;
                  const isOnTable = isMultiRed ? redsRemaining <= 0 : activeSet.has(ballType);
                  const label =
                    ballType === 'cue'
                      ? 'Cue ball'
                      : isMultiRed
                        ? `Red ball (${redsRemaining} left)`
                        : `Ball ${ballType}`;

                  return (
                    <button
                      key={ballType}
                      type="button"
                      data-testid={`rack-ball-${ballType}`}
                      aria-label={isOnTable ? `Return ${label} to rack` : `Place ${label} on table`}
                      title={
                        isOnTable
                          ? `${label} is on table — tap to return to rack`
                          : `Tap or drag up to place ${label}`
                      }
                      onPointerDown={(e) => handlePointerDown(e, ballType)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerCancel}
                      className={`relative flex-shrink-0 w-10 h-10 sm:w-11 sm:h-11 rounded-xl flex items-center justify-center transition-all duration-150 select-none ${
                        isOnTable
                          ? 'opacity-35 hover:opacity-75 hover:bg-white/5'
                          : 'opacity-100 hover:bg-white/10 hover:-translate-y-0.5 active:scale-95'
                      }`}
                      style={{ touchAction: 'pan-x' }}
                    >
                      <svg
                        width="34"
                        height="34"
                        viewBox="-17 -17 34 34"
                        className="pointer-events-none"
                      >
                        <Ball
                          ballType={ballType}
                          radius={14.5}
                          ballStyle={ballStyleId}
                          showShadow={false}
                        />
                      </svg>
                      {isMultiRed ? (
                        <span className="absolute -top-0.5 -right-0.5 px-1 min-w-[16px] h-4 rounded-full bg-zinc-950/90 border border-white/25 text-[9px] font-bold text-zinc-100 flex items-center justify-center tabular-nums">
                          {redsRemaining}
                        </span>
                      ) : (
                        isOnTable && (
                          <span
                            className="absolute bottom-0.5 w-1.5 h-1.5 rounded-full bg-emerald-400"
                            aria-hidden="true"
                          />
                        )
                      )}
                    </button>
                  );
                })}
              </div>
              </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
