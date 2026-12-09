import type {
  BallStyleId,
  ClothColorId,
  FeltPoint,
  TablePoint,
  TableSizeId,
} from '@/types/tangent';

export interface TableSizeSpec {
  id: TableSizeId;
  label: string;
  shortLabel: string;
  /** Physical playing surface length & width in meters (cushion nose to cushion nose) */
  bedWidthM: number;
  bedHeightM: number;
  /** Standard pool ball diameter in meters (2.25 in = 0.05715 m) */
  ballDiameterM: number;
  description: string;
}

export const TABLE_SIZES: Record<TableSizeId, TableSizeSpec> = {
  '7ft': {
    id: '7ft',
    label: '7ft Bar Box',
    shortLabel: '7 ft',
    bedWidthM: 1.9812, // 78 in
    bedHeightM: 0.9906, // 39 in
    ballDiameterM: 0.05715,
    description: 'League bar table (78" × 39") — larger ball-to-table ratio',
  },
  '8ft': {
    id: '8ft',
    label: '8ft Home / League',
    shortLabel: '8 ft',
    bedWidthM: 2.2352, // 88 in
    bedHeightM: 1.1176, // 44 in
    ballDiameterM: 0.05715,
    description: 'Standard home & APA 8-foot table (88" × 44")',
  },
  '9ft': {
    id: '9ft',
    label: '9ft Tournament',
    shortLabel: '9 ft',
    bedWidthM: 2.54, // 100 in
    bedHeightM: 1.27, // 50 in
    ballDiameterM: 0.05715,
    description: 'Pro regulation tournament table (100" × 50")',
  },
};

export interface ClothColorPreset {
  id: ClothColorId;
  label: string;
  swatch: string;
  /** CSS filter applied strictly to the masked cloth layer (rails stay untouched) */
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
  /** Pocket center in artwork pixels (1683 x 935) */
  x: number;
  y: number;
  /** Snap/aim target point right inside the pocket mouth in normalized felt coords */
  aimFelt: FeltPoint;
  radius: number;
}

/**
 * Exact calibrated measurements for the Brunswick mahogany PNG (1683 x 935).
 * Inner cushion noses measured pixel-by-pixel from the source artwork.
 */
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
  /** Exact measured diamond sight X coordinates along top/bottom rails (for subtle overlay alignment) */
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
 * Ball radius in artwork pixels for the selected physical table size.
 * Uses true physical ball-diameter / bed-width ratio with a tiny readability floor on 9ft
 * so ball numerals remain crisp on phone screens while visually differentiating 7ft / 8ft / 9ft.
 */
export function getBallRadiusPx(tableSizeId: TableSizeId): number {
  const spec = TABLE_SIZES[tableSizeId];
  const physicalRadiusPx = (spec.ballDiameterM / 2 / spec.bedWidthM) * TABLE_ARTWORK.felt.width;
  // Physical radii on 1450px bed: 7ft = 20.9px, 8ft = 18.5px, 9ft = 16.3px.
  // Applying a gentle 1.08x optical boost makes numbers crisp on mobile while keeping size differences unmistakable.
  return Number((physicalRadiusPx * 1.08).toFixed(2));
}

export function getPlayableBoundsPx(tableSizeId: TableSizeId) {
  const r = getBallRadiusPx(tableSizeId);
  const margin = 1.5;
  return {
    left: TABLE_ARTWORK.felt.left + r + margin,
    right: TABLE_ARTWORK.felt.right - r - margin,
    top: TABLE_ARTWORK.felt.top + r + margin,
    bottom: TABLE_ARTWORK.felt.bottom - r - margin,
    ballRadius: r,
    ballDiameter: r * 2,
  };
}

/** Convert normalized felt coordinates (u in 0..1, v in 0..1) -> artwork SVG pixels */
export function feltToTablePx(pt: FeltPoint): TablePoint {
  return {
    x: TABLE_ARTWORK.felt.left + pt.u * TABLE_ARTWORK.felt.width,
    y: TABLE_ARTWORK.felt.top + pt.v * TABLE_ARTWORK.felt.height,
  };
}

/** Convert artwork SVG pixels -> normalized felt coordinates (u in 0..1, v in 0..1) */
export function tablePxToFelt(pt: TablePoint): FeltPoint {
  return {
    u: Number(((pt.x - TABLE_ARTWORK.felt.left) / TABLE_ARTWORK.felt.width).toFixed(5)),
    v: Number(((pt.y - TABLE_ARTWORK.felt.top) / TABLE_ARTWORK.felt.height).toFixed(5)),
  };
}

/**
 * Helper to express billiard diamond coordinates cleanly:
 * dX in 0..8 (0 = head rail, 2 = head spot, 4 = center, 6 = foot spot, 8 = foot rail)
 * dY in 0..4 (0 = top rail, 2 = center string, 4 = bottom rail)
 */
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
