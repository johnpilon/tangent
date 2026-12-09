import {
  MousePointer2,
  MoveUpRight,
  Waypoints,
  Spline,
  Crosshair,
  CircleDot,
  AlertTriangle,
  Pencil,
  Type,
  Eraser,
  Magnet,
  Trash2,
  Zap,
} from 'lucide-react';
import type { StrokeStyle, ToolMode } from '@/types/tangent';

const COLORS = [
  { hex: '#fbbf24', label: 'Gold (Object)' },
  { hex: '#38bdf8', label: 'Cyan (Cue)' },
  { hex: '#f8fafc', label: 'Chalk White' },
  { hex: '#34d399', label: 'Emerald (Target)' },
  { hex: '#fb7185', label: 'Rose (Danger)' },
  { hex: '#fb923c', label: 'Amber (Bank)' },
] as const;

const TOOLS: Array<{
  id: ToolMode;
  label: string;
  short: string;
  icon: typeof MousePointer2;
  defaultColor?: string;
  defaultStyle?: StrokeStyle;
}> = [
  { id: 'move', label: 'Move Balls & Select', short: 'Move', icon: MousePointer2 },
  { id: 'shoot', label: 'Physics Shot Lab (Aim, Spin & Replay)', short: 'Shoot', icon: Zap },
  {
    id: 'object-line',
    label: 'Object Shot Arrow',
    short: 'Shot',
    icon: MoveUpRight,
    defaultColor: '#fbbf24',
    defaultStyle: 'solid',
  },
  {
    id: 'cue-path',
    label: 'Cue Path (Drag or Tap Bounces)',
    short: 'Cue Path',
    icon: Waypoints,
    defaultColor: '#38bdf8',
    defaultStyle: 'dashed',
  },
  {
    id: 'curve',
    label: 'Curved Follow / Draw Path',
    short: 'Curve',
    icon: Spline,
    defaultColor: '#38bdf8',
    defaultStyle: 'dashed',
  },
  {
    id: 'ghost',
    label: 'Ghost Ball & 90° Tangent Line',
    short: 'Tangent',
    icon: Crosshair,
    defaultColor: '#fbbf24',
  },
  { id: 'zone-target', label: 'Green Target Landing Zone', short: 'Zone', icon: CircleDot },
  { id: 'zone-danger', label: 'Red Scratch / Danger Zone', short: 'Avoid', icon: AlertTriangle },
  { id: 'freehand', label: 'Freehand Chalk Pen', short: 'Chalk', icon: Pencil, defaultColor: '#f8fafc', defaultStyle: 'solid' },
  { id: 'text', label: 'Add Text Callout', short: 'Label', icon: Type, defaultColor: '#f8fafc' },
  { id: 'eraser', label: 'Erase Markups or Return Balls', short: 'Erase', icon: Eraser },
];

interface DrawToolbarProps {
  toolMode: ToolMode;
  drawColor: string;
  drawStrokeStyle: StrokeStyle;
  drawArrowEnd: boolean;
  snapEnabled: boolean;
  annotationCount: number;
  selectedAnnotationId: string | null;
  onSelectTool: (mode: ToolMode, defaultColor?: string, defaultStyle?: StrokeStyle) => void;
  onChangeColor: (color: string) => void;
  onChangeStrokeStyle: (style: StrokeStyle) => void;
  onToggleArrowEnd: () => void;
  onToggleSnap: () => void;
  onDeleteSelected: () => void;
  onClearAnnotations: () => void;
}

