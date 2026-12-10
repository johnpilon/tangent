import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react';

/** Short, wide viewport: a phone held sideways. The table needs every pixel of height. */
export const SHORT_LANDSCAPE_QUERY = '(orientation: landscape) and (max-height: 520px)';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** True when launched from the home screen (already has no browser bars). */
export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    (typeof window.matchMedia === 'function' &&
      (window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches))
  );
}

const FULLSCREEN_PREF_KEY = 'tangent.fullscreen';

/** The user pressed "exit full screen" themselves: do not put them back in on the next visit */
function fullscreenOptedOut(): boolean {
  try {
    return window.localStorage.getItem(FULLSCREEN_PREF_KEY) === 'off';
  } catch {
    return false;
  }
}

function rememberFullscreenChoice(wanted: boolean): void {
  try {
    if (wanted) window.localStorage.removeItem(FULLSCREEN_PREF_KEY);
    else window.localStorage.setItem(FULLSCREEN_PREF_KEY, 'off');
  } catch {
    /* private mode: the choice just lasts for this visit */
  }
}

/** A phone or tablet: the finger is the pointer */
function isTouchFirstDevice(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

/**
 * Browser full screen (hides the address bar and system bars on Android).
 * `available` is false where the browser cannot do it (iPhone Safari) or when
 * the app already runs without browser bars from the home screen.
 *
 * On a phone it is the default: browsers only allow full screen in answer to a
 * touch, so the app goes full screen on the first tap. Leaving it with the
 * button is remembered, and the app then stays out until the button is used again.
 */
export function useFullscreen(): {
  available: boolean;
  active: boolean;
  toggle: () => void;
} {
  const [active, setActive] = useState<boolean>(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
  );
  const [available] = useState<boolean>(
    () =>
      typeof document !== 'undefined' &&
      Boolean(document.fullscreenEnabled) &&
      typeof document.documentElement.requestFullscreen === 'function' &&
      !isStandaloneDisplay()
  );

  useEffect(() => {
    const onChange = () => setActive(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // Full screen by default on phones: enter on the first touch of this visit
  useEffect(() => {
    if (!available || !isTouchFirstDevice() || fullscreenOptedOut()) return;
    let triesLeft = 3;
    const stop = () => window.removeEventListener('pointerup', onFirstTouch, true);
    const onFirstTouch = (e: Event) => {
      // A first touch on the full screen button itself is the button's to handle
      const onButton =
        e.target instanceof Element && e.target.closest('[data-testid="fullscreen-button"]');
      if (onButton || document.fullscreenElement || fullscreenOptedOut()) {
        stop();
        return;
      }
      triesLeft -= 1;
      if (triesLeft <= 0) stop();
      void document.documentElement
        .requestFullscreen({ navigationUI: 'hide' })
        .then(stop)
        .catch(() => {});
    };
    window.addEventListener('pointerup', onFirstTouch, true);
    return stop;
  }, [available]);

  const toggle = useCallback(() => {
    if (document.fullscreenElement) {
      rememberFullscreenChoice(false);
      void document.exitFullscreen().catch(() => {});
    } else {
      rememberFullscreenChoice(true);
      void document.documentElement
        .requestFullscreen({ navigationUI: 'hide' })
        .catch(() => {});
    }
  }, []);

  return { available, active, toggle };
}

interface InstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
}

// The browser offers "install" once, early, often before the app has drawn: keep hold of it
let installOffer: InstallPromptEvent | null = null;
const installWatchers = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installOffer = e as InstallPromptEvent;
    installWatchers.forEach((notify) => notify());
  });
  window.addEventListener('appinstalled', () => {
    installOffer = null;
    installWatchers.forEach((notify) => notify());
  });
}

/**
 * Putting the app on the home screen is the only way to have it open full screen
 * before the first touch (a browser tab is not allowed to). `canInstall` is true
 * while the browser is offering that and the app is not installed yet.
 */
export function useInstallPrompt(): { canInstall: boolean; install: () => void } {
  const [canInstall, setCanInstall] = useState<boolean>(() => installOffer !== null);
  useEffect(() => {
    const sync = () => setCanInstall(installOffer !== null);
    installWatchers.add(sync);
    sync();
    return () => {
      installWatchers.delete(sync);
    };
  }, []);
  const install = useCallback(() => {
    const offer = installOffer;
    if (!offer) return;
    // An offer can be used once
    installOffer = null;
    installWatchers.forEach((notify) => notify());
    void offer.prompt().catch(() => {});
  }, []);
  return { canInstall, install };
}

/**
 * How hard a single row of controls has to squeeze to stay on the screen.
 * 0 = everything shown. While the last control pokes out past the row's right edge the level
 * goes up one step (the caller drops a label per step), up to `maxLevel`. It starts over
 * whenever `contentKey` changes, the window is resized, or the web fonts finish loading.
 * Measured rather than guessed from the screen width, because a phone set to large text
 * makes the same controls wider.
 */
