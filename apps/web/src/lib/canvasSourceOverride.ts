/**
 * Explicit "source window" override for the Canvas node graph.
 *
 * Problem this solves:
 *   addSkillWindow auto-picks a source window by reading the
 *   currently-focused chart from the store. But during a multi-step
 *   plan run, focus shifts to each newly-spawned skill output —
 *   so step 2's skill ended up with an empty sources list (focused
 *   window was no longer a chart) and its wire vanished.
 *
 * Design:
 *   planExecutor tells us, for each step, which chart window IS the
 *   real source for the skill output being created. That overrides
 *   the focused-window heuristic. Every listener of useStore is
 *   unaffected — this is a pure module-level side-channel.
 *
 * Usage:
 *   planExecutor:
 *     setCanvasSourceOverride(chartWindowId);
 *     await sendChat(...);  // spawns tool calls including
 *                           // bottom_panel.activate_tab
 *     setCanvasSourceOverride(null);  // cleanup
 *
 *   addSkillWindow reducer:
 *     const override = getCanvasSourceOverride();
 *     if (override) sources = [override];
 *     else ... fallback to focused chart / most recent chart
 */

let _override: string | null = null;

export function setCanvasSourceOverride(windowId: string | null): void {
  _override = windowId;
}

export function getCanvasSourceOverride(): string | null {
  return _override;
}

export function clearCanvasSourceOverride(): void {
  _override = null;
}
