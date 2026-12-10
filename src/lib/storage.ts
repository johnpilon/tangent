import type {
  BallStyleId,
  ClothColorId,
  ClothSpeedId,
  DrillProgress,
  SavedDiagram,
  ShotFrame,
  TableBrandId,
  TableSizeId,
} from '@/types/tangent';

const SAVED_KEY = 'tangent:saved-diagrams:v1';
const PROGRESS_KEY = 'tangent:drill-progress:v1';
const PREFS_KEY = 'tangent:prefs:v1';

export interface UserPrefs {
  tableSizeId: TableSizeId;
  tableBrandId: TableBrandId;
  clothColorId: ClothColorId;
  clothSpeedId: ClothSpeedId;
  ballStyleId: BallStyleId;
  showDiamondGrid: boolean;
  snapEnabled: boolean;
}

export const DEFAULT_PREFS: UserPrefs = {
  tableSizeId: '8ft',
  tableBrandId: 'brunswick',
  clothColorId: 'classic-green',
  clothSpeedId: 'medium',
  ballStyleId: 'classic',
  showDiamondGrid: false,
  snapEnabled: true,
};

export function loadPrefs(): UserPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: UserPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota issues
  }
}

export function loadSavedDiagrams(): SavedDiagram[] {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSavedDiagrams(items: SavedDiagram[]): void {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
}

export function loadDrillProgress(): Record<string, DrillProgress> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveDrillProgress(map: Record<string, DrillProgress>): void {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export interface SharePayload {
  title: string;
  frames: ShotFrame[];
  tableSizeId: TableSizeId;
  tableBrandId?: TableBrandId;
  clothColorId: ClothColorId;
  clothSpeedId?: ClothSpeedId;
  ballStyleId: BallStyleId;
}

/** Encode a diagram into a compact URL-safe hash string for instant sharing with friends */
export function encodeShareHash(payload: SharePayload): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `#d=${b64}`;
}

export function decodeShareHash(hash: string): SharePayload | null {
  try {
    if (!hash.startsWith('#d=')) return null;
    let b64 = hash.slice(3).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json) as SharePayload;
    if (!parsed || !Array.isArray(parsed.frames) || parsed.frames.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}