export function useFitLevel(
  rowRef: RefObject<HTMLElement>,
  maxLevel: number,
  contentKey: string
): number {
  const [epoch, setEpoch] = useState(0);
  const key = `${contentKey}|${epoch}`;
  const [fit, setFit] = useState<{ key: string; level: number }>({ key, level: 0 });
  const level = fit.key === key ? fit.level : 0;

  useEffect(() => {
    const bump = () => setEpoch((e) => e + 1);
    window.addEventListener('resize', bump);
    let alive = true;
    const fonts = (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts;
    if (fonts) void fonts.ready.then(() => alive && bump()).catch(() => {});
    return () => {
      alive = false;
      window.removeEventListener('resize', bump);
    };
  }, []);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || level >= maxLevel) return;
    const last = row.lastElementChild;
    if (!last) return;
    const padRight = parseFloat(window.getComputedStyle(row).paddingRight) || 0;
    const roomRight = row.getBoundingClientRect().right - padRight;
    if (last.getBoundingClientRect().right > roomRight + 0.5) {
      setFit({ key, level: level + 1 });
    }
  }, [key, level, maxLevel, rowRef]);

  return level;
}

/**
 * Offline support. The worker always asks the network for the page first, so a
 * new deploy is picked up on the next load; the cache is only the fallback for
 * a pool hall with no signal.
 */
export function registerOfflineWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  if (!import.meta.env.PROD) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {
      /* offline support is optional */
    });
  });
}

/** True when a fetched version.json payload represents a different (newer) production build */
export function isNewerBuildId(
  currentBuildId: string | undefined,
  remoteBuildId: unknown
): boolean {
  if (!currentBuildId || typeof remoteBuildId !== 'string') return false;
  const remote = remoteBuildId.trim();
  return remote.length > 0 && remote !== currentBuildId;
}

const UPDATE_CHECK_MIN_GAP_MS = 30_000;
const UPDATE_POLL_INTERVAL_MS = 5 * 60_000;

/**
 * Automatically checks for new deployed builds (via uncached ./version.json + Service Worker
 * registration checks) immediately on launch, whenever the app returns to the foreground, and
 * periodically while open. Calling applyUpdate() wipes all stale caches and reloads cleanly so
 * users never need to force-refresh or clear cache manually.
 */
export function useAppUpdateChecker(): {
  updateAvailable: boolean;
  isUpdating: boolean;
  applyUpdate: () => Promise<void>;
  dismissUpdate: () => void;
} {
  const [availableBuildId, setAvailableBuildId] = useState<string | null>(null);
  const [dismissedBuildId, setDismissedBuildId] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !import.meta.env.PROD) return;
    // Clean up cache-busting query param left by an update reload so the address bar stays tidy
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('u')) {
        url.searchParams.delete('u');
        window.history.replaceState(window.history.state, '', url.toString());
      }
    } catch {
      // ignore
    }
    const currentBuildId = typeof __APP_BUILD_ID__ === 'string' ? __APP_BUILD_ID__ : '';
    if (!currentBuildId) return;

    let alive = true;
    let lastCheckedAt = 0;

    const checkForUpdate = async (force = false) => {
      const now = Date.now();
      if (!force && now - lastCheckedAt < UPDATE_CHECK_MIN_GAP_MS) return;
      lastCheckedAt = now;

      // 1. Check fresh uncached ./version.json straight from the host (bypasses SW & HTTP cache)
      try {
        const res = await fetch(`./version.json?t=${now}`, { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as { buildId?: unknown };
          if (alive && isNewerBuildId(currentBuildId, data?.buildId)) {
            setAvailableBuildId(String(data.buildId).trim());
            return;
          }
        }
      } catch {
        // Offline or unreachable — stay silent so offline pool hall play is never interrupted
      }

      // 2. Also nudge the Service Worker to check for a newer sw.js
      if ('serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (!reg) return;
          if (reg.waiting && alive) {
            setAvailableBuildId((prev) => prev ?? 'sw-waiting');
            return;
          }
          await reg.update().catch(() => undefined);
          if (reg.waiting && alive) {
            setAvailableBuildId((prev) => prev ?? 'sw-waiting');
          }
        } catch {
          // ignore
        }
      }
    };

    void checkForUpdate(true);

    const onWake = () => {
      if (document.visibilityState === 'hidden') return;
      void checkForUpdate(false);
    };
    const onOnline = () => void checkForUpdate(true);

    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onOnline);
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void checkForUpdate(false);
    }, UPDATE_POLL_INTERVAL_MS);

    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onOnline);
      window.clearInterval(interval);
    };
  }, []);

  const applyUpdate = useCallback(async () => {
    setIsUpdating(true);
    try {
      // Wipe all local CacheStorage buckets so old HTML/JS/CSS cannot resurface
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          reg.waiting?.postMessage({ type: 'CLEAR_AND_UPDATE' });
          reg.active?.postMessage({ type: 'CLEAR_AND_UPDATE' });
          await reg.update().catch(() => undefined);
        }
      }
    } catch {
      // Proceed straight to reload even if cache API is restricted
    }
    // Reload with cache-busting query param while preserving any #d=... shared diagram hash
    const url = new URL(window.location.href);
    url.searchParams.set('u', Date.now().toString(36));
    window.location.replace(url.toString());
  }, []);

  const dismissUpdate = useCallback(() => {
    setDismissedBuildId(availableBuildId);
  }, [availableBuildId]);

  return {
    updateAvailable: availableBuildId !== null && availableBuildId !== dismissedBuildId,
    isUpdating,
    applyUpdate,
    dismissUpdate,
  };
}