export default function DrawToolbar({
  toolMode,
  drawColor,
  drawStrokeStyle,
  drawArrowEnd,
  snapEnabled,
  annotationCount,
  selectedAnnotationId,
  onSelectTool,
  onChangeColor,
  onChangeStrokeStyle,
  onToggleArrowEnd,
  onToggleSnap,
  onDeleteSelected,
  onClearAnnotations,
}: DrawToolbarProps) {
  const showStyleBar =
    toolMode === 'object-line' ||
    toolMode === 'cue-path' ||
    toolMode === 'curve' ||
    toolMode === 'freehand' ||
    toolMode === 'text';

  return (
    <div className="flex-shrink-0 z-30 px-2 sm:px-4 pt-1 flex flex-col items-center gap-1.5">
      {/* Contextual Drawing Style Sub-Bar */}
      {(showStyleBar || selectedAnnotationId) && (
        <div className="max-w-full flex items-center gap-2 px-2.5 py-1 rounded-xl bg-zinc-900/90 border border-white/10 backdrop-blur-md shadow-lg overflow-x-auto no-scrollbar">
          {selectedAnnotationId && toolMode === 'move' ? (
            <button
              type="button"
              onClick={onDeleteSelected}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 text-xs font-medium transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Selected Markup
            </button>
          ) : (
            <>
              {/* Color swatches */}
              <div className="flex items-center gap-1.5">
                {COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    title={c.label}
                    aria-label={c.label}
                    onClick={() => onChangeColor(c.hex)}
                    className={`w-5 h-5 rounded-full border-2 transition-transform ${
                      drawColor === c.hex
                        ? 'border-white scale-115 shadow-sm'
                        : 'border-white/20 hover:scale-105'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>

              {toolMode !== 'text' && (
                <>
                  <div className="w-px h-4 bg-white/10" />
                  {/* Stroke style */}
                  <div className="flex items-center gap-0.5 bg-zinc-950/70 p-0.5 rounded-lg border border-white/5">
                    {(['solid', 'dashed', 'dotted'] as StrokeStyle[]).map((style) => (
                      <button
                        key={style}
                        type="button"
                        onClick={() => onChangeStrokeStyle(style)}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-medium capitalize transition-colors ${
                          drawStrokeStyle === style
                            ? 'bg-white/15 text-white'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {style}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {(toolMode === 'object-line' || toolMode === 'cue-path' || toolMode === 'curve') && (
                <>
                  <div className="w-px h-4 bg-white/10" />
                  <button
                    type="button"
                    onClick={onToggleArrowEnd}
                    className={`px-2 py-0.5 rounded-lg text-[11px] font-medium border transition-colors ${
                      drawArrowEnd
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                        : 'bg-zinc-950/60 border-white/10 text-zinc-400'
                    }`}
                  >
                    Arrow {drawArrowEnd ? 'On' : 'Off'}
                  </button>
                </>
              )}

              <div className="w-px h-4 bg-white/10" />
              <button
                type="button"
                onClick={onToggleSnap}
                title="Snap lines to balls and pockets"
                className={`flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium border transition-colors ${
                  snapEnabled
                    ? 'bg-sky-500/20 border-sky-400/40 text-sky-200'
                    : 'bg-zinc-950/60 border-white/10 text-zinc-400'
                }`}
              >
                <Magnet className="w-3 h-3" />
                Snap
              </button>

              {annotationCount > 0 && (
                <button
                  type="button"
                  onClick={onClearAnnotations}
                  title="Clear all drawn markups on this frame"
                  className="px-2 py-0.5 rounded-lg text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 transition-colors"
                >
                  Clear Lines
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Main Tool Strip */}
      <div className="max-w-full rounded-2xl bg-zinc-900/90 border border-white/10 backdrop-blur-md shadow-xl px-1.5 py-1 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-0.5 sm:gap-1">
          {TOOLS.map(({ id, label, short, icon: Icon, defaultColor, defaultStyle }) => {
            const active = toolMode === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`tool-${id}`}
                title={label}
                aria-label={label}
                onClick={() => onSelectTool(id, defaultColor, defaultStyle)}
                className={`flex-shrink-0 flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-medium transition-all ${
                  active
                    ? id === 'eraser'
                      ? 'bg-rose-500/90 text-white shadow-sm'
                      : id === 'shoot'
                        ? 'bg-sky-400 text-zinc-950 font-bold shadow-sm'
                        : 'bg-emerald-500 text-zinc-950 font-semibold shadow-sm'
                    : 'text-zinc-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <Icon className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="whitespace-nowrap">{short}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
