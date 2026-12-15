import type {
  BallStyleId,
  BallType,
  ClothColorId,
  ClothSpeedId,
  FeltPoint,
  TableBrandId,
  TablePoint,
  TableSizeId,
} from '@/types/tangent';

export interface TableSizeSpec {
  id: TableSizeId;
  label: string;
  shortLabel: string;
  subLabel: string;
  /** Physical playing surface length & width in meters (cushion nose to cushion nose) */
  bedWidthM: number;
  bedHeightM: number;
  /** Physical ball diameter in meters (2.25 in = 0.05715 m for pool; 52.5mm for snooker) */
  ballDiameterM: number;
  /** Base pocket capture radius in meters */
  cornerPocketM: number;
  sidePocketM: number;
  isSnooker: boolean;
  description: string;
}

export const TABLE_SIZES: Record<TableSizeId, TableSizeSpec> = {
  '7ft': {
    id: '7ft',
    label: '7ft Bar Box',
    shortLabel: '7 ft',
    subLabel: 'Bar Box',
    bedWidthM: 1.9812,
    bedHeightM: 0.9906,
    ballDiameterM: 0.05715,
    // Bar boxes play a touch more generous than an 8ft or 9ft: about a 5 in corner mouth
    cornerPocketM: 0.064,
    sidePocketM: 0.070,
    isSnooker: false,
    description: 'League bar table (78" × 39") — larger ball-to-table ratio',
  },
  '8ft': {
    id: '8ft',
    label: '8ft Home / League',
    shortLabel: '8 ft',
    subLabel: 'League',
    bedWidthM: 2.2352,
    bedHeightM: 1.1176,
    ballDiameterM: 0.05715,
    cornerPocketM: 0.060,
    sidePocketM: 0.066,
    isSnooker: false,
    description: 'Standard home & APA 8-foot table (88" × 44")',
  },
  '9ft': {
    id: '9ft',
    label: '9ft Tournament',
    shortLabel: '9 ft',
    subLabel: 'Pro Pool',
    bedWidthM: 2.54,
    bedHeightM: 1.27,
    ballDiameterM: 0.05715,
    cornerPocketM: 0.057,
    sidePocketM: 0.063,
    isSnooker: false,
    description: 'Pro regulation tournament table (100" × 50")',
  },
  '12ft-snooker': {
    id: '12ft-snooker',
    label: '12ft Snooker',
    shortLabel: '12 ft',
    subLabel: 'Snooker',
    bedWidthM: 3.569,
    bedHeightM: 1.778,
    ballDiameterM: 0.0525,
    cornerPocketM: 0.044,
    sidePocketM: 0.048,
    isSnooker: true,
    description: 'Full championship snooker table (12ft) with Baulk D & tighter pockets',
  },
};

export interface TableBrandPreset {
  id: TableBrandId;
  label: string;
  tagline: string;
  /** CSS filter applied strictly to the wood/metal rail frame layer */
  railCssFilter: string;
  /** Physics pocket-tightness multiplier (Diamond Pro-Am plays tighter!) */
  pocketScale: number;
  /** Cushion restitution (bounce lively factor) */
  cushionRestitution: number;
  swatch: string;
}

export const TABLE_BRANDS: Record<TableBrandId, TableBrandPreset> = {
  brunswick: {
    id: 'brunswick',
    label: 'Brunswick Gold Crown',
    tagline: 'Mahogany rails · brushed nickel · classic league pockets',
    railCssFilter: 'none',
    pocketScale: 1.0,
    cushionRestitution: 0.84,
    swatch: '#7c240a',
  },
  diamond: {
    id: 'diamond',
    label: 'Diamond Pro-Am',
    tagline: 'Dark charcoal-walnut · tight pro-cut pockets · lively rails',
    railCssFilter: 'saturate(0.32) brightness(0.64) contrast(1.18)',
    pocketScale: 0.88,
    cushionRestitution: 0.87,
    swatch: '#2a2422',
  },
  olhausen: {
    id: 'olhausen',
    label: 'Olhausen Classic',
    tagline: 'Warm honey oak · generous home pockets · Accu-Fast cushions',
    railCssFilter: 'hue-rotate(15deg) saturate(1.06) brightness(1.2)',
    pocketScale: 1.06,
    cushionRestitution: 0.85,
    swatch: '#a6571f',
  },
};

export interface ClothColorPreset {
  id: ClothColorId;
  label: string;
  swatch: string;
  cssFilter: string;
  previewFelt: string;
}

