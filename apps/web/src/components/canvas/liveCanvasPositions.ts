/**
 * Pub/sub store for in-flight Canvas drag/resize positions.
 *
 * Why not Zustand?
 *   During a drag, Rnd fires position events ~60x/second. Pushing those
 *   through Zustand's `chartWindows` array would re-render every
 *   ChartWindow component (and all their chart instances), which tanks
 *   performance on dashboards with more than a few windows.
 *
 *   This store isolates in-flight positions from committed state. Only
 *   the SVG wire overlay (`CanvasEdges`) subscribes to it — all the
 *   window bodies stay subscribed to Zustand's committed positions
 *   and never re-render mid-drag.
 *
 * Lifecycle:
 *   onDragStart: store.setLivePos(id, pos)
 *   onDrag:      store.setLivePos(id, updatedPos)     (many per second)
 *   onDragStop:  useStore.updateChartWindow(...)       (Zustand commit)
 *                store.clearLivePos(id)
 *
 * Consumers use `subscribeLiveCanvasPositions` via useSyncExternalStore
 * to re-render whenever any position changes.
 */

export interface LivePos {
  x: number;
  y: number;
  width: number;
  height: number;
}

const _positions = new Map<string, LivePos>();
const _listeners = new Set<() => void>();

// Monotonic version counter — useSyncExternalStore uses getSnapshot to
// decide whether to re-render. Returning the same Map reference every
// time would bypass re-renders; we return the version number instead
// and the consumer reads positions via getLivePos(id).
let _version = 0;

function _emit() {
  _version++;
  _listeners.forEach((fn) => fn());
}

export function setLiveCanvasPos(id: string, pos: LivePos): void {
  _positions.set(id, pos);
  _emit();
}

export function clearLiveCanvasPos(id: string): void {
  if (_positions.delete(id)) _emit();
}

export function getLiveCanvasPos(id: string): LivePos | undefined {
  return _positions.get(id);
}

/** Used by useSyncExternalStore. Returning the version makes React
 *  re-render on every position change. */
export function getLiveCanvasVersion(): number {
  return _version;
}

export function subscribeLiveCanvasPositions(listener: () => void): () => void {
  _listeners.add(listener);
  return () => {
    _listeners.delete(listener);
  };
}
