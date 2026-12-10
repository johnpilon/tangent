import { useEffect, useState, type ReactNode } from 'react';
import { Check, Download, Link2, Save, Shuffle, Trash2, X } from 'lucide-react';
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

const DIFF_LEVEL: Record<DrillDifficulty, { label: string; pips: number }> = {
  beginner: { label: 'Beginner', pips: 1 },
  intermediate: { label: 'Intermediate', pips: 2 },
  advanced: { label: 'Advanced', pips: 3 },
};

const DRILL_CATEGORIES: ReadonlyArray<Drill['category']> = [
  'Stroke',
  'Cue Ball Control',
  'Cut Shots',
  'Banks',
  'Patterns',
  'Safety',
  'Specialty',
];

export function MiniTablePreview({
  balls,
  clothColorId,
  ballStyleId,
  className = 'w-20 h-[44px] flex-shrink-0',
}: {
  balls: readonly PlacedBall[];
  clothColorId: ClothColorId;
  ballStyleId: BallStyleId;
  className?: string;
}) {
  const feltFill = CLOTH_COLORS[clothColorId].previewFelt;
  return (
    <svg
      viewBox={`0 0 ${TABLE_ARTWORK.width} ${TABLE_ARTWORK.height}`}
      className={`${className} block rounded-[5px] overflow-hidden bg-[#4a1808]`}
    >
      <rect x="0" y="0" width={TABLE_ARTWORK.width} height={TABLE_ARTWORK.height} fill="#54200d" />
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
        <circle key={p.id} cx={p.x} cy={p.y} r={p.radius * 1.15} fill="#0e0d0b" />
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

/** Difficulty as one to three chalk marks rather than a coloured badge */
export function LevelPips({ level }: { level: DrillDifficulty }) {
  const { pips, label } = DIFF_LEVEL[level];
  return (
    <span className="inline-flex items-center gap-[3px]" role="img" aria-label={label} title={label}>
      {[1, 2, 3].map((n) => (
        <span
          key={n}
          className={`w-[5px] h-[9px] rounded-[1px] ${n <= pips ? 'bg-emerald-300' : 'bg-zinc-700'}`}
        />
      ))}
    </span>
  );
}

function SectionLabel({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-zinc-800 pb-1.5">
      <h3 className="uppercase text-[13px] tracking-[0.09em] text-zinc-300 flex-shrink-0">{children}</h3>
      {aside && <span className="text-[11px] text-zinc-500 tabular-nums truncate">{aside}</span>}
    </div>
  );
}

/** Joined button row: one choice out of a few, all of them visible at once */
function Segmented<T extends string>({
  options,
  value,
  onChange,
  testIdPrefix,
}: {
  options: ReadonlyArray<{ id: T; label: string; sub?: string }>;
  value: T;
  onChange: (id: T) => void;
  testIdPrefix?: string;
}) {
  return (
    <div
      className="grid rounded-lg border border-zinc-700 overflow-hidden bg-zinc-900"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt, i) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            data-testid={testIdPrefix ? `${testIdPrefix}-${opt.id}` : undefined}
            aria-pressed={active}
            onClick={() => onChange(opt.id)}
            className={`min-h-[42px] px-1.5 py-1.5 text-center transition-colors ${
              i > 0 ? 'border-l border-zinc-700' : ''
            } ${active ? 'bg-emerald-300 text-zinc-950' : 'text-zinc-300 hover:bg-zinc-800'}`}
          >
            <span className="block text-[13px] font-semibold leading-tight">{opt.label}</span>
            {opt.sub && (
              <span
                className={`block text-[10.5px] leading-tight mt-0.5 ${
                  active ? 'text-zinc-800' : 'text-zinc-500'
                }`}
              >
                {opt.sub}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

const CARD = 'rounded-xl border bg-zinc-900 text-left transition-colors active:bg-zinc-800';
const OUTLINE_BUTTON =
  'flex items-center justify-center gap-2 rounded-lg border border-zinc-600 text-zinc-100 text-[13px] font-semibold hover:bg-zinc-800';

const RACK_TITLES: Record<string, string> = {
  '8-Ball': '8-Ball Triangle Rack',
  '9-Ball': '9-Ball Diamond Rack',
  '10-Ball': '10-Ball Triangle Rack',
  Snooker: 'Full Snooker Setup (12ft)',
};

const TABS: ReadonlyArray<{ id: DrawerTab; label: string }> = [
  { id: 'drills', label: 'Drills' },
  { id: 'racks', label: 'Racks' },
  { id: 'saved', label: 'Saved' },
  { id: 'table', label: 'Table' },
];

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
  const [saveName, setSaveName] = useState('');

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  if (!open) return null;

  const drillGroups = DRILL_CATEGORIES.map((category) => ({
    category,
    drills: BUILT_IN_DRILLS.filter(
      (d) => d.category === category && (diffFilter === 'all' || d.difficulty === diffFilter)
    ),
  })).filter((g) => g.drills.length > 0);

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

  const isSnooker = tableSizeId === '12ft-snooker';
  const poolSize = (fallback: TableSizeId) => (isSnooker ? fallback : tableSizeId);
  const forcedSize = (fallback: TableSizeId) => (isSnooker ? fallback : undefined);
  const racks: Array<{ name: string; desc: string; balls: PlacedBall[]; forceSize?: TableSizeId }> = [
    {
      name: '8-Ball',
      desc: 'Full triangle on the foot spot',
      balls: generateEightBallRack(poolSize('8ft')),
      forceSize: forcedSize('8ft'),
    },
    {
      name: '9-Ball',
      desc: 'Diamond, 1 on the spot, 9 in the middle',
      balls: generateNineBallRack(poolSize('9ft')),
      forceSize: forcedSize('9ft'),
    },
    {
      name: '10-Ball',
      desc: 'Triangle, 10 in the middle of row three',
      balls: generateTenBallRack(poolSize('9ft')),
      forceSize: forcedSize('9ft'),
    },
    {
      name: 'Snooker',
      desc: '15 reds and six colours on their spots',
      balls: generateSnookerRack(),
      forceSize: '12ft-snooker',
    },
  ];

  const tableSummary = `${ballCount} ${ballCount === 1 ? 'ball' : 'balls'} · ${annotationCount} ${
    annotationCount === 1 ? 'markup' : 'markups'
  } · ${frameCount} ${frameCount === 1 ? 'shot' : 'shots'}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-stretch md:justify-end bg-black/70"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="Tangent Library"
        className="w-full md:w-[430px] max-h-[88dvh] md:max-h-full bg-zinc-950 border-t md:border-t-0 md:border-l border-zinc-700 rounded-t-2xl md:rounded-none shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="md:hidden flex justify-center pt-2">
          <div className="w-9 h-[3px] rounded-full bg-zinc-700" />
        </div>

        <div className="flex items-end justify-between gap-3 px-4 pt-2.5 md:pt-4">
          <div className="min-w-0">
            <h2 className="font-display text-[26px] leading-none font-semibold text-emerald-100">
              Library
            </h2>
            <p className="text-[12px] text-zinc-500 mt-1 truncate">On the table: {tableSummary}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close library"
            className="w-9 h-9 -mr-1 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs: plain words on a rule, the current one underlined in ivory */}
        <div role="tablist" className="flex gap-5 px-4 mt-2.5 border-b border-zinc-800">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              data-testid={`library-tab-${id}`}
              onClick={() => setTab(id)}
              className={`relative -mb-px pt-1.5 pb-2 uppercase text-[15px] tracking-[0.08em] border-b-2 transition-colors ${
                tab === id
                  ? 'text-emerald-100 border-emerald-300'
                  : 'text-zinc-500 border-transparent hover:text-zinc-300'
              }`}
            >
              {label}
              {id === 'saved' && savedDiagrams.length > 0 && (
                <span className="ml-1 text-[11px] tabular-nums text-zinc-500">
                  {savedDiagrams.length}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-4 pt-3.5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {/* DRILLS */}
          {tab === 'drills' && (
            <div className="space-y-5">
              <Segmented
                testIdPrefix="drill-level"
                value={diffFilter}
                onChange={setDiffFilter}
                options={[
                  { id: 'all', label: 'All levels' },
                  { id: 'beginner', label: 'Beginner' },
                  { id: 'intermediate', label: 'Intermed.' },
                  { id: 'advanced', label: 'Advanced' },
                ]}
              />

              {drillGroups.length === 0 && (
                <p className="py-8 text-center text-sm text-zinc-500">No drills at that level.</p>
              )}

              {drillGroups.map(({ category, drills }) => (
                <section
                  key={category}
                  data-testid={`drill-cat-${category.toLowerCase().replace(/\s+/g, '-')}`}
                  className="space-y-2.5"
                >
                  <SectionLabel aside={`${drills.length}`}>{category}</SectionLabel>
                  <div className="grid grid-cols-2 gap-2.5">
                    {drills.map((drill) => {
                      const active = activeDrillId === drill.id;
                      const prog = drillProgress[drill.id];
                      const total = prog ? prog.made + prog.missed : 0;
                      const pct = total > 0 ? Math.round((prog.made / total) * 100) : 0;
                      return (
                        <button
                          key={drill.id}
                          type="button"
                          data-testid={`drill-card-${drill.id}`}
                          onClick={() => {
                            onSelectDrill(drill);
                            onClose();
                          }}
                          className={`${CARD} p-1.5 flex flex-col ${
                            active ? 'border-emerald-300' : 'border-zinc-800 hover:border-zinc-600'
                          }`}
                        >
                          <div className="relative">
                            <MiniTablePreview
                              balls={drill.steps[0].balls}
                              clothColorId={clothColorId}
                              ballStyleId={ballStyleId}
                              className="w-full h-auto"
                            />
                            {active && (
                              <span className="absolute left-1 top-1 px-1.5 py-px rounded-[3px] bg-emerald-200 text-zinc-950 uppercase text-[10px] tracking-wider">
                                On table
                              </span>
                            )}
                          </div>
                          <div className="px-1 pt-2 pb-1 flex-1 w-full flex flex-col">
                            <div className="font-display text-[17px] leading-[1.1] font-semibold text-zinc-50">
                              {drill.name}
                            </div>
                            <p className="text-[11.5px] leading-snug text-zinc-400 mt-1 line-clamp-2">
                              {drill.summary}
                            </p>
                            <div className="mt-auto pt-2 flex items-center gap-2 text-[11px] text-zinc-500">
                              <LevelPips level={drill.difficulty} />
                              <span>
                                {drill.steps.length} {drill.steps.length === 1 ? 'shot' : 'shots'}
                              </span>
                              {total > 0 && (
                                <span className="ml-auto tabular-nums text-zinc-300">
                                  {prog.made}/{total}
                                </span>
                              )}
                            </div>
                            {total > 0 && (
                              <div className="mt-1.5 h-[3px] rounded-full bg-zinc-800 overflow-hidden">
                                <div className="h-full bg-felt-400" style={{ width: `${pct}%` }} />
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {/* RACKS */}
          {tab === 'racks' && (
            <div className="space-y-5">
              <section className="space-y-2.5">
                <SectionLabel>Rack them up</SectionLabel>
                <div className="grid grid-cols-2 gap-2.5">
                  {racks.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      onClick={() => {
                        onApplyRack(RACK_TITLES[preset.name], preset.balls, preset.forceSize);
                        onClose();
                      }}
                      className={`${CARD} p-1.5 border-zinc-800 hover:border-zinc-600`}
                    >
                      <MiniTablePreview
                        balls={preset.balls}
                        clothColorId={clothColorId}
                        ballStyleId={ballStyleId}
                        className="w-full h-auto"
                      />
                      <div className="px-1 pt-2 pb-1">
                        <div className="font-display text-[17px] leading-[1.1] font-semibold text-zinc-50">
                          {preset.name}
                        </div>
                        <p className="text-[11.5px] leading-snug text-zinc-400 mt-1">{preset.desc}</p>
                      </div>
                    </button>
                  ))}
                </div>
              </section>

              <section className="space-y-2.5">
                <SectionLabel>Or start loose</SectionLabel>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      onRandomLayout();
                      onClose();
                    }}
                    className={`${OUTLINE_BUTTON} h-11`}
                  >
                    <Shuffle className="w-4 h-4" />
                    Scatter the balls
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClearAll();
                      onClose();
                    }}
                    className="h-11 flex items-center justify-center gap-2 rounded-lg border border-zinc-700 text-zinc-300 text-[13px] font-semibold hover:border-rose-500 hover:text-rose-300"
                  >
                    <Trash2 className="w-4 h-4" />
                    Clear the table
                  </button>
                </div>
              </section>
            </div>
          )}

          {/* SAVED */}
          {tab === 'saved' && (
            <div className="space-y-5">
              <section className="space-y-2.5">
                <SectionLabel aside={tableSummary}>This table</SectionLabel>
                <form onSubmit={handleSave} className="flex gap-3">
                  <MiniTablePreview
                    balls={previewBalls}
                    clothColorId={clothColorId}
                    ballStyleId={ballStyleId}
                    className="w-[108px] h-[60px] flex-shrink-0"
                  />
                  <div className="min-w-0 flex-1 flex flex-col gap-2">
                    <input
                      id="tangent-save-name"
                      type="text"
                      aria-label="Name for this layout"
                      value={saveName}
                      onChange={(e) => setSaveName(e.target.value)}
                      placeholder={fallbackSaveTitle}
                      className="w-full h-9 px-2.5 rounded-lg bg-zinc-900 border border-zinc-700 focus:border-emerald-300 focus:outline-none text-sm text-white placeholder:text-zinc-500"
                    />
                    <button
                      type="submit"
                      data-testid="library-save-button"
                      disabled={!hasUnsavedWork && !saveName.trim()}
                      className="h-9 rounded-lg bg-emerald-300 hover:bg-emerald-200 disabled:opacity-40 text-zinc-950 text-[13px] font-semibold flex items-center justify-center gap-1.5"
                    >
                      <Save className="w-4 h-4" />
                      {hasUnsavedWork ? 'Save layout' : 'Nothing to save yet'}
                    </button>
                  </div>
                </form>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      onExportPng();
                      onClose();
                    }}
                    className={`${OUTLINE_BUTTON} h-10`}
                  >
                    <Download className="w-4 h-4" />
                    Export image
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCopyShareLink();
                      onClose();
                    }}
                    className={`${OUTLINE_BUTTON} h-10`}
                  >
                    <Link2 className="w-4 h-4" />
                    Copy share link
                  </button>
                </div>
              </section>

              <section className="space-y-2.5">
                <SectionLabel aside={savedDiagrams.length ? `${savedDiagrams.length}` : undefined}>
                  Saved layouts
                </SectionLabel>
                {savedDiagrams.length === 0 ? (
                  <p className="py-6 text-center text-[13px] leading-relaxed text-zinc-500">
                    Nothing saved yet. Set up a shot and save it here to come back to it.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    {savedDiagrams.map((item) => (
                      <div key={item.id} className={`${CARD} relative p-1.5 border-zinc-800`}>
                        <button
                          type="button"
                          onClick={() => {
                            onLoadDiagram(item);
                            onClose();
                          }}
                          className="block w-full text-left"
                        >
                          <MiniTablePreview
                            balls={item.frames[0]?.balls ?? []}
                            clothColorId={item.clothColorId}
                            ballStyleId={item.ballStyleId}
                            className="w-full h-auto"
                          />
                          <div className="px-1 pt-2 pb-1 pr-8">
                            <div className="font-display text-[17px] leading-[1.1] font-semibold text-zinc-50 truncate">
                              {item.name}
                            </div>
                            <div className="text-[11.5px] text-zinc-400 mt-1">
                              {item.frames[0]?.balls.length ?? 0} balls · {item.frames.length}{' '}
                              {item.frames.length === 1 ? 'shot' : 'shots'}
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteDiagram(item.id)}
                          aria-label={`Delete ${item.name}`}
                          className="absolute right-1 bottom-1 w-8 h-8 rounded-lg text-zinc-500 hover:text-rose-300 hover:bg-zinc-800 flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TABLE */}
          {tab === 'table' && (
            <div className="space-y-5">
              <section className="space-y-2.5">
                <SectionLabel>Size</SectionLabel>
                <Segmented
                  testIdPrefix="drawer-table-size"
                  value={tableSizeId}
                  onChange={onChangeTableSize}
                  options={(['7ft', '8ft', '9ft', '12ft-snooker'] as TableSizeId[]).map((id) => ({
                    id,
                    label: TABLE_SIZES[id].shortLabel,
                    sub: TABLE_SIZES[id].subLabel,
                  }))}
                />
                <p className="text-[12px] leading-snug text-zinc-500">
                  {TABLE_SIZES[tableSizeId].description}
                </p>
              </section>

              <section className="space-y-2.5">
                <SectionLabel>Cloth speed</SectionLabel>
                <Segmented
                  testIdPrefix="drawer-cloth-speed"
                  value={clothSpeedId}
                  onChange={onChangeClothSpeed}
                  options={Object.values(CLOTH_SPEEDS).map((preset) => ({
                    id: preset.id,
                    label: preset.shortLabel,
                  }))}
                />
                <p className="text-[12px] leading-snug text-zinc-500">
                  {CLOTH_SPEEDS[clothSpeedId].tagline}
                </p>
              </section>

              <section className="space-y-2.5">
                <SectionLabel aside={CLOTH_COLORS[clothColorId].label}>Cloth colour</SectionLabel>
                <div className="flex flex-wrap gap-2.5">
                  {Object.values(CLOTH_COLORS).map((c) => {
                    const active = clothColorId === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        aria-label={c.label}
                        aria-pressed={active}
                        title={c.label}
                        onClick={() => onChangeClothColor(c.id)}
                        className={`w-11 h-11 rounded-lg border-2 flex items-center justify-center transition-transform active:scale-95 ${
                          active ? 'border-emerald-200' : 'border-zinc-800'
                        }`}
                        style={{ backgroundColor: c.swatch }}
                      >
                        {active && <Check className="w-4 h-4 text-white drop-shadow" />}
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-2.5">
                <SectionLabel>Rails and pockets</SectionLabel>
                <div className="rounded-lg border border-zinc-700 overflow-hidden divide-y divide-zinc-800">
                  {Object.values(TABLE_BRANDS).map((brand) => {
                    const active = tableBrandId === brand.id;
                    return (
                      <button
                        key={brand.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onChangeTableBrand(brand.id)}
                        className={`w-full px-3 py-2.5 flex items-center gap-3 text-left ${
                          active ? 'bg-zinc-800' : 'bg-zinc-900 hover:bg-zinc-800/70'
                        }`}
                      >
                        <span
                          className="w-5 h-5 rounded-[4px] border border-black/40 flex-shrink-0"
                          style={{ backgroundColor: brand.swatch }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] font-semibold text-zinc-100">
                            {brand.label}
                          </span>
                          <span className="block text-[11.5px] text-zinc-500 truncate">
                            {brand.tagline}
                          </span>
                        </span>
                        <span
                          className={`w-4 h-4 rounded-full border-2 flex-shrink-0 ${
                            active ? 'border-emerald-200 bg-emerald-300' : 'border-zinc-600'
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-2.5">
                <SectionLabel>Ball set</SectionLabel>
                <Segmented
                  testIdPrefix="drawer-ball-style"
                  value={ballStyleId}
                  onChange={onChangeBallStyle}
                  options={Object.values(BALL_STYLES).map((st) => ({ id: st.id, label: st.label }))}
                />
                <p className="text-[12px] leading-snug text-zinc-500">
                  {BALL_STYLES[ballStyleId].description}
                </p>
              </section>

              <section className="space-y-2.5">
                <SectionLabel>Guides</SectionLabel>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showDiamondGrid}
                  onClick={onToggleDiamondGrid}
                  className="w-full flex items-center justify-between gap-3 py-1 text-left"
                >
                  <span>
                    <span className="block text-[13px] font-semibold text-zinc-100">Diamond grid</span>
                    <span className="block text-[11.5px] text-zinc-500">
                      Lines from sight to sight, for lining up kicks and banks
                    </span>
                  </span>
                  <span
                    className={`relative w-11 h-6 rounded-full flex-shrink-0 transition-colors ${
                      showDiamondGrid ? 'bg-emerald-300' : 'bg-zinc-700'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 w-5 h-5 rounded-full bg-zinc-950 transition-all ${
                        showDiamondGrid ? 'left-[22px]' : 'left-0.5'
                      }`}
                    />
                  </span>
                </button>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