export const CLOTH_COLORS: Record<ClothColorId, ClothColorPreset> = {
  'classic-green': {
    id: 'classic-green',
    label: 'Classic Green',
    swatch: '#0d5e2f',
    cssFilter: 'none',
    previewFelt: '#0d5e2f',
  },
  'tournament-blue': {
    id: 'tournament-blue',
    label: 'Tournament Blue',
    swatch: '#1a4f8a',
    cssFilter: 'hue-rotate(82deg) saturate(1.05) brightness(1.18)',
    previewFelt: '#1a4f8a',
  },
  'electric-blue': {
    id: 'electric-blue',
    label: 'Electric Blue',
    swatch: '#1d5eb5',
    cssFilter: 'hue-rotate(86deg) saturate(1.25) brightness(1.38)',
    previewFelt: '#1d5eb5',
  },
  burgundy: {
    id: 'burgundy',
    label: 'Burgundy',
    swatch: '#6b2234',
    cssFilter: 'hue-rotate(208deg) saturate(0.95) brightness(0.98)',
    previewFelt: '#6b2234',
  },
  'shark-grey': {
    id: 'shark-grey',
    label: 'Shark Grey',
    swatch: '#4d5259',
    cssFilter: 'saturate(0.02) brightness(1.52) contrast(0.96)',
    previewFelt: '#4d5259',
  },
  camel: {
    id: 'camel',
    label: 'Camel Tan',
    swatch: '#8a6646',
    cssFilter: 'hue-rotate(-108deg) saturate(0.52) brightness(1.72) contrast(0.92)',
    previewFelt: '#8a6646',
  },
};

export interface ClothSpeedPreset {
  id: ClothSpeedId;
  label: string;
  shortLabel: string;
  tagline: string;
  /** Cloth sliding kinetic friction (controls stun/draw bite & swerve curve rate) */
  muSlide: number;
  /** Cloth rolling resistance (controls lag distance & coasting speed) */
  muRoll: number;
  /** Vertical-axis sidespin decay coefficient */
  muSpinZ: number;
  /** Cushion tangential rubber+cloth grip */
  muCushion: number;
  /** Multiplier applied to table brand cushionRestitution */
  railSpeedScale: number;
  /** Vertical slate-cloth bounce restitution for 3D jump shots */
  slateJumpCOR: number;
  /** Max simulation horizon (s) so long fast-cloth rolls always reach true rest */
  maxSimSeconds: number;
}

export const CLOTH_SPEEDS: Record<ClothSpeedId, ClothSpeedPreset> = {
  fast: {
    id: 'fast',
    label: 'Fast · Tournament Worsted',
    shortLabel: 'Fast',
    tagline: 'Simonis 860HR speed · long glide, crisp stun & lively rails',
    muSlide: 0.16,
    muRoll: 0.0095,
    muSpinZ: 0.022,
    muCushion: 0.20,
    railSpeedScale: 1.03,
    slateJumpCOR: 0.58,
    maxSimSeconds: 16,
  },
  medium: {
    id: 'medium',
    label: 'Medium · Club Worsted',
    shortLabel: 'Medium',
    tagline: 'Broken-in pool hall cloth · balanced roll & predictable draw',
    muSlide: 0.20,
    muRoll: 0.014,
    muSpinZ: 0.030,
    muCushion: 0.22,
    railSpeedScale: 1.0,
    slateJumpCOR: 0.54,
    maxSimSeconds: 13,
  },
  slow: {
    id: 'slow',
    label: 'Slow · Bar Woolen',
    shortLabel: 'Slow',
    tagline: 'Heavy napped bar-box felt · early spin grab & shorter roll-out',
    muSlide: 0.25,
    muRoll: 0.022,
    muSpinZ: 0.042,
    muCushion: 0.25,
    railSpeedScale: 0.91,
    slateJumpCOR: 0.48,
    maxSimSeconds: 10,
  },
};

export interface BallStylePreset {
  id: BallStyleId;
  label: string;
  description: string;
}

export const BALL_STYLES: Record<BallStyleId, BallStylePreset> = {
  classic: {
    id: 'classic',
    label: 'Classic Aramith',
    description: 'Traditional tournament solid & stripe colors',
  },
  'tv-pro': {
    id: 'tv-pro',
    label: 'Pro-Cup TV',
    description: 'Pink 4/12, light tan 7/15 & 6-dot measles cue ball',
  },
  minimal: {
    id: 'minimal',
    label: 'Diagram Flat',
    description: 'Ultra-crisp high-contrast flat balls for printed/shared shots',
  },
};

export interface PocketSpec {
  id:
    | 'top-left'
    | 'top-middle'
    | 'top-right'
    | 'bottom-left'
    | 'bottom-middle'
    | 'bottom-right';
  label: string;
  type: 'corner' | 'side';
  x: number;
  y: number;
  aimFelt: FeltPoint;
  radius: number;
}

