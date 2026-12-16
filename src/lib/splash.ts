/**
 * The opening splash is plain markup in index.html, so it is on screen before the bundle has
 * even been fetched. This takes it away again: once the app has mounted, the table artwork has
 * decoded (so the table never appears half painted) and the splash has had a moment to be seen.
 */
const MIN_VISIBLE_MS = 300;
const MAX_WAIT_MS = 2600;
const FADE_MS = 300;

function decoded(src: string): Promise<void> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => resolve();
    img.src = src;
  });
}

export function dismissSplash(artSrcs: readonly string[]): void {
  const splash = document.getElementById('splash');
  if (!splash) return;
  const splashImg = splash.querySelector('img');
  const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
  const logoReady = splashImg
    ? Promise.race([
        (splashImg.complete && splashImg.naturalWidth > 0
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              splashImg.addEventListener('load', () => resolve(), { once: true });
              splashImg.addEventListener('error', () => resolve(), { once: true });
            })
        ).then(() => splashImg.decode?.().catch(() => undefined)),
        wait(900),
      ]).then(() => {
        if (splashImg.complete && splashImg.naturalWidth > 0) {
          splashImg.classList.add('is-ready');
        }
      })
    : Promise.resolve();
  // performance.now() counts from the start of the page load, which is when the splash appeared
  const shownFor = typeof performance !== 'undefined' ? performance.now() : 0;
  const seen = wait(Math.max(0, MIN_VISIBLE_MS - shownFor));
  const ready = Promise.race([Promise.all(artSrcs.map(decoded)), wait(MAX_WAIT_MS)]);
  void Promise.all([seen, ready, logoReady]).then(() => {
    splash.style.pointerEvents = 'none';
    splash.classList.add('is-leaving');
    window.setTimeout(() => splash.remove(), FADE_MS + 60);
  });
}
