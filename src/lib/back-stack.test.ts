import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACK_PRIORITY,
  backStackDepth,
  pushBackLayer,
  unwindBackStackTo,
} from './back-stack';

/**
 * Stand-in for the browser's session history that behaves like Chrome: a
 * `history.back()` / `go()` is carried out LATER, but aims at the entry worked
 * out when it was called. Anything pushed in between is not taken into account.
 */
function installFakeBrowser() {
  const entries: unknown[] = [null];
  let index = 0;
  const pending: number[] = [];
  const listeners: Array<(e: { state: unknown }) => void> = [];
  const flush = () => {
    while (pending.length > 0) {
      index = pending.shift()!;
      for (const l of [...listeners]) l({ state: entries[index] });
    }
  };
  const go = (delta: number) => {
    const target = Math.max(0, Math.min(entries.length - 1, index + delta));
    if (target !== index) pending.push(target);
  };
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
      back: () => go(-1),
      go,
    },
    addEventListener(type: string, fn: (e: { state: unknown }) => void) {
      if (type === 'popstate') listeners.push(fn);
    },
  };
  (globalThis as unknown as { window: unknown }).window = fake;
  return {
    /** The user presses the phone's Back button */
    pressBack() {
      go(-1);
      flush();
    },
    /** Let the browser carry out any history moves the app asked for */
    flush,
    /** How many Back presses before the browser would leave the app */
    get stepsToExit() {
      return index;
    },
  };
}

describe('Android Back button', () => {
  // The module registers its popstate listener once, on the first window it sees.
  const browser = installFakeBrowser();

  /** Let the app reach a quiet moment and tidy its history */
  const settle = () => {
    vi.advanceTimersByTime(400);
    browser.flush();
    vi.advanceTimersByTime(400);
    browser.flush();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    unwindBackStackTo(0);
    settle();
    while (browser.stepsToExit > 0) browser.pressBack();
    settle();
  });

  afterEach(() => {
    vi.useRealTimers();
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

  it('opening a view in the same instant another panel closes keeps the new view open', () => {
    // Exactly what the AR buttons do: the wheel closes and the AR view opens in one tap.
    const closed: string[] = [];
    const releaseWheel = pushBackLayer(() => closed.push('wheel'));
    releaseWheel();
    pushBackLayer(() => closed.push('AR view'), BACK_PRIORITY.fullView);
    browser.flush();
    settle();

    expect(closed).toEqual([]); // the AR view was NOT closed behind the user's back
    expect(backStackDepth()).toBe(1);
    expect(browser.stepsToExit).toBe(1);

    browser.pressBack();
    expect(closed).toEqual(['AR view']);
    expect(browser.stepsToExit).toBe(0);
  });

  it('closing a panel with its own button uses up its Back step', () => {
    const closed: string[] = [];
    pushBackLayer(() => closed.push('drills'));
    const releaseSpin = pushBackLayer(() => closed.push('spin pad'));

    releaseSpin(); // tapped away / pressed X
    settle();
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
    settle();
    expect(closed).toEqual([]);
    expect(backStackDepth()).toBe(1);
    browser.pressBack();
    expect(closed).toEqual(['wheel']);
    expect(browser.stepsToExit).toBe(0);
  });

  it('a panel opened while history is being tidied still gets its Back step', () => {
    const closed: string[] = [];
    const releaseA = pushBackLayer(() => closed.push('A'));
    releaseA();
    vi.advanceTimersByTime(400); // the app asks the browser to drop the spare entry...
    pushBackLayer(() => closed.push('B')); // ...and the user opens something before it has
    browser.flush();
    settle();

    expect(closed).toEqual([]);
    expect(browser.stepsToExit).toBe(1);
    browser.pressBack();
    expect(closed).toEqual(['B']);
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