export const TABLE_ARTWORK = {
  width: 1683,
  height: 935,
  aspectRatio: 1683 / 935,
  felt: {
    left: 117,
    right: 1567,
    top: 118,
    bottom: 808,
    width: 1450,
    height: 690,
  },
  longRailDiamondX: [280, 481, 676, 842, 1008, 1203, 1398] as const,
  shortRailDiamondY: [280, 463, 647] as const,
  pockets: [
    {
      id: 'top-left',
      label: 'Top-Left Corner',
      type: 'corner',
      x: 99,
      y: 103,
      aimFelt: { u: -0.004, v: -0.008 },
      radius: 42,
    },
    {
      id: 'top-middle',
      label: 'Top Side',
      type: 'side',
      x: 842,
      y: 85,
      aimFelt: { u: 0.5, v: -0.022 },
      radius: 40,
    },
    {
      id: 'top-right',
      label: 'Top-Right Corner',
      type: 'corner',
      x: 1584,
      y: 104,
      aimFelt: { u: 1.004, v: -0.008 },
      radius: 42,
    },
    {
      id: 'bottom-left',
      label: 'Bottom-Left Corner',
      type: 'corner',
      x: 100,
      y: 822,
      aimFelt: { u: -0.004, v: 1.008 },
      radius: 42,
    },
    {
      id: 'bottom-middle',
      label: 'Bottom Side',
      type: 'side',
      x: 843,
      y: 841,
      aimFelt: { u: 0.5, v: 1.022 },
      radius: 40,
    },
    {
      id: 'bottom-right',
      label: 'Bottom-Right Corner',
      type: 'corner',
      x: 1585,
      y: 821,
      aimFelt: { u: 1.004, v: 1.008 },
      radius: 42,
    },
  ] as readonly PocketSpec[],
} as const;

/**
 * Diamond coordinates of a felt point, measured against the diamond inlays that are
 * actually painted on the rail artwork (they are not perfectly evenly spaced), so the
 * on-screen grid, the rail diamonds and the "D 2.0 x 1.0" readout always agree.
 * Long rail runs 0..8, short rail 0..4.
 */
export function feltToDiamondCoords(felt: FeltPoint): { dx: number; dy: number } {
  const { felt: f, longRailDiamondX, shortRailDiamondY } = TABLE_ARTWORK;
  const along = (px: number, knots: readonly number[]): number => {
    for (let i = 1; i < knots.length; i++) {
      if (px <= knots[i] || i === knots.length - 1) {
        const span = knots[i] - knots[i - 1] || 1;
        return i - 1 + (px - knots[i - 1]) / span;
      }
    }
    return 0;
  };
  return {
    dx: along(f.left + felt.u * f.width, [f.left, ...longRailDiamondX, f.right]),
    dy: along(f.top + felt.v * f.height, [f.top, ...shortRailDiamondY, f.bottom]),
  };
}

/**
 * Ball radius in artwork pixels for the selected physical table size.
 * Pool balls are drawn at true scale against the long axis (8 diamonds = bedWidthM), so a ball
 * drawn touching another ball or a cushion is touching it in the physics too. Snooker keeps a
 * gentle readability boost (12ft physical is ~10.6px) so the balls stay tappable on phones.
 */
export function getBallRadiusPx(tableSizeId: TableSizeId): number {
  const spec = TABLE_SIZES[tableSizeId];
  const physicalRadiusPx = (spec.ballDiameterM / 2 / spec.bedWidthM) * TABLE_ARTWORK.felt.width;
  const boost = spec.isSnooker ? 1.22 : 1.0;
  return Number((physicalRadiusPx * boost).toFixed(2));
}

/**
 * Artwork pixels per physical meter along each axis. The felt artwork (1450 x 690 px) is not
 * exactly 2:1 like the real bed, so the two axes scale slightly differently.
 */
export function getFeltPxPerMeter(tableSizeId: TableSizeId): { sx: number; sy: number } {
  const spec = TABLE_SIZES[tableSizeId];
  return {
    sx: TABLE_ARTWORK.felt.width / spec.bedWidthM,
    sy: TABLE_ARTWORK.felt.height / spec.bedHeightM,
  };
}

/**
 * Pixel rectangle a ball centre may occupy: exactly one (placement) ball radius inside each
 * cushion nose, measured in true meters per axis so it matches the physics bed exactly.
 */
export function getPlayableBoundsPx(tableSizeId: TableSizeId) {
  const r = getBallRadiusPx(tableSizeId);
  const { sx, sy } = getFeltPxPerMeter(tableSizeId);
  const rM = r / sx;
  return {
    left: TABLE_ARTWORK.felt.left + rM * sx,
    right: TABLE_ARTWORK.felt.right - rM * sx,
    top: TABLE_ARTWORK.felt.top + rM * sy,
    bottom: TABLE_ARTWORK.felt.bottom - rM * sy,
    ballRadius: r,
    ballDiameter: r * 2,
  };
}

