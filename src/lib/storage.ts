import type {
  Game,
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
  game?: Game;
  tableSizeId: TableSizeId;
  tableBrandId: TableBrandId;
  clothColorId: ClothColorId;
  clothSpeedId: ClothSpeedId;
  ballStyleId: BallStyleId;
  showDiamondGrid: boolean;
  snapEnabled: boolean;
  /** How much of the predicted / replayed ball paths is drawn on the cloth */
  pathMode: PathMode;
}

/**
 * full: predicted paths while aiming and trails during the replay
 * aim:  only the aim line and the ghost ball; the shot itself plays with no lines
 * off:  nothing but the cue: call the shot yourself
 */
export type PathMode = 'full' | 'aim' | 'off';
export const PATH_MODE_ORDER: readonly PathMode[] = ['full', 'aim', 'off'];
export const PATH_MODE_LABELS: Record<PathMode, string> = {
  full: 'All paths',
  aim: 'Aim line only',
  off: 'No guides',
};

export const DEFAULT_PREFS: UserPrefs = {
  tableSizeId: '8ft',
  tableBrandId: 'brunswick',
  clothColorId: 'classic-green',
  clothSpeedId: 'medium',
  ballStyleId: 'classic',
  showDiamondGrid: false,
  snapEnabled: true,
  pathMode: 'full',
};

/**
 * Bumped when a saved preference needs a one-time reset.
 * 2: the diamond grid starts hidden for everyone (it was redrawn to sit on the rail diamonds).
 */
const PREFS_REVISION = 2;

export function loadPrefs(): UserPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const { rev, ...stored } = JSON.parse(raw) as Partial<UserPrefs> & { rev?: number };
    const prefs: UserPrefs = { ...DEFAULT_PREFS, ...stored };
    if ((rev ?? 1) < 2) prefs.showDiamondGrid = false;
    return prefs;
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: UserPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, rev: PREFS_REVISION }));
  } catch {
    // ignore storage quota issues
  }
}

const ORB_HINTS_KEY = 'tangent:orb-hints:v1';
const ORB_HINT_MAX_LAUNCHES = 3;

export type OrbHintId = 'tools' | 'nav';

interface OrbHintRecord {
  /** Launches on which the hint has been shown */
  shown: number;
  /** The person has opened this menu at least once */
  opened: boolean;
}

type OrbHintStore = Record<OrbHintId, OrbHintRecord>;

function readOrbHints(): OrbHintStore {
  const blank: OrbHintStore = {
    tools: { shown: 0, opened: false },
    nav: { shown: 0, opened: false },
  };
  const raw = localStorage.getItem(ORB_HINTS_KEY);
  if (!raw) return blank;
  const parsed = JSON.parse(raw) as Partial<OrbHintStore> | null;
  return {
    tools: { ...blank.tools, ...parsed?.tools },
    nav: { ...blank.nav, ...parsed?.nav },
  };
}

/**
 * Which corner menus still deserve a first-use hint on this launch. Each menu is hinted
 * until it has been opened once, and on at most three launches. Counts this launch as shown.
 * Returns nothing when storage is unavailable, so the hint can never nag on every launch.
 */
export function claimOrbHints(): OrbHintId[] {
  try {
    const store = readOrbHints();
    const due = (['tools', 'nav'] as const).filter(
      (id) => !store[id].opened && store[id].shown < ORB_HINT_MAX_LAUNCHES
    );
    if (due.length === 0) return [];
    for (const id of due) store[id].shown += 1;
    localStorage.setItem(ORB_HINTS_KEY, JSON.stringify(store));
    return due;
  } catch {
    return [];
  }
}

/** The person opened a corner menu: never hint at it again. */
export function markOrbOpened(id: OrbHintId): void {
  try {
    const store = readOrbHints();
    if (store[id].opened) return;
    store[id].opened = true;
    localStorage.setItem(ORB_HINTS_KEY, JSON.stringify(store));
  } catch {
    // ignore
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
  game?: Game;
  title: string;
  frames: ShotFrame[];
  tableSizeId: TableSizeId;
  tableBrandId?: TableBrandId;
  clothColorId: ClothColorId;
  clothSpeedId?: ClothSpeedId;
  ballStyleId: BallStyleId;
}

const DRAFT = 'tangent:draft:v1';
type Draft = SharePayload & { index: number };

export function loadDraft(): Draft | null {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT) || 'null') as Draft | null;
    return draft && Array.isArray(draft.frames) && draft.frames[draft.index] ? draft : null;
  } catch {
    return null;
  }
}

export function saveDraft(draft: Draft) {
  try {
    localStorage.setItem(DRAFT, JSON.stringify(draft));
  } catch {
    // Storage may be unavailable in private browsing.
  }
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
