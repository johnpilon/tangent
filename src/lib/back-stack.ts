import { useEffect, useRef } from 'react';

/**
 * Android / browser Back button support for an app with no router.
 *
 * Every open panel, view or mode ("layer") registers a close callback. We keep
 * one browser history entry per open layer, each labelled with its depth
 * (`tangentDepth`: 1 for the first layer, 2 for the next...). Pressing Back
 * lands on a shallower entry and we close layers until the count matches.
 *
 * The rule that keeps this reliable: opening a layer may only ADD a history
 * entry (or reuse a spare one), and spare entries are only removed later, when
 * nothing else is happening. Chrome resolves `history.back()` against the entry
 * that was current when it was called, so rewinding in the same moment another
 * layer opens (wheel closes, AR view opens) lands underneath the new layer's
 * entry and would close it the instant it appeared.
 */

interface BackEntry {
  close: () => void;
  priority: number;
}

/**
 * Which layer Back closes first when several are open. Higher closes first;
 * equal priorities close newest first. A full-screen view must outrank the
 * modes underneath it even when both opened in the same render.
 */
export const BACK_PRIORITY = {
  mode: 0,
  panel: 5,
  fullView: 10,
  fullViewPanel: 15,
} as const;

/** How long things must be quiet before spare history entries are removed */
const SETTLE_MS = 250;
/** Give up waiting for our own rewind to be reported after this long */
const REWIND_GUARD_MS = 1500;

const stack: BackEntry[] = [];
let listening = false;
/** Depth of the history entry we are on (how many of our entries sit above the base page) */
let histDepth = 0;
/** True between asking the browser to drop spare entries and hearing that it did */
let rewinding = false;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let guardTimer: ReturnType<typeof setTimeout> | null = null;

function depthOfState(state: unknown): number {
  if (state && typeof state === 'object' && 'tangentDepth' in state) {
    const d = (state as { tangentDepth: unknown }).tangentDepth;
    return typeof d === 'number' && Number.isFinite(d) ? Math.max(0, Math.floor(d)) : 0;
  }
  return 0;
}

/** Close layers until only `depth` remain. Exported for tests. */
export function unwindBackStackTo(depth: number): number {
  let closed = 0;
  while (stack.length > depth) {
    const top = stack.pop();
    if (!top) break;
    closed++;
    try {
      top.close();
    } catch {
      /* a failing close handler must not strand the remaining layers */
    }
  }
  return closed;
}

/** Make sure every open layer has a history entry (never removes any). */
function addMissingEntries() {
  while (histDepth < stack.length) {
    try {
      window.history.pushState({ tangentDepth: histDepth + 1 }, '');
    } catch {
      return; // history unavailable (sandboxed frame): the UI still works
    }
    histDepth++;
  }
}

function scheduleSettle() {
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = setTimeout(settle, SETTLE_MS);
}

/** Quiet moment: drop history entries that no longer have a layer. */
function settle() {
  settleTimer = null;
  if (rewinding) return;
  const spare = histDepth - stack.length;
  if (spare <= 0) return;
  rewinding = true;
  guardTimer = setTimeout(() => {
    guardTimer = null;
    rewinding = false;
    histDepth = depthOfState(window.history.state);
    addMissingEntries();
    if (histDepth > stack.length) scheduleSettle();
  }, REWIND_GUARD_MS);
  try {
    window.history.go(-spare);
  } catch {
    /* ignore */
  }
}

function onPopState(e: { state: unknown }) {
  histDepth = depthOfState(e.state);
  const ours = rewinding;
  rewinding = false;
  if (guardTimer) {
    clearTimeout(guardTimer);
    guardTimer = null;
  }
  // Our own tidy-up never closes anything; a real Back press closes down to where we landed.
  if (!ours) unwindBackStackTo(histDepth);
  // A layer that opened while we were tidying up still needs its entry.
  addMissingEntries();
  if (histDepth > stack.length) scheduleSettle();
}

function dismissTop() {
  unwindBackStackTo(stack.length - 1);
  scheduleSettle();
}

// Browser tabs have their own edge navigation via popstate. Installed iOS
// apps lack the browser chrome. Reserve only the leading edge of an open layer.
function installStandaloneSwipe() {
  if (!window.navigator || !(window.navigator as Navigator & { standalone?: boolean }).standalone) return;
  let swipe: { pointer: number; x: number; y: number; top: BackEntry } | null = null;
  window.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch' || !e.isPrimary || e.clientX > 18 || !stack.length) return;
    swipe = { pointer: e.pointerId, x: e.clientX, y: e.clientY, top: stack[stack.length-1] };
    e.stopPropagation();
  }, true);
  window.addEventListener('pointerup', e => {
    if (swipe?.pointer !== e.pointerId) return;
    const { x, y, top } = swipe;
    swipe = null;
    if (stack[stack.length-1] === top && e.clientX - x > Math.max(60, 2 * Math.abs(e.clientY - y))) {
      e.preventDefault();
      dismissTop();
    }
  }, true);
  window.addEventListener('pointercancel', () => { swipe = null; });
}

function ensureListening() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  // After a reload the page can start on one of our old entries.
  histDepth = depthOfState(window.history.state);
  installStandaloneSwipe();
  window.addEventListener('popstate', onPopState);
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || !stack.length) return;
    e.preventDefault();
    dismissTop();
  });
  if (histDepth > 0) scheduleSettle();
}

/**
 * Register an open layer. Returns a release function to call when the layer is
 * closed by anything other than the Back button.
 */
export function pushBackLayer(
  close: () => void,
  priority: number = BACK_PRIORITY.panel
): () => void {
  if (typeof window === 'undefined') return () => {};
  ensureListening();
  const entry: BackEntry = { close, priority };
  let at = stack.length;
  while (at > 0 && stack[at - 1].priority > priority) at--;
  stack.splice(at, 0, entry);
  // Reuses a spare entry left by a layer that just closed; otherwise adds one.
  if (!rewinding) addMissingEntries();
  if (histDepth > stack.length) scheduleSettle();
  else if (settleTimer) {
    clearTimeout(settleTimer);
    settleTimer = null;
  }
  return () => {
    const idx = stack.indexOf(entry);
    if (idx === -1) return; // already closed by Back
    stack.splice(idx, 1);
    // Its history entry is now spare. Leave it for the next layer or the next quiet moment.
    scheduleSettle();
  };
}

export function backStackDepth(): number {
  return stack.length;
}

/** Hook: while `open` is true, the Back button calls `onClose`. */
export function useBackDismiss(
  open: boolean,
  onClose: () => void,
  priority: number = BACK_PRIORITY.panel
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    return pushBackLayer(() => closeRef.current(), priority);
  }, [open, priority]);
}

// Start listening as soon as the app loads (not only when the first panel opens).
ensureListening();
