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
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* offline support is optional */
    });
  });
}