export function feltToTablePx(pt: FeltPoint): TablePoint {
  return {
    x: TABLE_ARTWORK.felt.left + pt.u * TABLE_ARTWORK.felt.width,
    y: TABLE_ARTWORK.felt.top + pt.v * TABLE_ARTWORK.felt.height,
  };
}

export function tablePxToFelt(pt: TablePoint): FeltPoint {
  return {
    u: Number(((pt.x - TABLE_ARTWORK.felt.left) / TABLE_ARTWORK.felt.width).toFixed(5)),
    v: Number(((pt.y - TABLE_ARTWORK.felt.top) / TABLE_ARTWORK.felt.height).toFixed(5)),
  };
}

export function diamond(dX: number, dY: number): FeltPoint {
  return {
    u: Number((dX / 8).toFixed(5)),
    v: Number((dY / 4).toFixed(5)),
  };
}

export const SPOTS = {
  headSpot: diamond(2, 2),
  centerSpot: diamond(4, 2),
  footSpot: diamond(6, 2),
} as const;

/** Regulation Snooker table landmarks in normalized felt coordinates */
export const SNOOKER_SPOTS = {
  baulkU: 0.206, // 29 in / 140.5 in
  dRadiusV: 0.164, // 11.5 in / 70 in
  yellow: { u: 0.206, v: 0.5 + 0.164 }, // bottom corner of D (right side from baulk looking up)
  brown: { u: 0.206, v: 0.5 },
  green: { u: 0.206, v: 0.5 - 0.164 },
  blue: { u: 0.5, v: 0.5 },
  pink: { u: 0.75, v: 0.5 },
  black: { u: 0.909, v: 0.5 }, // 12.75 in from top cushion
} as const;

export interface BallMetaInfo {
  color: string;
  isCue: boolean;
  isStripe: boolean;
  label: string;
}

export const BALL_META: Record<BallType, BallMetaInfo> = {
  cue: { color: '#FAF7EF', isCue: true, isStripe: false, label: 'Cue' },
  '1': { color: '#F5C400', isCue: false, isStripe: false, label: '1' },
  '2': { color: '#0B4FA8', isCue: false, isStripe: false, label: '2' },
  '3': { color: '#D61F1F', isCue: false, isStripe: false, label: '3' },
  '4': { color: '#4B1E78', isCue: false, isStripe: false, label: '4' },
  '5': { color: '#F25C19', isCue: false, isStripe: false, label: '5' },
  '6': { color: '#0D6E38', isCue: false, isStripe: false, label: '6' },
  '7': { color: '#7A141E', isCue: false, isStripe: false, label: '7' },
  '8': { color: '#141416', isCue: false, isStripe: false, label: '8' },
  '9': { color: '#F5C400', isCue: false, isStripe: true, label: '9' },
  '10': { color: '#0B4FA8', isCue: false, isStripe: true, label: '10' },
  '11': { color: '#D61F1F', isCue: false, isStripe: true, label: '11' },
  '12': { color: '#4B1E78', isCue: false, isStripe: true, label: '12' },
  '13': { color: '#F25C19', isCue: false, isStripe: true, label: '13' },
  '14': { color: '#0D6E38', isCue: false, isStripe: true, label: '14' },
  '15': { color: '#7A141E', isCue: false, isStripe: true, label: '15' },
  red: { color: '#C81919', isCue: false, isStripe: false, label: 'R' },
  yellow: { color: '#F5C400', isCue: false, isStripe: false, label: 'Y' },
  green: { color: '#0B6E38', isCue: false, isStripe: false, label: 'G' },
  brown: { color: '#7C421C', isCue: false, isStripe: false, label: 'Br' },
  blue: { color: '#0D52B3', isCue: false, isStripe: false, label: 'Bl' },
  pink: { color: '#EB6FA4', isCue: false, isStripe: false, label: 'P' },
  black: { color: '#141416', isCue: false, isStripe: false, label: 'Bk' },
};

export function getBallLabel(ballType: BallType): string {
  return BALL_META[ballType]?.label ?? String(ballType);
}

/** The rack and the AR targets use the same set colours. */
export function getBallColor(type: BallType, style: BallStyleId = 'classic'): string {
  if (style === 'tv-pro') {
    if (type === '4' || type === '12') return '#E566A6';
    if (type === '7' || type === '15') return '#9E6234';
  }
  return BALL_META[type]?.color ?? '#141416';
}
