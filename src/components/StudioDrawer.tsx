import { useEffect, useState } from 'react';
import {
  Bookmark,
  Check,
  Download,
  Grid3X3,
  LayoutGrid,
  Link2,
  Palette,
  Shuffle,
  Sparkles,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BallStyleId,
  ClothColorId,
  ClothSpeedId,
  Drill,
  DrillDifficulty,
  DrillProgress,
  PlacedBall,
  SavedDiagram,
  TableBrandId,
  TableSizeId,
} from '@/types/tangent';
import {
  BALL_STYLES,
  CLOTH_COLORS,
  CLOTH_SPEEDS,
  feltToTablePx,
  TABLE_ARTWORK,
  TABLE_BRANDS,
  TABLE_SIZES,
} from '@/lib/table-spec';
import {
  generateEightBallRack,
  generateNineBallRack,
  generateSnookerRack,
  generateTenBallRack,
} from '@/lib/ball-placement';
import { BUILT_IN_DRILLS } from '@/lib/drills';
import Ball from './Ball';

export type DrawerTab = 'drills' | 'racks' | 'saved' | 'table';

interface StudioDrawerProps {
  open: boolean;
  initialTab: DrawerTab;
  activeDrillId: string | null;
  ballCount: number;
  annotationCount: number;
  frameCount: number;
  previewBalls?: readonly PlacedBall[];
  hasUnsavedWork?: boolean;
  defaultSaveTitle?: string;
  tableSizeId: TableSizeId;
  tableBrandId: TableBrandId;
  clothColorId: ClothColorId;
  clothSpeedId: ClothSpeedId;
  ballStyleId: BallStyleId;
  showDiamondGrid: boolean;
  savedDiagrams: readonly SavedDiagram[];
  drillProgress: Record<string, DrillProgress>;
  onClose: () => void;
  onSelectDrill: (drill: Drill) => void;
  onApplyRack: (title: string, balls: PlacedBall[], forceSizeId?: TableSizeId) => void;
  onRandomLayout: () => void;
  onClearAll: () => void;
  onSaveDiagram: (name: string) => void;
  onLoadDiagram: (diagram: SavedDiagram) => void;
  onDeleteDiagram: (id: string) => void;
  onExportPng: () => void;
  onCopyShareLink: () => void;
  onChangeTableSize: (size: TableSizeId) => void;
  onChangeTableBrand: (brand: TableBrandId) => void;
  onChangeClothColor: (color: ClothColorId) => void;
  onChangeClothSpeed: (speed: ClothSpeedId) => void;
  onChangeBallStyle: (style: BallStyleId) => void;
  onToggleDiamondGrid: () => void;
}

