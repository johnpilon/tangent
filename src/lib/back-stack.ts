import { useEffect, useRef } from 'react';

/**
 * Android / browser Back button support for an app with no router.
 *
 * Every open panel, modal or mode registers a "close" callback and gets one
 * browser history entry. Pressing Back pops the entry and we close whatever is
 * on top, so Back returns to the previous screen instead of leaving the app.
 * Closing a panel with its own button rewinds the entry it pushed.
 *
 * Each history entry records how many layers were open when it was pushed
 * (`tangentDepth`). On `popstate` we simply close layers until the open count
 * matches the entry we landed on, which stays correct when panels are closed
 * out of order or several close in the same tick.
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

const stack: BackEntry[] = [];
let listening = false;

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

function ensureListening() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('popstate', (e) => {
    unwindBackStackTo(depthOfState(e.state));
  });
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
  try {
    window.history.pushState({ tangentDepth: stack.length }, '');
  } catch {
    /* history can be unavailable in sandboxed frames; the UI still works */
  }
  return () => {
    const idx = stack.indexOf(entry);
    if (idx === -1) return; // already closed by Back
    stack.splice(idx, 1);
    try {
      window.history.back();
    } catch {
      /* ignore */
    }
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
