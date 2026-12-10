import { useEffect, useRef, useState } from 'react';
import { Dices, Trash2, X } from 'lucide-react';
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
  /**
   * While a ball is carried from the tray: where it would land. Returns true when the table is
   * showing the ball at that spot itself (the floating copy then steps aside).
   */
  onRackHover?: (ballType: BallType, clientX: number, clientY: number) => boolean;
  onRackHoverEnd?: () => void;
  /** Throw the balls to random spots (shows a dice button in the tray bar) */
  onRandomize?: () => void;
  /** 1-tap quick rack presets (8-Ball / 9-Ball / 10-Ball / Snooker) */
  onQuickRack?: (preset: QuickRackPreset) => void;
  /** 1-tap clear all balls & markups from the tray bar */
  onClearAll?: () => void;
  /** Compact close button callback for the floating rack grid */
  onClose?: () => void;
  /** True while the tray plays its exit animation just before it unmounts */
  closing?: boolean;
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
  onRackHover,
  onRackHoverEnd,
  onRandomize,
  onQuickRack,
  onClearAll,
  onClose,
  closing = false,
}: BallRackProps) {
  const activeSet = new Set(activeBallTypes);
  const redCountOnTable = activeBallTypes.filter((t) => t === 'red').length;
  const rackBalls = isSnooker ? SNOOKER_BALLS : POOL_BALLS;
  const dragRef = useRef<RackDragState | null>(null);
  const [diceRolls, setDiceRolls] = useState(0);
  // The entrance flare plays once per open, never again when the tray re-renders
  // (e.g. after it swaps back from the "drop here to return" zone).
  const [introDone, setIntroDone] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIntroDone(true), 1300);
    return () => clearTimeout(timer);
  }, []);
  const playIntro = !introDone && !closing;
  const [liftedBall, setLiftedBall] = useState<{
    ballType: BallType;
    x: number;
    y: number;
    /** The table is drawing this ball on its landing spot, so the floating copy hides */
    onTable?: boolean;
  } | null>(null);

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
    };

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    drag.clientX = e.clientX;
    drag.clientY = e.clientY;

    const carryY = drag.isTouch ? e.clientY - 38 : e.clientY;
    if (!drag.isLifted) {
      if (Math.hypot(dx, dy) > 8) {
        drag.isLifted = true;
        onRackLiftChange?.(true);
        setLiftedBall({
          ballType: drag.ballType,
          x: e.clientX,
          y: carryY,
          onTable: onRackHover?.(drag.ballType, e.clientX, carryY) ?? false,
        });
      }
    } else {
      e.preventDefault();
      setLiftedBall({
        ballType: drag.ballType,
        x: e.clientX,
        y: carryY,
        onTable: onRackHover?.(drag.ballType, e.clientX, carryY) ?? false,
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
    const { ballType, clientX, clientY, isTouch } = drag;

    dragRef.current = null;
    setLiftedBall(null);
    onRackHoverEnd?.();
    if (wasLifted) onRackLiftChange?.(false);

    if (wasLifted) {
      onDropFromRack(ballType, clientX, isTouch ? clientY - 38 : clientY);
    } else {
      onToggleBall(ballType);
    }
  };

  const handlePointerCancel = () => {
    const wasLifted = dragRef.current?.isLifted;
    dragRef.current = null;
    setLiftedBall(null);
    onRackHoverEnd?.();
    if (wasLifted) onRackLiftChange?.(false);
  };

  return (
    <>
      {liftedBall && !liftedBall.onTable && (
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
        data-popover="rack"
        className={`relative flex-shrink-0 z-30 transition-opacity duration-150 ${
          floating
            ? 'px-2'
            : 'px-2 sm:px-4 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1'
        } ${liftedBall ? 'opacity-15 pointer-events-none' : 'opacity-100'}`}
      >
        <div className="mx-auto max-w-md md:max-w-xl relative">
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
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className={`relative rounded-2xl bg-zinc-950/90 border border-emerald-400/25 backdrop-blur-xl shadow-[0_18px_44px_rgba(0,0,0,0.6),0_0_26px_rgba(220,207,169,0.16)] overflow-hidden ${
                closing ? 'tg-rack-out' : playIntro ? 'tg-rack-in' : ''
              }`}
            >
              {/* One-shot entrance flare: emerald edge glow + a glass sheen sweeping across */}
              {playIntro && (
                <>
                  <span
                    aria-hidden="true"
                    className="tg-glow-fade pointer-events-none absolute inset-0 z-10 rounded-2xl"
                    style={{
                      boxShadow:
                        'inset 0 0 0 1px rgba(220,207,169,0.6), inset 0 0 26px rgba(220,207,169,0.24)',
                    }}
                  />
                  <span
                    aria-hidden="true"
                    className="tg-sheen pointer-events-none absolute inset-y-0 left-0 z-10 w-1/3"
                    style={{
                      background:
                        'linear-gradient(90deg, transparent, rgba(167,243,208,0.2), rgba(255,255,255,0.14), transparent)',
                    }}
                  />
                </>
              )}
              {/* Inline Tray Bar: Prominent Random Dice + 1-Tap Quick Rack Chips + Clear + Close */}
              {(onRandomize || onQuickRack || onClearAll || onClose) && (
                <div className="flex items-center justify-between gap-1.5 px-2 py-1.5 border-b border-white/10 bg-zinc-900/55">
                  <div className="flex items-center gap-1 min-w-0 flex-wrap">
                    {onRandomize && (
                      <button
                        type="button"
                        data-testid="randomize-layout-button"
                        aria-label="Randomize ball layout"
                        title="Randomize: throw the balls to new random spots"
                        onClick={() => {
                          setDiceRolls((n) => n + 1);
                          onRandomize();
                        }}
                        className="h-8 px-2.5 rounded-xl bg-amber-400/20 hover:bg-amber-400/32 border border-amber-300/50 text-amber-100 flex items-center gap-1.5 text-[11.5px] font-bold flex-shrink-0 transition-colors"
                      >
                        <Dices
                          className="w-4 h-4 transition-transform duration-300 ease-out"
                          style={{ transform: `rotate(${diceRolls * 180}deg)` }}
                        />
                        <span>Random</span>
                      </button>
                    )}
                    {onQuickRack &&
                      QUICK_RACK_ITEMS.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          data-testid={`quick-rack-${item.id}`}
                          onClick={() => onQuickRack(item.id)}
                          className="h-8 px-2 rounded-xl bg-zinc-900 hover:bg-emerald-500 hover:text-zinc-950 border border-white/10 text-[10.5px] font-bold text-zinc-200 whitespace-nowrap transition-colors"
                        >
                          {item.label}
                        </button>
                      ))}
                  </div>

                  <div className="flex items-center gap-1 flex-shrink-0">
                    {onClearAll && activeBallTypes.length > 0 && (
                      <button
                        type="button"
                        data-testid="rack-clear-button"
                        aria-label="Clear table"
                        title="Clear all balls and markups"
                        onClick={onClearAll}
                        className="h-8 px-2 rounded-xl bg-rose-500/18 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 flex items-center gap-1 text-[10.5px] font-bold transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Clear</span>
                      </button>
                    )}
                    {onClose && (
                      <button
                        type="button"
                        data-testid="rack-close-button"
                        aria-label="Close ball tray"
                        onClick={onClose}
                        className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/12 text-zinc-400 hover:text-white flex items-center justify-center flex-shrink-0 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Zero-Scroll All-Balls Grid (8x2 for Pool: Cue+1..7 / 8..15; 8x1 for Snooker) */}
              <div className="grid grid-cols-8 gap-1 px-2 py-1.5 justify-items-center">
                {rackBalls.map((ballType, ballIndex) => {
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
                          : `Tap or drag onto felt to place ${label}`
                      }
                      onPointerDown={(e) => handlePointerDown(e, ballType)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerCancel}
                      className={`relative w-full max-w-[44px] h-10 sm:h-11 rounded-xl flex items-center justify-center transition-all duration-150 select-none ${
                        playIntro ? 'tg-ball-pop' : ''
                      } ${
                        isOnTable
                          ? 'opacity-35 hover:opacity-75 hover:bg-white/5'
                          : 'opacity-100 hover:bg-white/10 hover:-translate-y-0.5 active:scale-95'
                      }`}
                      style={{
                        touchAction: 'none',
                        animationDelay: playIntro ? `${70 + ballIndex * 16}ms` : undefined,
                      }}
                    >
                      <svg
                        width="32"
                        height="32"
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
          )}
        </div>
      </div>
    </>
  );
}