const DIFF_STYLE: Record<DrillDifficulty, { label: string; cls: string }> = {
  beginner: { label: 'Beginner', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  intermediate: { label: 'Intermediate', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  advanced: { label: 'Advanced', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
};

function MiniTablePreview({
  balls,
  clothColorId,
  ballStyleId,
}: {
  balls: readonly PlacedBall[];
  clothColorId: ClothColorId;
  ballStyleId: BallStyleId;
}) {
  const feltFill = CLOTH_COLORS[clothColorId].previewFelt;
  return (
    <svg
      viewBox={`0 0 ${TABLE_ARTWORK.width} ${TABLE_ARTWORK.height}`}
      className="w-20 h-[44px] flex-shrink-0 rounded-md overflow-hidden border border-amber-900/60 bg-[#521a09]"
    >
      <rect x="0" y="0" width={TABLE_ARTWORK.width} height={TABLE_ARTWORK.height} fill="#5c1d09" />
      <rect
        x={TABLE_ARTWORK.felt.left - 18}
        y={TABLE_ARTWORK.felt.top - 18}
        width={TABLE_ARTWORK.felt.width + 36}
        height={TABLE_ARTWORK.felt.height + 36}
        rx="24"
        fill={feltFill}
        opacity="0.75"
      />
      <rect
        x={TABLE_ARTWORK.felt.left}
        y={TABLE_ARTWORK.felt.top}
        width={TABLE_ARTWORK.felt.width}
        height={TABLE_ARTWORK.felt.height}
        fill={feltFill}
      />
      {TABLE_ARTWORK.pockets.map((p) => (
        <circle key={p.id} cx={p.x} cy={p.y} r={p.radius * 1.15} fill="#090b0f" />
      ))}
      {balls.map((b) => {
        const px = feltToTablePx({ u: b.u, v: b.v });
        return (
          <g key={b.id} transform={`translate(${px.x}, ${px.y})`}>
            <Ball ballType={b.ballType} radius={34} ballStyle={ballStyleId} showShadow={false} />
          </g>
        );
      })}
    </svg>
  );
}

export default function StudioDrawer({
  open,
  initialTab,
  activeDrillId,
  ballCount,
  annotationCount,
  frameCount,
  previewBalls = [],
  hasUnsavedWork = true,
  defaultSaveTitle = '',
  tableSizeId,
  tableBrandId,
  clothColorId,
  clothSpeedId,
  ballStyleId,
  showDiamondGrid,
  savedDiagrams,
  drillProgress,
  onClose,
  onSelectDrill,
  onApplyRack,
  onRandomLayout,
  onClearAll,
  onSaveDiagram,
  onLoadDiagram,
  onDeleteDiagram,
  onExportPng,
  onCopyShareLink,
  onChangeTableSize,
  onChangeTableBrand,
  onChangeClothColor,
  onChangeClothSpeed,
  onChangeBallStyle,
  onToggleDiamondGrid,
}: StudioDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const [diffFilter, setDiffFilter] = useState<'all' | DrillDifficulty>('all');
  const [catFilter, setCatFilter] = useState<'all' | Drill['category']>('all');
  const [saveName, setSaveName] = useState('');

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  if (!open) return null;

  const DRILL_CATEGORIES: ReadonlyArray<'all' | Drill['category']> = [
    'all',
    'Stroke',
    'Cue Ball Control',
    'Cut Shots',
    'Banks',
    'Patterns',
    'Safety',
    'Specialty',
  ];

  const filteredDrills = BUILT_IN_DRILLS.filter(
    (d) =>
      (diffFilter === 'all' || d.difficulty === diffFilter) &&
      (catFilter === 'all' || d.category === catFilter)
  );

  const fallbackSaveTitle =
    defaultSaveTitle && defaultSaveTitle !== 'Untitled Shot'
      ? defaultSaveTitle
      : `Shot Layout (${previewBalls.length} balls)`;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = saveName.trim() || fallbackSaveTitle;
    if (!trimmed) return;
    onSaveDiagram(trimmed);
    setSaveName('');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-stretch md:justify-end bg-black/65 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="Tangent Studio Library"
        className="w-full md:w-[410px] max-h-[86dvh] md:max-h-full bg-zinc-950 border-t md:border-t-0 md:border-l border-white/10 rounded-t-3xl md:rounded-none shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="md:hidden flex justify-center pt-2.5 pb-1">
          <div className="w-10 h-1 rounded-full bg-zinc-700" />
        </div>

        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <div>
            <h2 className="text-base font-semibold text-white tracking-tight">Tangent Library</h2>
            <p className="text-xs text-zinc-400">
              {ballCount} {ballCount === 1 ? 'ball' : 'balls'} · {annotationCount}{' '}
              {annotationCount === 1 ? 'markup' : 'markups'} · {frameCount}{' '}
              {frameCount === 1 ? 'frame' : 'frames'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-4 pt-3 pb-2">
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-zinc-900 border border-white/5">
            {(
              [
                { id: 'drills', label: 'Drills', icon: Target },
                { id: 'racks', label: 'Racks', icon: LayoutGrid },
                { id: 'saved', label: `Saved`, icon: Bookmark },
                { id: 'table', label: 'Table', icon: Palette },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`flex items-center justify-center gap-1 py-2 px-1.5 rounded-lg text-xs font-medium transition-all ${
                  tab === id
                    ? 'bg-emerald-500 text-zinc-950 font-semibold shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/5'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {/* DRILLS TAB */}
          {tab === 'drills' && (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  {(['all', 'beginner', 'intermediate', 'advanced'] as const).map((diff) => (
                    <button
                      key={diff}
                      type="button"
                      onClick={() => setDiffFilter(diff)}
                      className={`px-3 py-1 rounded-full text-xs font-medium capitalize border transition-colors whitespace-nowrap ${
                        diffFilter === diff
                          ? 'bg-white text-zinc-950 border-white'
                          : 'bg-zinc-900 text-zinc-400 border-white/10 hover:text-white'
                      }`}
                    >
                      {diff}
                    </button>
                  ))}
                </div>

                {/* Category filter pills */}
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
                  {DRILL_CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      data-testid={`drill-cat-${cat.toLowerCase().replace(/\s+/g, '-')}`}
                      onClick={() => setCatFilter(cat)}
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium border transition-colors whitespace-nowrap ${
                        catFilter === cat
                          ? 'bg-emerald-500/25 text-emerald-200 border-emerald-400/50 font-semibold'
                          : 'bg-zinc-900/70 text-zinc-400 border-white/10 hover:text-zinc-200'
                      }`}
                    >
                      {cat === 'all' ? `All (${BUILT_IN_DRILLS.length})` : cat}
                    </button>
                  ))}
                </div>
              </div>

              {filteredDrills.length === 0 && (
                <div className="rounded-2xl border border-dashed border-white/10 p-6 text-center text-xs text-zinc-400">
                  No drills match that difficulty &amp; category filter.
                </div>
              )}

              <div className="space-y-2.5">
                {filteredDrills.map((drill) => {
                  const active = activeDrillId === drill.id;
                  const style = DIFF_STYLE[drill.difficulty];
                  const prog = drillProgress[drill.id];
                  const total = prog ? prog.made + prog.missed : 0;

                  return (
                    <button
                      key={drill.id}
                      type="button"
                      onClick={() => {
                        onSelectDrill(drill);
                        onClose();
                      }}
                      className={`w-full p-3 rounded-2xl border flex items-center gap-3 text-left transition-all ${
                        active
                          ? 'bg-emerald-950/40 border-emerald-500/50'
                          : 'bg-zinc-900/70 border-white/10 hover:border-white/25'
                      }`}
                    >
                      <MiniTablePreview
                        balls={drill.steps[0].balls}
                        clothColorId={clothColorId}
                        ballStyleId={ballStyleId}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-semibold text-white truncate">
                            {drill.name}
                          </span>
                          {active && <Check className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />}
                        </div>
                        <p className="text-xs text-zinc-400 line-clamp-2 mt-0.5 leading-snug">
                          {drill.summary}
                        </p>
                        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                          <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${style.cls}`}>
                            {style.label}
                          </span>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/5 text-zinc-400">
                            {drill.category}
                          </span>
                          <span className="text-[10px] text-zinc-500">
                            {drill.steps.length} {drill.steps.length === 1 ? 'step' : 'steps'}
                          </span>
                          {total > 0 && (
                            <span className="text-[10px] text-emerald-300 font-medium">
                              · {Math.round((prog.made / total) * 100)}% ({prog.made}/{total})
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {/* RACKS TAB */}
          {tab === 'racks' && (
            <div className="space-y-2.5">
              {[
                {
                  name: '8-Ball Triangle Rack',
                  desc: 'Regulation 15-ball tight triangle on the foot spot',
                  balls: generateEightBallRack(tableSizeId === '12ft-snooker' ? '8ft' : tableSizeId),
                  forceSize: tableSizeId === '12ft-snooker' ? ('8ft' as TableSizeId) : undefined,
                },
                {
                  name: '9-Ball Diamond Rack',
                  desc: '1-ball at apex, 9-ball centered on the foot spot',
                  balls: generateNineBallRack(tableSizeId === '12ft-snooker' ? '9ft' : tableSizeId),
                  forceSize: tableSizeId === '12ft-snooker' ? ('9ft' as TableSizeId) : undefined,
                },
                {
                  name: '10-Ball Triangle Rack',
                  desc: '1-ball at apex, 10-ball centered in row 3',
                  balls: generateTenBallRack(tableSizeId === '12ft-snooker' ? '9ft' : tableSizeId),
                  forceSize: tableSizeId === '12ft-snooker' ? ('9ft' as TableSizeId) : undefined,
                },
                {
                  name: 'Full Snooker Setup (12ft)',
                  desc: '15 reds + Yellow, Green, Brown, Blue, Pink & Black on championship spots',
                  balls: generateSnookerRack(),
                  forceSize: '12ft-snooker' as TableSizeId,
                },
              ].map((preset) => (
                <button
                  key={preset.name}
                  type="button"
                  onClick={() => {
                    onApplyRack(preset.name, preset.balls, preset.forceSize);
                    onClose();
                  }}
                  className="w-full p-3 rounded-2xl bg-zinc-900/70 hover:bg-zinc-900 border border-white/10 hover:border-emerald-500/40 flex items-center gap-3 text-left transition-all"
                >
                  <MiniTablePreview
                    balls={preset.balls}
                    clothColorId={clothColorId}
                    ballStyleId={ballStyleId}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-white">{preset.name}</div>
                    <p className="text-xs text-zinc-400 mt-0.5">{preset.desc}</p>
                    <span className="inline-block text-[11px] text-zinc-500 mt-1">
                      {preset.balls.length} balls
                    </span>
                  </div>
                </button>
              ))}

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    onRandomLayout();
                    onClose();
                  }}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold transition-colors"
                >
                  <Shuffle className="w-4 h-4" />
                  Random Spread
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClearAll();
                    onClose();
                  }}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-zinc-800 hover:bg-rose-600/90 text-zinc-200 hover:text-white text-xs font-semibold border border-white/10 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                  Empty Table
                </button>
              </div>
            </div>
          )}

          {/* SAVED & SHARE TAB */}
          {tab === 'saved' && (
            <div className="space-y-4">
              {/* Quick Export / Share Actions */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onExportPng();
                    onClose();
                  }}
                  className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors"
                >
                  <Download className="w-4 h-4" />
                  Export PNG
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onCopyShareLink();
                    onClose();
                  }}
                  className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-semibold border border-white/10 transition-colors"
                >
                  <Link2 className="w-4 h-4" />
                  Copy Share Link
                </button>
              </div>

              <form onSubmit={handleSave} className="space-y-2.5">
                <div className="flex items-center gap-3 p-2.5 rounded-2xl bg-zinc-900/75 border border-white/10">
                  <MiniTablePreview
                    balls={previewBalls}
                    clothColorId={clothColorId}
                    ballStyleId={ballStyleId}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-white">
                      {hasUnsavedWork ? 'Ready to save current table' : 'No balls or markups yet'}
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                      {previewBalls.length} {previewBalls.length === 1 ? 'ball' : 'balls'} · {annotationCount}{' '}
                      {annotationCount === 1 ? 'markup' : 'markups'} · {frameCount}{' '}
                      {frameCount === 1 ? 'frame' : 'frames'}
                    </div>
                  </div>
                </div>

                <label htmlFor="tangent-save-name" className="block text-xs font-medium text-zinc-400">
                  Save layout name (leave blank for &ldquo;{fallbackSaveTitle}&rdquo;)
                </label>
                <div className="flex gap-2">
                  <input
                    id="tangent-save-name"
                    type="text"
                    value={saveName}
                    onChange={(e) => setSaveName(e.target.value)}
                    placeholder={fallbackSaveTitle}
                    className="flex-1 px-3 py-2 rounded-xl bg-zinc-900 border border-white/10 focus:border-emerald-500 focus:outline-none text-sm text-white placeholder:text-zinc-500"
                  />
                  <button
                    type="submit"
                    disabled={!hasUnsavedWork && !saveName.trim()}
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 text-sm font-semibold transition-colors"
                  >
                    Save
                  </button>
                </div>
              </form>

              {savedDiagrams.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/10 p-7 text-center">
                  <Sparkles className="w-6 h-6 text-zinc-600 mx-auto mb-2" />
                  <p className="text-sm font-medium text-zinc-300">No saved diagrams yet</p>
                  <p className="text-xs text-zinc-500 mt-1">
                    Drag balls onto the table, sketch lines or zones, and save shots to revisit anytime.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {savedDiagrams.map((item) => (
                    <div
                      key={item.id}
                      className="p-2.5 rounded-2xl bg-zinc-900/70 border border-white/10 hover:border-white/20 flex items-center gap-3"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onLoadDiagram(item);
                          onClose();
                        }}
                        className="flex items-center gap-3 flex-1 text-left min-w-0"
                      >
                        <MiniTablePreview
                          balls={item.frames[0]?.balls ?? []}
                          clothColorId={item.clothColorId}
                          ballStyleId={item.ballStyleId}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold text-white truncate">{item.name}</div>
                          <div className="text-xs text-zinc-400 mt-0.5">
                            {item.frames[0]?.balls.length ?? 0} balls · {item.frames.length}{' '}
                            {item.frames.length === 1 ? 'shot' : 'shots'}
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteDiagram(item.id)}
                        aria-label={`Delete ${item.name}`}
                        className="w-8 h-8 rounded-lg hover:bg-rose-500/20 text-zinc-500 hover:text-rose-400 flex items-center justify-center"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TABLE CUSTOMIZATION TAB */}
          {tab === 'table' && (
            <div className="space-y-5">
              {/* Table Brand / Rail Style & Pocket Tightness */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Table Style & Pocket Tightness
                </div>
                <div className="space-y-1.5">
                  {Object.values(TABLE_BRANDS).map((brand) => {
                    const active = tableBrandId === brand.id;
                    return (
                      <button
                        key={brand.id}
                        type="button"
                        onClick={() => onChangeTableBrand(brand.id)}
                        className={`w-full p-2.5 rounded-xl border flex items-center gap-2.5 text-left transition-all ${
                          active
                            ? 'bg-emerald-950/40 border-emerald-400/60 text-white'
                            : 'bg-zinc-900/70 border-white/10 hover:border-white/25'
                        }`}
                      >
                        <span
                          className="w-6 h-6 rounded-lg border border-white/25 flex-shrink-0"
                          style={{ backgroundColor: brand.swatch }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-white">{brand.label}</div>
                          <div className="text-[11px] text-zinc-400 truncate">{brand.tagline}</div>
                        </div>
                        {active && <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Cloth Color */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Cloth Color
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.values(CLOTH_COLORS)).map((c) => {
                    const active = clothColorId === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => onChangeClothColor(c.id)}
                        className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition-all ${
                          active
                            ? 'bg-emerald-950/40 border-emerald-400/60 text-white'
                            : 'bg-zinc-900/70 border-white/10 text-zinc-300 hover:border-white/25'
                        }`}
                      >
                        <span
                          className="w-6 h-6 rounded-full border border-white/25 flex-shrink-0 shadow-inner"
                          style={{ backgroundColor: c.swatch }}
                        />
                        <span className="text-xs font-medium truncate">{c.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Cloth Speed */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Cloth Speed &amp; Felt Physics
                </div>
                <div className="space-y-1.5">
                  {Object.values(CLOTH_SPEEDS).map((preset) => {
                    const active = clothSpeedId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`drawer-cloth-speed-${preset.id}`}
                        onClick={() => onChangeClothSpeed(preset.id)}
                        className={`w-full p-2.5 rounded-xl border flex items-center justify-between gap-2.5 text-left transition-all ${
                          active
                            ? 'bg-emerald-950/40 border-emerald-400/60 text-white'
                            : 'bg-zinc-900/70 border-white/10 hover:border-white/25'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-white">{preset.label}</div>
                          <div className="text-[11px] text-zinc-400 leading-snug">
                            {preset.tagline}
                          </div>
                        </div>
                        {active && <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Table Size */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Table Size & Game (Physical Scale)
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(['7ft', '8ft', '9ft', '12ft-snooker'] as TableSizeId[]).map((sizeId) => {
                    const spec = TABLE_SIZES[sizeId];
                    const active = tableSizeId === sizeId;
                    return (
                      <button
                        key={sizeId}
                        type="button"
                        onClick={() => onChangeTableSize(sizeId)}
                        className={`p-2 rounded-xl border text-center transition-all ${
                          active
                            ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-semibold'
                            : 'bg-zinc-900/70 border-white/10 text-zinc-300 hover:border-white/25'
                        }`}
                      >
                        <div className="text-xs font-bold">{spec.shortLabel}</div>
                        <div className={`text-[10px] mt-0.5 ${active ? 'text-zinc-900' : 'text-zinc-500'}`}>
                          {spec.subLabel}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-zinc-500">
                  {TABLE_SIZES[tableSizeId].description}
                </p>
              </div>

              {/* Ball Style */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Ball Set Style
                </div>
                <div className="space-y-1.5">
                  {(Object.values(BALL_STYLES)).map((st) => {
                    const active = ballStyleId === st.id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => onChangeBallStyle(st.id)}
                        className={`w-full p-2.5 rounded-xl border flex items-center justify-between text-left transition-all ${
                          active
                            ? 'bg-emerald-950/40 border-emerald-400/60'
                            : 'bg-zinc-900/70 border-white/10 hover:border-white/25'
                        }`}
                      >
                        <div>
                          <div className="text-xs font-semibold text-white">{st.label}</div>
                          <div className="text-[11px] text-zinc-400">{st.description}</div>
                        </div>
                        {active && <Check className="w-4 h-4 text-emerald-400 flex-shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Diamond Grid Toggle */}
              <button
                type="button"
                onClick={onToggleDiamondGrid}
                className={`w-full p-3 rounded-xl border flex items-center justify-between transition-colors ${
                  showDiamondGrid
                    ? 'bg-sky-950/40 border-sky-400/50 text-sky-100'
                    : 'bg-zinc-900/70 border-white/10 text-zinc-300 hover:border-white/25'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Grid3X3 className="w-4 h-4 text-sky-400" />
                  <div className="text-left">
                    <div className="text-xs font-semibold">8×4 Diamond Reference Grid</div>
                    <div className="text-[11px] text-zinc-400">
                      Align shots & drills precisely to rail diamonds
                    </div>
                  </div>
                </div>
                <span className="text-xs font-bold">{showDiamondGrid ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
