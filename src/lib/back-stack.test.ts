import { beforeEach, describe, expect, it } from 'vitest';
import {
  BACK_PRIORITY,
  backStackDepth,
  pushBackLayer,
  unwindBackStackTo,
} from './back-stack';

/** Minimal stand-in for the browser's session history and its Back button. */
function installFakeBrowser() {
  const entries: unknown[] = [null];
  let index = 0;
  const listeners: Array<(e: { state: unknown }) => void> = [];
  const fake = {
    history: {
      get state() {
        return entries[index];
      },
      pushState(state: unknown) {
        entries.length = index + 1;
        entries.push(state);
        index++;
      },
      back() {
        if (index === 0) return;
        index--;
        for (const l of [...listeners]) l({ state: entries[index] });
      },
    },
    addEventListener(type: string, fn: (e: { state: unknown }) => void) {
      if (type === 'popstate') listeners.push(fn);
    },
  };
  (globalThis as unknown as { window: unknown }).window = fake;
  return {
    pressBack: () => fake.history.back(),
    /** How many more Back presses before the browser would leave the app */
    get stepsToExit() {
      return index;
    },
  };
}

describe('Android Back button', () => {
  // The module registers its popstate listener once, on the first window it sees.
  const browser = installFakeBrowser();

  beforeEach(() => {
    unwindBackStackTo(0);
    while (browser.stepsToExit > 0) browser.pressBack();
  });

  it('closes the panel that was opened last, then the one under it, and only then leaves', () => {
    const closed: string[] = [];
    pushBackLayer(() => closed.push('drills'));
    pushBackLayer(() => closed.push('spin pad'));
    expect(browser.stepsToExit).toBe(2);

    browser.pressBack();
    expect(closed).toEqual(['spin pad']);
    browser.pressBack();
    expect(closed).toEqual(['spin pad', 'drills']);
    expect(browser.stepsToExit).toBe(0); // the next Back leaves the app, as it should
    expect(backStackDepth()).toBe(0);
  });

  it('closing a panel with its own button uses up its Back step', () => {
    const closed: string[] = [];
    pushBackLayer(() => closed.push('drills'));
    const releaseSpin = pushBackLayer(() => closed.push('spin pad'));

    releaseSpin(); // tapped away / pressed X
    expect(closed).toEqual([]); // nothing else was closed by that
    expect(browser.stepsToExit).toBe(1);

    browser.pressBack();
    expect(closed).toEqual(['drills']);
    expect(browser.stepsToExit).toBe(0);
  });

  it('stays in step when panels are closed out of order', () => {
    const closed: string[] = [];
    const releaseDrawer = pushBackLayer(() => closed.push('drawer'));
    pushBackLayer(() => closed.push('wheel'));

    releaseDrawer();
    expect(closed).toEqual([]);
    expect(backStackDepth()).toBe(1);
    browser.pressBack();
    expect(closed).toEqual(['wheel']);
    expect(browser.stepsToExit).toBe(0);
  });

  it('a full-screen view closes before the mode underneath it, whichever registered first', () => {
    const closed: string[] = [];
    // The AR view (a child component) registers before the drill mode it just started.
    pushBackLayer(() => closed.push('AR view'), BACK_PRIORITY.fullView);
    pushBackLayer(() => closed.push('drill'), BACK_PRIORITY.mode);
    pushBackLayer(() => closed.push('AR drill picker'), BACK_PRIORITY.fullViewPanel);

    browser.pressBack();
    browser.pressBack();
    browser.pressBack();
    expect(closed).toEqual(['AR drill picker', 'AR view', 'drill']);
    expect(browser.stepsToExit).toBe(0);
  });
});
