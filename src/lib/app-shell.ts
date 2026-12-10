import { useCallback, useEffect, useState } from 'react';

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

/**
 * Browser full screen (hides the address bar and system bars on Android).
 * `available` is false where the browser cannot do it (iPhone Safari) or when
 * the app already runs without browser bars from the home screen.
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

  const toggle = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void document.documentElement
        .requestFullscreen({ navigationUI: 'hide' })
        .catch(() => {});
    }
  }, []);

  return { available, active, toggle };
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
