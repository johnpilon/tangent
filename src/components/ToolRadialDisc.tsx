import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CircleDot,
  Crosshair,
  Eraser,
  Hand,
  Magnet,
  MoveUpRight,
  Pencil,
  Spline,
  Trash2,
  Type,
  Waypoints,
  X,
} from 'lucide-react';
import CueIcon from '@/components/CueIcon';
import type { StrokeStyle, ToolMode } from '@/types/tangent';
import { CURVE_BEND_PRESETS, type CurveBendPreset } from './DrawToolbar';

export { CURVE_BEND_PRESETS, type CurveBendPreset };

export const DRAW_COLOR_SWATCHES = [
  { hex: '#fbbf24', label: 'Gold (Object)' },
  { hex: '#38bdf8', label: 'Cyan (Cue)' },
  { hex: '#f8fafc', label: 'Chalk White' },
  { hex: '#34d399', label: 'Emerald (Target)' },
  { hex: '#fb7185', label: 'Rose (Danger)' },
  { hex: '#fb923c', label: 'Amber (Bank)' },
] as const;

interface RadialToolItem {
  id: ToolMode;
  label: string;
  short: string;
  icon: typeof MoveUpRight;
  defaultColor?: string;
  defaultStyle?: StrokeStyle;
  accentBg: string;
  accentBorder: string;
  accentText: string;
}

const RADIAL_TOOLS: readonly RadialToolItem[] = [
  {
    id: 'object-line',
    label: 'Object Shot Arrow',
    short: 'Shot',
    icon: MoveUpRight,
    defaultColor: '#fbbf24',
    defaultStyle: 'solid',
    accentBg: 'bg-amber-500/20',
    accentBorder: 'border-amber-400/60',
    accentText: 'text-amber-300',
  },
  {
    id: 'cue-path',
    label: 'Cue Path (Drag or Tap Bounces)',
    short: 'Cue Path',
    icon: Waypoints,
    defaultColor: '#38bdf8',
    defaultStyle: 'dashed',
    accentBg: 'bg-sky-500/20',
    accentBorder: 'border-sky-400/60',
    accentText: 'text-sky-300',
  },
  {
    id: 'curve',
    label: 'Curved Follow / Draw Path',
    short: 'Curve',
    icon: Spline,
    defaultColor: '#38bdf8',
    defaultStyle: 'dashed',
    accentBg: 'bg-cyan-500/20',
    accentBorder: 'border-cyan-400/60',
    accentText: 'text-cyan-300',
  },
  {
    id: 'ghost',
    label: 'Ghost Ball & 90° Tangent Line',
    short: 'Tangent',
    icon: Crosshair,
    defaultColor: '#fbbf24',
    accentBg: 'bg-yellow-500/20',
    accentBorder: 'border-yellow-400/60',
    accentText: 'text-yellow-300',
  },
  {
    id: 'zone-target',
    label: 'Green Target Landing Zone',
    short: 'Zone',
    icon: CircleDot,
    accentBg: 'bg-emerald-500/20',
    accentBorder: 'border-emerald-400/60',
    accentText: 'text-emerald-300',
  },
  {
    id: 'zone-danger',
    label: 'Red Scratch / Danger Zone',
    short: 'Avoid',
    icon: AlertTriangle,
    accentBg: 'bg-rose-500/20',
    accentBorder: 'border-rose-400/60',
    accentText: 'text-rose-300',
  },
  {
    id: 'freehand',
    label: 'Freehand Chalk Pen',
    short: 'Chalk',
    icon: Pencil,
    defaultColor: '#f8fafc',
    defaultStyle: 'solid',
    accentBg: 'bg-zinc-200/15',
    accentBorder: 'border-zinc-300/50',
    accentText: 'text-zinc-100',
  },
  {
    id: 'text',
    label: 'Add Text Callout',
    short: 'Label',
    icon: Type,
    defaultColor: '#f8fafc',
    accentBg: 'bg-indigo-500/20',
    accentBorder: 'border-indigo-400/60',
    accentText: 'text-indigo-200',
  },
  {
    id: 'eraser',
    label: 'Erase Markups or Return Balls',
    short: 'Erase',
    icon: Eraser,
    accentBg: 'bg-rose-500/25',
    accentBorder: 'border-rose-400/70',
    accentText: 'text-rose-300',
  },
];

