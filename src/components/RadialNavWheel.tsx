import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Save,
  Camera,
  ChevronLeft,
  CopyPlus,
  Crosshair,
  Download,
  Grid3X3,
  Image as ImageIcon,
  Palette,
  RotateCw,
  ScanEye,
  Target,
  Trash2,
  ScanLine,
  X,
} from 'lucide-react';

export type ArEntryIntent = 'simulate' | 'spot' | 'capture' | 'drill';

export interface RadialWheelAction {
  id: 'ar' | 'drills' | 'table' | 'save' | 'photo';
  label: string;
  subLabel: string;
  icon: typeof Camera;
  accentBg: string;
  accentBorder: string;
  accentText: string;
  active?: boolean;
}

/** Colorful 3-ball billiard triad mark for the floating radial menu orb */
function BilliardTriadIcon() {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 26 26"
      fill="none"
      aria-hidden="true"
      className="drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)]"
    >
      {/* Top ball: Gold 1-ball */}
      <circle cx="13" cy="7.5" r="4.8" fill="#f5b82e" stroke="#0d2316" strokeWidth="1.2" />
      <circle cx="11.5" cy="5.9" r="1.35" fill="#fff7d6" fillOpacity="0.88" />
      {/* Bottom-left ball: Cobalt 2-ball */}
      <circle cx="7.8" cy="16.8" r="4.8" fill="#3b82f6" stroke="#0d2316" strokeWidth="1.2" />
      <circle cx="6.3" cy="15.2" r="1.35" fill="#dbeafe" fillOpacity="0.85" />
      {/* Bottom-right ball: Crimson 3-ball */}
      <circle cx="18.2" cy="16.8" r="4.8" fill="#ef4444" stroke="#0d2316" strokeWidth="1.2" />
      <circle cx="16.7" cy="15.2" r="1.35" fill="#fee2e2" fillOpacity="0.85" />
    </svg>
  );
}

interface RadialNavWheelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hidden?: boolean;
  compact?: boolean;
  /**
   * First-use discovery cue: 'show' glows the orb and floats a name chip above it,
   * 'fade' lets the chip fade away. Leave unset once the person knows this menu.
   */
  hint?: 'show' | 'fade' | null;
  activeDrill: boolean;
  showDiamondGrid: boolean;
  isPortrait: boolean;
  canClear: boolean;
  /** Invoked directly on click so WebXR / Camera user activation succeeds on the exact tap! */
  onLaunchAr: (intent: ArEntryIntent) => void;
  onOpenPhotoScanner: () => void;
  onOpenDrills: () => void;
  onOpenTableStyle: () => void;
  onOpenSaveShare: () => void;
  onAddShotFrame?: () => void;
  onToggleGrid: () => void;
  onToggleRotate: () => void;
  onExportPng: () => void;
  onClearAll: () => void;
}

/**
 * Tangent Magic Radial Command Wheel:
 * - Lives as one glowing orb in the bottom-right thumb zone (zero wasted table pixels!)
 * - Supports BOTH tap-to-fan-open AND press-hold-drag-flick release in one fluid thumb gesture!
 * - Tapping "AR" expands a 4-option AR submenu (Map & Shoot · Place Balls · Capture · AR Drill)
 *   with zero reading and instant full-screen launch!
 */