// Up-and-right quarter-fan offsets [+x, -y] that fit cleanly inside 320px portrait & short landscape
const NORMAL_OFFSETS: ReadonlyArray<{ x: number; y: number }> = [
  { x: 4, y: -186 },   // Shot
  { x: 64, y: -178 },  // Cue Path
  { x: 122, y: -156 }, // Curve
  { x: 172, y: -118 }, // Tangent
  { x: 206, y: -64 },  // Zone
  { x: 4, y: -126 },   // Avoid
  { x: 58, y: -116 },  // Chalk
  { x: 108, y: -90 },  // Label
  { x: 144, y: -46 },  // Erase
];

const COMPACT_OFFSETS: ReadonlyArray<{ x: number; y: number }> = [
  { x: 4, y: -148 },   // Shot
  { x: 54, y: -144 },  // Cue Path
  { x: 104, y: -132 }, // Curve
  { x: 152, y: -108 }, // Tangent
  { x: 194, y: -66 },  // Zone
  { x: 4, y: -98 },    // Avoid
  { x: 52, y: -92 },   // Chalk
  { x: 100, y: -76 },  // Label
  { x: 144, y: -46 },  // Erase
];

const STROKE_STYLE_ORDER: readonly StrokeStyle[] = ['solid', 'dashed', 'dotted'];

// Every satellite (the tools and Move) is one circular orb, like the right-thumb wheel's: an
// icon chip over a short label. The chip is kept small enough that the longest label
// ("Cue Path") stays inside the circle.
const ORB_SIZE = { normal: 'w-[48px] h-[48px]', compact: 'w-[44px] h-[44px]' } as const;
const ORB_CHIP = { normal: 'w-[22px] h-[22px]', compact: 'w-[18px] h-[18px]' } as const;

interface ToolRadialDiscProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hidden?: boolean;
  compact?: boolean;
  /**
   * First-use discovery cue: 'show' glows the orb and floats a name chip above it,
   * 'fade' lets the chip fade away. Leave unset once the person knows this menu.
   */
  hint?: 'show' | 'fade' | null;
  toolMode: ToolMode;
  drawColor: string;
  drawStrokeStyle: StrokeStyle;
  drawArrowEnd: boolean;
  curveBendPreset: CurveBendPreset;
  snapEnabled: boolean;
  annotationCount: number;
  onSelectTool: (mode: ToolMode, defaultColor?: string, defaultStyle?: StrokeStyle) => void;
  onChangeColor: (color: string) => void;
  onChangeStrokeStyle: (style: StrokeStyle) => void;
  onToggleArrowEnd: () => void;
  onChangeCurveBendPreset: (preset: CurveBendPreset) => void;
  onToggleSnap: () => void;
  onClearAnnotations: () => void;
}