export default function RadialNavWheel({
  open,
  onOpenChange,
  hidden = false,
  compact = false,
  hint = null,
  activeDrill,
  showDiamondGrid,
  isPortrait,
  canClear,
  onLaunchAr,
  onOpenPhotoScanner,
  onOpenDrills,
  onOpenTableStyle,
  onOpenSaveShare,
  onAddShotFrame,
  onToggleGrid,
  onToggleRotate,
  onExportPng,
  onClearAll,
}: RadialNavWheelProps) {
  const [hoveredId, setHoveredId] = useState<RadialWheelAction['id'] | null>(null);
  const [arSubmenuOpen, setArSubmenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const holdRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    flickMode: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    openedOnDown: boolean;
  } | null>(null);

  // Reset AR submenu whenever wheel closes
  useEffect(() => {
    if (!open) {
      setArSubmenuOpen(false);
      setHoveredId(null);
    }
  }, [open]);

  const actions: RadialWheelAction[] = [
    {
      id: 'ar',
      label: 'AR',
      subLabel: 'Cast · Capture · Drill',
      icon: ScanEye,
      accentBg: 'bg-felt-500/25',
      accentBorder: 'border-felt-400/70',
      accentText: 'text-felt-300',
    },
    {
      id: 'photo',
      label: 'Photo',
      subLabel: 'Import Pic',
      icon: ImageIcon,
      accentBg: 'bg-sky-500/20',
      accentBorder: 'border-sky-400/60',
      accentText: 'text-sky-300',
    },
    {
      id: 'drills',
      label: 'Drills',
      subLabel: 'Library',
      icon: Target,
      accentBg: activeDrill ? 'bg-felt-500/35' : 'bg-teal-500/20',
      accentBorder: activeDrill ? 'border-felt-300' : 'border-teal-400/55',
      accentText: 'text-teal-200',
      active: activeDrill,
    },
    {
      id: 'table',
      label: 'Table',
      subLabel: 'Style & Size',
      icon: Palette,
      accentBg: 'bg-amber-500/20',
      accentBorder: 'border-amber-400/55',
      accentText: 'text-amber-200',
    },
    {
      id: 'save',
      label: 'Save',
      subLabel: 'Share Link',
      icon: Save,
      accentBg: 'bg-emerald-500/25',
      accentBorder: 'border-emerald-400/55',
      accentText: 'text-emerald-200',
    },
  ];

  // True circular crescent arc centered on the bottom-right hub orb:
  // all 5 circular satellites share one exact radius and uniform angular spacing,
  // clearing both the right bezel (85° max) and the bottom dock (19° min).
  const arcRadius = compact ? 176 : 212;
  const orbSize = compact ? 46 : 52;
  const arcCenterOffset = (radius: number, deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return {
      x: -radius * Math.cos(rad),
      y: -radius * Math.sin(rad),
    };
  };
  const arcOffset = (radius: number, deg: number, size: number) => {
    const center = arcCenterOffset(radius, deg);
    const fix = (size - 44) / 2;
    return {
      x: Math.round(center.x + fix),
      y: Math.round(center.y + fix),
    };
  };

  const itemAngles = compact ? [86, 69, 52, 35, 18] : [85, 68.5, 52, 35.5, 19];
  const itemCenterOffsets = itemAngles.map((deg) => arcCenterOffset(arcRadius, deg));
  const itemOffsets: Array<{ x: number; y: number }> = itemAngles.map((deg) =>
    arcOffset(arcRadius, deg, orbSize)
  );

  // 4 clean AR submenu circular satellites along the exact same crescent arc
  const arOrbSize = compact ? 54 : 62;
  const arRadius = compact ? 174 : 208;
  const arAngles = [84, 62, 40, 18] as const;
  const arSubItems: Array<{
    intent: ArEntryIntent;
    label: string;
    icon: typeof Crosshair;
    offset: { x: number; y: number };
    ringClass: string;
    iconBg: string;
  }> = [
    {
      intent: 'simulate',
      label: 'Map & Shoot',
      icon: ScanLine,
      offset: arcOffset(arRadius, arAngles[0], arOrbSize),
      ringClass: 'border-fuchsia-400/75 text-fuchsia-200',
      iconBg: 'bg-fuchsia-500/25 text-fuchsia-300',
    },
    {
      intent: 'spot',
      label: 'Place Balls',
      icon: Crosshair,
      offset: arcOffset(arRadius, arAngles[1], arOrbSize),
      ringClass: 'border-felt-400/75 text-felt-200',
      iconBg: 'bg-felt-500/25 text-felt-300',
    },
    {
      intent: 'capture',
      label: 'Capture',
      icon: Camera,
      offset: arcOffset(arRadius, arAngles[2], arOrbSize),
      ringClass: 'border-sky-400/75 text-sky-200',
      iconBg: 'bg-sky-500/25 text-sky-300',
    },
    {
      intent: 'drill',
      label: 'AR Drill',
      icon: Target,
      offset: arcOffset(arRadius, arAngles[3], arOrbSize),
      ringClass: 'border-amber-400/75 text-amber-200',
      iconBg: 'bg-amber-500/25 text-amber-300',
    },
  ];

  const runAction = useCallback(
    (id: RadialWheelAction['id']) => {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(12);
        } catch {
          // ignore
        }
      }
      if (id === 'ar') {
        setHoveredId(null);
        setArSubmenuOpen(true);
        return;
      }
      onOpenChange(false);
      setHoveredId(null);
      switch (id) {
        case 'photo':
          onOpenPhotoScanner();
          break;
        case 'drills':
          onOpenDrills();
          break;
        case 'table':
          onOpenTableStyle();
          break;
        case 'save':
          onOpenSaveShare();
          break;
      }
    },
    [
      onOpenChange,
      onOpenDrills,
      onOpenPhotoScanner,
      onOpenSaveShare,
      onOpenTableStyle,
    ]
  );

  // Close on Escape key (before App-level Escape exits tool mode)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.preventDefault();
        if (arSubmenuOpen) setArSubmenuOpen(false);
        else onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [arSubmenuOpen, open, onOpenChange]);

  // Press-hold-and-flick pointer tracking on the floating hub orb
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
      openedOnDown: !wasOpen,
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

    if (h.flickMode && !arSubmenuOpen) {
      let bestId: RadialWheelAction['id'] | null = null;
      let bestDist = 52;
      for (let i = 0; i < actions.length; i++) {
        const off = itemCenterOffsets[i];
        const d = Math.hypot(dx - off.x, dy - off.y);
        if (d < bestDist) {
          bestDist = d;
          bestId = actions[i].id;
        }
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
        runAction(hoveredId);
      } else {
        onOpenChange(false);
        setHoveredId(null);
      }
    } else {
      if (open && arSubmenuOpen) {
        setArSubmenuOpen(false);
      } else {
        onOpenChange(!open);
      }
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

  const hoveredAction = actions.find((a) => a.id === hoveredId) ?? null;

  return (
    <>
      {open && (
        <div
          aria-hidden="true"
          onPointerDown={() => {
            onOpenChange(false);
            setArSubmenuOpen(false);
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
        {hint && !open && (
          <div
            aria-hidden="true"
            data-testid="orb-hint-nav"
            className={`pointer-events-none absolute right-0 bottom-[52px] ${
              hint === 'fade' ? 'tg-chip-out' : 'tg-chip-in'
            }`}
            style={hint === 'show' ? { animationDelay: '200ms' } : undefined}
          >
            <div className="px-2.5 py-1 rounded-full bg-zinc-950/92 border border-emerald-400/55 backdrop-blur-xl shadow-xl text-[11px] font-bold text-emerald-100 whitespace-nowrap">
              Menu · AR
            </div>
          </div>
        )}

        {/* Flick Preview Pill */}
        {open && !arSubmenuOpen && hoveredAction && (
          <div
            className={`absolute right-1 ${
              compact ? '-top-[224px]' : '-top-[266px]'
            } px-3 py-1 rounded-full bg-zinc-900/95 border border-emerald-400/50 text-xs font-bold text-white shadow-2xl whitespace-nowrap pointer-events-none`}
          >
            <span className={hoveredAction.accentText}>{hoveredAction.label}</span>
            <span className="text-zinc-400 font-normal ml-1.5">· {hoveredAction.subLabel}</span>
          </div>
        )}

        {/* Quick Utility Strip (main wheel level) */}
        {open && !arSubmenuOpen && (
          <div
            className={`absolute right-0 ${
              compact ? '-top-[226px]' : '-top-[268px]'
            } max-w-[calc(100vw-20px)] overflow-x-auto no-scrollbar flex items-center gap-1 p-1 rounded-2xl bg-zinc-900/92 border border-white/15 backdrop-blur-xl shadow-2xl`}
            style={{
              opacity: hoveredAction ? 0 : 1,
              transition: 'opacity 140ms ease',
            }}
          >
            {onAddShotFrame && (
              <button
                type="button"
                data-testid="radial-utility-add-shot"
                onClick={() => {
                  onAddShotFrame();
                  onOpenChange(false);
                }}
                title="Add next play-by-play shot frame"
                className="h-7 px-2 rounded-xl text-[11px] font-semibold bg-emerald-500/18 text-emerald-200 hover:bg-emerald-500/28 border border-emerald-400/35 flex items-center gap-1 whitespace-nowrap flex-shrink-0"
              >
                <CopyPlus className="w-3.5 h-3.5 text-emerald-300" />
                <span>Add shot</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onToggleRotate();
                onOpenChange(false);
              }}
              title={isPortrait ? 'Landscape Table' : 'Portrait Table'}
              className="h-7 px-2 rounded-xl text-[11px] font-medium text-zinc-200 hover:bg-white/10 flex items-center gap-1 whitespace-nowrap flex-shrink-0"
            >
              <RotateCw className="w-3.5 h-3.5 text-sky-300" />
              <span>Rotate</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onToggleGrid();
                onOpenChange(false);
              }}
              title="Toggle 8×4 Diamond Grid"
              className={`h-7 px-2 rounded-xl text-[11px] font-medium flex items-center gap-1 whitespace-nowrap flex-shrink-0 ${
                showDiamondGrid
                  ? 'bg-sky-500/25 text-sky-200'
                  : 'text-zinc-200 hover:bg-white/10'
              }`}
            >
              <Grid3X3 className="w-3.5 h-3.5" />
              <span>Grid</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onExportPng();
                onOpenChange(false);
              }}
              title="Export High-Res PNG"
              className="h-7 px-2 rounded-xl text-[11px] font-medium text-zinc-200 hover:bg-white/10 flex items-center gap-1 whitespace-nowrap flex-shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-emerald-300" />
              <span>PNG</span>
            </button>
            <button
              type="button"
              disabled={!canClear}
              onClick={() => {
                onClearAll();
                onOpenChange(false);
              }}
              title="Clear Table & Markups"
              className="h-7 px-2 rounded-xl text-[11px] font-medium text-rose-300 hover:bg-rose-500/15 disabled:opacity-30 flex items-center gap-1 whitespace-nowrap flex-shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        )}

        {/* Sleek Crescent Orbital Track connecting the fanned satellite orbs */}
        {open && (() => {
          const r = arSubmenuOpen ? arRadius : arcRadius;
          const startDeg = arSubmenuOpen ? arAngles[arAngles.length - 1] : itemAngles[itemAngles.length - 1];
          const endDeg = arSubmenuOpen ? arAngles[0] : itemAngles[0];
          const svgBox = r + 48;
          const cx = svgBox - 22;
          const cy = svgBox - 22;
          const a0 = (startDeg * Math.PI) / 180;
          const a1 = (endDeg * Math.PI) / 180;
          const x0 = cx - r * Math.cos(a0);
          const y0 = cy - r * Math.sin(a0);
          const x1 = cx - r * Math.cos(a1);
          const y1 = cy - r * Math.sin(a1);
          const bandWidth = arSubmenuOpen ? (compact ? 62 : 70) : compact ? 54 : 60;
          const rOuter = r + bandWidth / 2;
          const rInner = r - bandWidth / 2;
          const ox0 = cx - rOuter * Math.cos(a0);
          const oy0 = cy - rOuter * Math.sin(a0);
          const ox1 = cx - rOuter * Math.cos(a1);
          const oy1 = cy - rOuter * Math.sin(a1);
          const ix0 = cx - rInner * Math.cos(a0);
          const iy0 = cy - rInner * Math.sin(a0);
          const ix1 = cx - rInner * Math.cos(a1);
          const iy1 = cy - rInner * Math.sin(a1);
          return (
            <svg
              aria-hidden="true"
              width={svgBox}
              height={svgBox}
              viewBox={`0 0 ${svgBox} ${svgBox}`}
              className="pointer-events-none absolute bottom-0 right-0 overflow-visible"
            >
              {/* Soft translucent dark-glass crescent backing band */}
              <path
                d={`M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`}
                fill="none"
                stroke="rgba(9, 13, 12, 0.56)"
                strokeWidth={bandWidth}
                strokeLinecap="round"
              />
              {/* Delicate outer & inner crescent rim highlights */}
              <path
                d={`M ${ox0.toFixed(1)} ${oy0.toFixed(1)} A ${rOuter} ${rOuter} 0 0 1 ${ox1.toFixed(1)} ${oy1.toFixed(1)}`}
                fill="none"
                stroke="rgba(230, 220, 192, 0.16)"
                strokeWidth={1}
                strokeLinecap="round"
              />
              <path
                d={`M ${ix0.toFixed(1)} ${iy0.toFixed(1)} A ${rInner} ${rInner} 0 0 1 ${ix1.toFixed(1)} ${iy1.toFixed(1)}`}
                fill="none"
                stroke="rgba(52, 211, 153, 0.18)"
                strokeWidth={1}
                strokeLinecap="round"
              />
              {/* Fine dotted orbital guide linking the orb centers */}
              <path
                d={`M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`}
                fill="none"
                stroke="rgba(230, 220, 192, 0.28)"
                strokeWidth={1.4}
                strokeDasharray="3 6"
                strokeLinecap="round"
              />
            </svg>
          );
        })()}

        {/* AR sub-menu (Map & Shoot · Place Balls · Capture · AR Drill) */}
        {open && arSubmenuOpen && (
          <>
            <button
              type="button"
              onClick={() => setArSubmenuOpen(false)}
              style={{ transform: compact ? 'translate(-46px, -60px)' : 'translate(-58px, -74px)' }}
              className="absolute bottom-0 right-0 h-8 px-3 rounded-full bg-zinc-900/92 border border-white/15 text-zinc-200 hover:text-white text-[11px] font-semibold flex items-center gap-1 shadow-xl"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>

            {arSubItems.map((item, idx) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.intent}
                  type="button"
                  data-testid={`radial-ar-${item.intent}`}
                  onClick={() => {
                    onOpenChange(false);
                    setArSubmenuOpen(false);
                    // Directly invoke inside user click handler so Android WebXR launches immediately!
                    onLaunchAr(item.intent);
                  }}
                  style={{
                    transform: `translate(${item.offset.x}px, ${item.offset.y}px) scale(1)`,
                    transition: `transform 220ms cubic-bezier(0.22, 1.35, 0.36, 1) ${idx * 30}ms`,
                  }}
                  className={`absolute bottom-0 right-0 ${
                    compact ? 'w-[54px] h-[54px]' : 'w-[62px] h-[62px]'
                  } rounded-full border bg-zinc-900/95 backdrop-blur-xl shadow-[0_12px_32px_rgba(0,0,0,0.7)] flex flex-col items-center justify-center gap-0.5 hover:scale-105 active:scale-95 ${item.ringClass}`}
                >
                  <div className={`${compact ? 'w-6 h-6' : 'w-7 h-7'} rounded-full flex items-center justify-center ${item.iconBg}`}>
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <span className="text-[8.5px] font-bold text-white leading-none">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </>
        )}

        {/* Main 5 Crescent-Arc Circular Satellite Orbs */}
        {!arSubmenuOpen &&
          actions.map((act, idx) => {
            const Icon = act.icon;
            const off = itemOffsets[idx];
            const isHovered = hoveredId === act.id;
            return (
              <button
                key={act.id}
                type="button"
                data-testid={`radial-action-${act.id}`}
                aria-label={`${act.label} — ${act.subLabel}`}
                onClick={() => runAction(act.id)}
                onPointerEnter={() => setHoveredId(act.id)}
                onPointerLeave={() => setHoveredId((prev) => (prev === act.id ? null : prev))}
                style={{
                  transform: open
                    ? `translate(${off.x}px, ${off.y}px) scale(${isHovered ? 1.14 : 1})`
                    : 'translate(0px, 0px) scale(0.3)',
                  opacity: open ? 1 : 0,
                  pointerEvents: open ? 'auto' : 'none',
                  transition: `transform 240ms cubic-bezier(0.22, 1.35, 0.36, 1) ${open ? idx * 24 : 0}ms, opacity 160ms ease ${open ? idx * 18 : 0}ms`,
                }}
                className={`absolute bottom-0 right-0 ${
                  compact ? 'w-[46px] h-[46px]' : 'w-[52px] h-[52px]'
                } rounded-full border backdrop-blur-xl shadow-[0_10px_28px_rgba(0,0,0,0.65)] flex flex-col items-center justify-center gap-0.5 ${
                  isHovered
                    ? 'bg-zinc-800 border-white ring-2 ring-emerald-400/50'
                    : `bg-zinc-900/92 ${act.accentBorder}`
                }`}
              >
                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center ${act.accentBg} ${act.accentText}`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </div>
                <span className="text-[9.5px] font-bold text-zinc-100 leading-none tracking-tight">
                  {act.label}
                </span>
              </button>
            );
          })}

        {/* Main Glowing Radial Hub Trigger Orb — Colorful Billiard Triad Emblem */}
        <button
          ref={triggerRef}
          type="button"
          data-testid="radial-wheel-trigger"
          aria-label={open ? 'Close Tangent Wheel' : 'Open Tangent Action Wheel'}
          aria-expanded={open}
          onPointerDown={handleOrbPointerDown}
          onPointerMove={handleOrbPointerMove}
          onPointerUp={handleOrbPointerUp}
          onPointerCancel={handleOrbPointerCancel}
          style={{
            ...(hint === 'show' && !open ? { animationDelay: '200ms' } : undefined),
            ...(!open
              ? {
                  background:
                    'radial-gradient(circle at 32% 28%, #1e6b43 0%, #0d3a23 62%, #071e13 100%)',
                  boxShadow:
                    '0 6px 20px rgba(0,0,0,0.6), inset 0 1px 1px rgba(132,202,151,0.45), 0 0 14px rgba(61,150,88,0.28)',
                }
              : undefined),
          }}
          className={`relative w-11 h-11 rounded-2xl flex items-center justify-center border transition-all duration-200 touch-none select-none shadow-xl ${
            hint === 'show' && !open ? 'tg-orb-breath' : ''
          } ${
            open
              ? 'bg-zinc-100 text-zinc-950 border-white rotate-90 scale-95'
              : 'border-felt-400/80 hover:brightness-115 active:scale-95'
          }`}
        >
          {hint === 'show' && !open && (
            <span
              aria-hidden="true"
              style={{ animationDelay: '200ms' }}
              className="tg-orb-ripple pointer-events-none absolute -inset-0.5 rounded-2xl border-2 border-felt-300"
            />
          )}
          {open ? <X className="w-5 h-5 stroke-[2.5]" /> : <BilliardTriadIcon />}
        </button>
      </div>
    </>
  );
}