export default function ToolRadialDisc({
  open,
  onOpenChange,
  hidden = false,
  compact = false,
  hint = null,
  toolMode,
  drawColor,
  drawStrokeStyle,
  drawArrowEnd,
  curveBendPreset,
  snapEnabled,
  annotationCount,
  onSelectTool,
  onChangeColor,
  onChangeStrokeStyle,
  onToggleArrowEnd,
  onChangeCurveBendPreset,
  onToggleSnap,
  onClearAnnotations,
}: ToolRadialDiscProps) {
  const [hoveredId, setHoveredId] = useState<ToolMode | null>(null);
  const holdRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    flickMode: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);

  useEffect(() => {
    if (!open) setHoveredId(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onOpenChange]);

  const offsets = compact ? COMPACT_OFFSETS : NORMAL_OFFSETS;
  const moveOffset = compact ? { x: 4, y: -50 } : { x: 4, y: -62 };

  const commitTool = useCallback(
    (id: ToolMode) => {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(12);
        } catch {
          // ignore
        }
      }
      if (id === 'move') {
        onSelectTool('move');
      } else {
        const meta = RADIAL_TOOLS.find((t) => t.id === id);
        onSelectTool(id, meta?.defaultColor, meta?.defaultStyle);
      }
      onOpenChange(false);
      setHoveredId(null);
    },
    [onOpenChange, onSelectTool]
  );

  const handleOrbPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const wasOpen = open;
    const timer = !wasOpen
      ? setTimeout(() => {
          if (holdRef.current && holdRef.current.pointerId === e.pointerId) {
            holdRef.current.flickMode = true;
            onOpenChange(true);
          }
        }, 150)
      : null;

    holdRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      flickMode: false,
      timer,
    };
  };

  const handleOrbPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const h = holdRef.current;
    if (!h || h.pointerId !== e.pointerId) return;

    const dx = e.clientX - h.startX;
    const dy = e.clientY - h.startY;
    const dist = Math.hypot(dx, dy);

    if (!h.flickMode && dist > 18) {
      if (h.timer) clearTimeout(h.timer);
      h.flickMode = true;
      onOpenChange(true);
    }

    if (h.flickMode) {
      let bestId: ToolMode | null = null;
      let bestDist = 48;
      for (let i = 0; i < RADIAL_TOOLS.length; i++) {
        const off = offsets[i];
        const d = Math.hypot(dx - off.x, dy - off.y);
        if (d < bestDist) {
          bestDist = d;
          bestId = RADIAL_TOOLS[i].id;
        }
      }
      const dMove = Math.hypot(dx - moveOffset.x, dy - moveOffset.y);
      if (dMove < bestDist) {
        bestDist = dMove;
        bestId = 'move';
      }
      setHoveredId(bestId);
    }
  };

  const handleOrbPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const h = holdRef.current;
    if (!h || h.pointerId !== e.pointerId) return;
    if (h.timer) clearTimeout(h.timer);
    holdRef.current = null;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (h.flickMode) {
      if (hoveredId) {
        commitTool(hoveredId);
      } else {
        onOpenChange(false);
        setHoveredId(null);
      }
    } else {
      onOpenChange(!open);
      setHoveredId(null);
    }
  };

  const handleOrbPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    const h = holdRef.current;
    if (h?.timer) clearTimeout(h.timer);
    holdRef.current = null;
    setHoveredId(null);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  };

  const isDrawToolActive = toolMode !== 'move' && toolMode !== 'shoot';
  const activeToolMeta = RADIAL_TOOLS.find((t) => t.id === toolMode) ?? null;
  const hoveredMeta =
    hoveredId === 'move'
      ? { label: 'Move & Arrange Balls', short: 'Move', accentText: 'text-emerald-300' }
      : RADIAL_TOOLS.find((t) => t.id === hoveredId) ?? null;

  const supportsColorStyle =
    toolMode === 'object-line' ||
    toolMode === 'cue-path' ||
    toolMode === 'curve' ||
    toolMode === 'freehand' ||
    toolMode === 'text';

  const cycleStrokeStyle = () => {
    const idx = STROKE_STYLE_ORDER.indexOf(drawStrokeStyle);
    onChangeStrokeStyle(STROKE_STYLE_ORDER[(idx + 1) % STROKE_STYLE_ORDER.length]);
  };

  const cycleColor = () => {
    const idx = DRAW_COLOR_SWATCHES.findIndex((c) => c.hex === drawColor);
    const next = DRAW_COLOR_SWATCHES[(idx + 1) % DRAW_COLOR_SWATCHES.length];
    onChangeColor(next.hex);
  };

  const cycleCurveBend = () => {
    const idx = CURVE_BEND_PRESETS.findIndex((p) => p.id === curveBendPreset);
    const next = CURVE_BEND_PRESETS[(idx + 1) % CURVE_BEND_PRESETS.length];
    onChangeCurveBendPreset(next.id);
  };

  const TriggerIcon = activeToolMeta
    ? activeToolMeta.icon
    : toolMode === 'shoot'
      ? CueIcon
      : Hand;

  const activeBendLabel =
    CURVE_BEND_PRESETS.find((p) => p.id === curveBendPreset)?.label ?? 'Gentle';

  return (
    <>
      {open && (
        <div
          aria-hidden="true"
          data-testid="tool-radial-backdrop"
          onPointerDown={() => {
            onOpenChange(false);
            setHoveredId(null);
          }}
          className="fixed inset-0 z-40 bg-zinc-950/55 backdrop-blur-[2px] transition-opacity duration-150"
        />
      )}

      <div
        className={`relative z-50 transition-opacity duration-150 ${
          hidden && !open ? 'opacity-15 pointer-events-none' : 'opacity-100'
        }`}
      >
        {/* First-use name chip (never blocks a tap) */}
        {hint && !open && !isDrawToolActive && (
          <div
            aria-hidden="true"
            data-testid="orb-hint-tools"
            className={`pointer-events-none absolute left-0 bottom-[52px] ${
              hint === 'fade' ? 'tg-chip-out' : 'tg-chip-in'
            }`}
          >
            <div className="px-2.5 py-1 rounded-full bg-zinc-950/92 border border-emerald-400/55 backdrop-blur-xl shadow-xl text-[11px] font-bold text-emerald-100 whitespace-nowrap">
              Draw tools
            </div>
          </div>
        )}

        {/* Closed-state tiny floating active-tool & 1-tap style micro-pill right above orb */}
        {!open && isDrawToolActive && (
          <div
            data-testid="active-draw-micro-pill"
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute left-0 bottom-[52px] flex items-center gap-1 px-1.5 py-1 rounded-full bg-zinc-950/90 border border-white/15 backdrop-blur-xl shadow-xl whitespace-nowrap"
          >
            <button
              type="button"
              onClick={() => onOpenChange(true)}
              className="flex items-center gap-1 pl-1 pr-1.5 text-[10.5px] font-bold text-white hover:text-sky-200"
              title="Open tool disc"
            >
              <span
                className="w-2.5 h-2.5 rounded-full border border-white/40 flex-shrink-0"
                style={{
                  backgroundColor:
                    toolMode === 'eraser'
                      ? '#fb7185'
                      : toolMode === 'zone-target'
                        ? '#34d399'
                        : toolMode === 'zone-danger'
                          ? '#fb7185'
                          : drawColor,
                }}
              />
              <span>{activeToolMeta?.short ?? 'Draw'}</span>
            </button>

            {supportsColorStyle && (
              <>
                <button
                  type="button"
                  onClick={cycleColor}
                  title="Cycle markup color"
                  aria-label="Cycle markup color"
                  className="w-5 h-5 rounded-full border border-white/30 flex items-center justify-center hover:scale-105 transition-transform"
                  style={{ backgroundColor: drawColor }}
                />
                {toolMode !== 'text' && (
                  <button
                    type="button"
                    onClick={cycleStrokeStyle}
                    title={`Stroke: ${drawStrokeStyle} (tap to cycle)`}
                    className="h-5 px-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[9.5px] font-semibold text-zinc-200 capitalize"
                  >
                    {drawStrokeStyle}
                  </button>
                )}
                {toolMode === 'curve' && (
                  <button
                    type="button"
                    onClick={cycleCurveBend}
                    title="Cycle curve bend intensity"
                    className={`h-5 px-1.5 rounded-full text-[9.5px] font-bold ${
                      curveBendPreset === 'masse'
                        ? 'bg-amber-400/90 text-zinc-950'
                        : 'bg-sky-400/25 text-sky-200 border border-sky-400/35'
                    }`}
                  >
                    {activeBendLabel === 'Heavy Massé' ? 'Massé' : activeBendLabel}
                  </button>
                )}
              </>
            )}

            {toolMode === 'eraser' && annotationCount > 0 && (
              <button
                type="button"
                onClick={onClearAnnotations}
                className="h-5 px-1.5 rounded-full bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400/40 text-rose-200 text-[9.5px] font-bold flex items-center gap-0.5"
              >
                <Trash2 className="w-2.5 h-2.5" />
                <span>{annotationCount}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onSelectTool('move')}
              title="Done drawing — return to Move"
              aria-label="Exit draw mode to Move"
              className="h-5 px-1.5 rounded-full bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/40 text-emerald-200 text-[9.5px] font-bold flex items-center gap-0.5"
            >
              <Hand className="w-2.5 h-2.5" />
              <span>Move</span>
            </button>
          </div>
        )}

        {/* Flick Hover Label Pill */}
        {open && hoveredMeta && (
          <div
            className={`absolute left-0 ${
              compact ? '-top-[216px]' : '-top-[264px]'
            } px-3 py-1 rounded-full bg-zinc-900/95 border border-sky-400/50 text-xs font-bold text-white shadow-2xl whitespace-nowrap pointer-events-none`}
          >
            <span className={hoveredMeta.accentText}>{hoveredMeta.short}</span>
            <span className="text-zinc-400 font-normal ml-1.5">· {hoveredMeta.label}</span>
          </div>
        )}

        {/* Orbital 2-Row Color & Style Card above the fan when open (never clips off screen!) */}
        {open && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className={`absolute left-0 ${
              compact ? '-top-[224px]' : '-top-[276px]'
            } w-[min(324px,calc(100vw-20px))] flex flex-col gap-1.5 p-2 rounded-2xl bg-zinc-900/95 border border-white/15 backdrop-blur-xl shadow-2xl`}
            style={{
              opacity: hoveredMeta ? 0 : 1,
              transition: 'opacity 140ms ease',
            }}
          >
            {/* Row 1: All 6 Color Swatches + Clear All Pill */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {DRAW_COLOR_SWATCHES.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    title={c.label}
                    aria-label={c.label}
                    data-testid={`radial-color-${c.hex.replace('#', '')}`}
                    onClick={() => onChangeColor(c.hex)}
                    className={`w-5 h-5 rounded-full border-2 transition-transform ${
                      drawColor === c.hex
                        ? 'border-white scale-110 shadow-sm'
                        : 'border-white/25 hover:scale-105'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>

              {annotationCount > 0 && (
                <button
                  type="button"
                  data-testid="draw-clear-all"
                  onClick={() => {
                    onClearAnnotations();
                    onOpenChange(false);
                  }}
                  title="Clear all drawn markups on this frame"
                  className="h-6 px-2 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/45 text-rose-200 text-[10.5px] font-bold flex items-center gap-1 whitespace-nowrap flex-shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear ({annotationCount})</span>
                </button>
              )}
            </div>

            {/* Row 2: Stroke · Arrow · Snap · Curve Presets (wraps cleanly, zero horizontal clipping) */}
            <div className="flex items-center gap-1 flex-wrap">
              <button
                type="button"
                onClick={cycleStrokeStyle}
                title={`Stroke style: ${drawStrokeStyle} (tap to cycle)`}
                className="h-6 px-2 rounded-lg bg-zinc-950/80 hover:bg-zinc-800 border border-white/10 text-[10.5px] font-semibold text-zinc-200 flex items-center gap-1 whitespace-nowrap flex-shrink-0 capitalize"
              >
                <svg width="16" height="6" viewBox="0 0 16 6" className="flex-shrink-0">
                  <line
                    x1="1"
                    y1="3"
                    x2="15"
                    y2="3"
                    stroke={drawColor}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray={
                      drawStrokeStyle === 'dashed'
                        ? '4 3'
                        : drawStrokeStyle === 'dotted'
                          ? '1 3.2'
                          : undefined
                    }
                  />
                </svg>
                <span>{drawStrokeStyle}</span>
              </button>

              <button
                type="button"
                onClick={onToggleArrowEnd}
                title="Toggle arrowhead on lines & curves"
                className={`h-6 px-2 rounded-lg text-[10.5px] font-semibold border flex items-center gap-1 whitespace-nowrap flex-shrink-0 transition-colors ${
                  drawArrowEnd
                    ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200'
                    : 'bg-zinc-950/75 border-white/10 text-zinc-400'
                }`}
              >
                <ArrowUpRight className="w-3 h-3" />
                <span>Arrow</span>
              </button>

              <button
                type="button"
                onClick={onToggleSnap}
                title="Snap lines to balls and pockets"
                data-testid="radial-snap-toggle"
                className={`h-6 px-2 rounded-lg text-[10.5px] font-semibold border flex items-center gap-1 whitespace-nowrap flex-shrink-0 transition-colors ${
                  snapEnabled
                    ? 'bg-sky-500/20 border-sky-400/45 text-sky-200'
                    : 'bg-zinc-950/75 border-white/10 text-zinc-400'
                }`}
              >
                <Magnet className="w-3 h-3" />
                <span>Snap</span>
              </button>

              {toolMode === 'curve' && (
                <div className="flex items-center gap-0.5 bg-zinc-950/80 p-0.5 rounded-lg border border-sky-400/25 flex-shrink-0">
                  {CURVE_BEND_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`curve-preset-${preset.id}`}
                      onClick={() => onChangeCurveBendPreset(preset.id)}
                      className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold whitespace-nowrap transition-colors ${
                        curveBendPreset === preset.id
                          ? preset.id === 'masse'
                            ? 'bg-amber-400 text-zinc-950'
                            : 'bg-sky-400 text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {preset.id === 'masse' ? 'Massé' : preset.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Move Return Orb (right above trigger orb when open) */}
        <button
          type="button"
          data-testid="tool-move"
          aria-label="Move and arrange balls"
          onClick={() => commitTool('move')}
          onPointerEnter={() => setHoveredId('move')}
          onPointerLeave={() => setHoveredId((prev) => (prev === 'move' ? null : prev))}
          style={{
            transform: open
              ? `translate(${moveOffset.x}px, ${moveOffset.y}px) scale(${hoveredId === 'move' ? 1.1 : 1})`
              : 'translate(0px, 0px) scale(0.3)',
            opacity: open ? 1 : 0,
            pointerEvents: open ? 'auto' : 'none',
            transition: `transform 210ms cubic-bezier(0.22, 1.35, 0.36, 1), opacity 150ms ease`,
          }}
          className={`absolute bottom-0 left-0 ${ORB_SIZE[compact ? 'compact' : 'normal']} rounded-full border backdrop-blur-xl shadow-[0_10px_28px_rgba(0,0,0,0.65)] flex flex-col items-center justify-center gap-0.5 ${
            toolMode === 'move'
              ? 'bg-emerald-500 text-zinc-950 border-emerald-200'
              : hoveredId === 'move'
                ? 'bg-zinc-800 border-white ring-2 ring-emerald-400/50'
                : 'bg-zinc-900/94 border-emerald-400/55'
          }`}
        >
          <div
            className={`${ORB_CHIP[compact ? 'compact' : 'normal']} rounded-full flex items-center justify-center ${
              toolMode === 'move' ? 'bg-black/15 text-current' : 'bg-emerald-500/20 text-emerald-300'
            }`}
          >
            <Hand className="w-3.5 h-3.5" />
          </div>
          <span
            className={`text-[8.5px] font-bold leading-none tracking-tight ${
              toolMode === 'move' ? 'text-current' : 'text-zinc-100'
            }`}
          >
            Move
          </span>
        </button>

        {/* 9 Quarter-Fan Circular Drawing Tool Satellite Orbs */}
        {RADIAL_TOOLS.map((tool, idx) => {
          const Icon = tool.icon;
          const off = offsets[idx];
          const isActive = toolMode === tool.id;
          const isHovered = hoveredId === tool.id;

          return (
            <button
              key={tool.id}
              type="button"
              data-testid={`tool-${tool.id}`}
              aria-label={tool.label}
              title={tool.label}
              onClick={() => commitTool(tool.id)}
              onPointerEnter={() => setHoveredId(tool.id)}
              onPointerLeave={() => setHoveredId((prev) => (prev === tool.id ? null : prev))}
              style={{
                transform: open
                  ? `translate(${off.x}px, ${off.y}px) scale(${isHovered ? 1.14 : 1})`
                  : 'translate(0px, 0px) scale(0.3)',
                opacity: open ? 1 : 0,
                pointerEvents: open ? 'auto' : 'none',
                transition: `transform 230ms cubic-bezier(0.22, 1.35, 0.36, 1) ${
                  open ? idx * 18 : 0
                }ms, opacity 150ms ease ${open ? idx * 14 : 0}ms`,
              }}
              className={`absolute bottom-0 left-0 ${ORB_SIZE[compact ? 'compact' : 'normal']} rounded-full border backdrop-blur-xl shadow-[0_10px_28px_rgba(0,0,0,0.68)] flex flex-col items-center justify-center gap-0.5 ${
                isActive
                  ? tool.id === 'eraser'
                    ? 'bg-rose-500 text-white border-rose-200 ring-2 ring-rose-400/50'
                    : 'bg-sky-400 text-zinc-950 border-white ring-2 ring-sky-300/50'
                  : isHovered
                    ? 'bg-zinc-800 border-white ring-2 ring-sky-400/50'
                    : `bg-zinc-900/94 ${tool.accentBorder}`
              }`}
            >
              <div
                className={`${ORB_CHIP[compact ? 'compact' : 'normal']} rounded-full flex items-center justify-center ${
                  isActive ? 'bg-black/15 text-current' : `${tool.accentBg} ${tool.accentText}`
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </div>
              <span
                className={`text-[8.5px] font-bold leading-none tracking-tight ${
                  isActive ? 'text-current' : 'text-zinc-100'
                }`}
              >
                {tool.short}
              </span>
            </button>
          );
        })}

        {/* Main Left-Thumb Radial Disc Trigger Orb */}
        <button
          type="button"
          data-testid="tool-radial-trigger"
          aria-label={open ? 'Close drawing tools disc' : 'Open drawing tools disc'}
          aria-expanded={open}
          onPointerDown={handleOrbPointerDown}
          onPointerMove={handleOrbPointerMove}
          onPointerUp={handleOrbPointerUp}
          onPointerCancel={handleOrbPointerCancel}
          style={
            !open && isDrawToolActive && toolMode !== 'eraser'
              ? {
                  borderColor: drawColor,
                  boxShadow: `0 0 18px ${drawColor}55`,
                }
              : undefined
          }
          className={`relative w-11 h-11 rounded-2xl flex items-center justify-center border-2 transition-all duration-200 touch-none select-none shadow-xl ${
            hint === 'show' && !open ? 'tg-orb-breath' : ''
          } ${
            open
              ? 'bg-zinc-100 text-zinc-950 border-white rotate-90 scale-95'
              : toolMode === 'eraser'
                ? 'bg-rose-500/90 text-white border-rose-200 shadow-[0_0_20px_rgba(244,63,94,0.45)]'
                : isDrawToolActive
                  ? 'bg-zinc-900/95 text-white hover:brightness-110'
                  : toolMode === 'shoot'
                    ? 'bg-amber-400/20 text-amber-300 border-amber-400/65 hover:bg-amber-400/30 shadow-[0_0_16px_rgba(251,191,36,0.28)]'
                    : 'bg-zinc-950/88 text-emerald-300 border-emerald-400/55 hover:bg-zinc-900 shadow-[0_0_16px_rgba(220,207,169,0.25)]'
          }`}
        >
          {hint === 'show' && !open && (
            <span
              aria-hidden="true"
              className="tg-orb-ripple pointer-events-none absolute -inset-0.5 rounded-2xl border-2 border-emerald-300"
            />
          )}
          {open ? (
            <X className="w-5 h-5 stroke-[2.5]" />
          ) : (
            <>
              <TriggerIcon
                className="w-5 h-5 stroke-[2.2]"
                style={
                  isDrawToolActive && toolMode !== 'eraser' ? { color: drawColor } : undefined
                }
              />
              {isDrawToolActive && (
                <span
                  aria-hidden="true"
                  className="absolute -top-1 -right-1 w-3 h-3 rounded-full border-2 border-zinc-950"
                  style={{
                    backgroundColor:
                      toolMode === 'eraser'
                        ? '#fb7185'
                        : toolMode === 'zone-target'
                          ? '#34d399'
                          : toolMode === 'zone-danger'
                            ? '#fb7185'
                            : drawColor,
                  }}
                />
              )}
            </>
          )}
        </button>
      </div>
    </>
  );
}
