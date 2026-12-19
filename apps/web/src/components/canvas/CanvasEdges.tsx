"use client";

import { useMemo, useSyncExternalStore } from "react";
import { useStore } from "@/store/useStore";
import {
  getLiveCanvasPos,
  getLiveCanvasVersion,
  subscribeLiveCanvasPositions,
} from "./liveCanvasPositions";
import type { ChartWindow } from "@/types";

/**
 * SVG overlay that draws provenance wires between Canvas nodes.
 *
 * Each skill-output (or news-derived) node has a `sources: string[]`
 * field listing the chart-window ids it was derived from. This
 * component reads every window's current position + size from the
 * store (live-updated by Rnd's onDragStop / onResizeStop) and draws
 * a Bezier curve from each source's right edge to each target's
 * left edge.
 *
 * Visuals:
 *   - Subtle amber path (var(--accent) at 50% opacity) so it doesn't
 *     fight the charts for attention
 *   - 1px stroke + 4px stroke-width hit area (invisible) so tooltips
 *     on hover work
 *   - Arrowhead at the target end so direction (source -> output) is
 *     clear
 *   - Edge label — short text like "pattern" / "historic news" —
 *     floats at the midpoint when the window has an edgeLabel
 *
 * The overlay sits UNDER the windows themselves (pointer-events none)
 * so it never intercepts clicks. It only occupies space for the
 * paths.
 */

interface Props {
  windows: ChartWindow[];
}

interface EdgeRender {
  id: string;             // edge id (source + target)
  fromX: number; fromY: number;
  toX: number;   toY: number;
  label?: string;
}

export function CanvasEdges({ windows }: Props) {
  // All hooks must run unconditionally — React's rules-of-hooks
  // require the same hook order on every render. We compute
  // everything unconditionally and bail with null only at the
  // return step. An early return above hooks would change the hook
  // count between renders and throw "rendered fewer hooks than
  // expected" when the expand state toggles.
  const expandedWindowId = useStore((s) => s.expandedWindowId);
  // In-flight port-to-port wire drag. Rendered as a rubber-band
  // preview line from the source window's output edge to the cursor.
  const wireDraft = useStore((s) => s.wireDraft);

  // Subscribe to the live drag/resize pub/sub. Returns a version
  // number that bumps on every position change — the value isn't
  // used directly; its purpose is to force a re-render of just
  // THIS component (not every ChartWindow) whenever positions move.
  useSyncExternalStore(
    subscribeLiveCanvasPositions,
    getLiveCanvasVersion,
    () => 0,  // server snapshot — doesn't matter, canvas is client-only
  );

  const byId = useMemo(() => {
    const m = new Map<string, ChartWindow>();
    for (const w of windows) m.set(w.id, w);
    return m;
  }, [windows]);

  // Hide edges when a window is expanded — fullscreen overlay covers
  // the grid and edges from hidden windows would clip awkwardly.
  // Bail AFTER all hooks have run.
  if (expandedWindowId) return null;

  // Helper: prefer live drag/resize position if present, else fall
  // back to the committed position in the store.
  const effective = (w: ChartWindow) => {
    const live = getLiveCanvasPos(w.id);
    return live ?? { x: w.x, y: w.y, width: w.width, height: w.height };
  };

  // Edges are derived on every render (including live-drag re-renders)
  // so useMemo wouldn't help — the dependency would change every frame.
  // At O(edges) per frame this is cheap enough.
  const edges: EdgeRender[] = [];
  for (const target of windows) {
    if (!target.sources || target.sources.length === 0) continue;
    for (const srcId of target.sources) {
      const src = byId.get(srcId);
      if (!src) continue;
      if (expandedWindowId === src.id || expandedWindowId === target.id) continue;

      const sp = effective(src);
      const tp = effective(target);

      // Source: mid-right edge
      const fromX = sp.x + sp.width;
      const fromY = sp.y + sp.height / 2;
      // Target: mid-left edge
      const toX = tp.x;
      const toY = tp.y + tp.height / 2;
      edges.push({
        id: `${srcId}->${target.id}`,
        fromX, fromY, toX, toY,
        label: target.edgeLabel,
      });
    }
  }

  // Compute the draft edge (if any) so the rubber-band line renders
  // alongside the committed edges. When a user is dragging from an
  // output port, `wireDraft.fromWindowId` is the source window and
  // `cursorX/Y` track the live pointer position in world coords.
  let draftEdge: { fromX: number; fromY: number; toX: number; toY: number } | null = null;
  if (wireDraft) {
    const src = byId.get(wireDraft.fromWindowId);
    if (src) {
      const sp = effective(src);
      draftEdge = {
        fromX: sp.x + sp.width,
        fromY: sp.y + sp.height / 2,
        toX: wireDraft.cursorX,
        toY: wireDraft.cursorY,
      };
    }
  }

  // Render when there's any committed edge OR a draft in flight.
  // Bailing purely on `edges.length === 0` would hide the SVG mid-
  // drag and you'd lose the visual preview.
  if (edges.length === 0 && !draftEdge) return null;

  return (
    <svg
      className="pointer-events-none absolute inset-0"
      style={{ width: "100%", height: "100%", overflow: "visible", zIndex: 0 }}
    >
      <defs>
        {/* Amber arrowhead matching the chrome accent */}
        <marker
          id="canvas-edge-arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="5"
          markerHeight="5"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--accent)" opacity="0.6" />
        </marker>
      </defs>
      {edges.map((e) => {
        // Horizontal Bezier curve with control points pulled out so
        // the wire bends gracefully even for near-vertical layouts.
        const dx = Math.max(48, Math.abs(e.toX - e.fromX) * 0.4);
        const c1x = e.fromX + dx;
        const c1y = e.fromY;
        const c2x = e.toX - dx;
        const c2y = e.toY;
        const path = `M ${e.fromX} ${e.fromY} C ${c1x} ${c1y} ${c2x} ${c2y} ${e.toX} ${e.toY}`;
        const midX = (e.fromX + e.toX) / 2;
        const midY = (e.fromY + e.toY) / 2;
        return (
          <g key={e.id}>
            <path
              d={path}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={1.25}
              strokeOpacity={0.55}
              strokeDasharray="3 2"
              markerEnd="url(#canvas-edge-arrow)"
            />
            {e.label && (
              <g transform={`translate(${midX}, ${midY})`}>
                {/* Pill background so the label is readable against
                    whatever's under it (chart candles, etc.) */}
                <rect
                  x={-e.label.length * 3 - 6}
                  y={-7}
                  width={e.label.length * 6 + 12}
                  height={14}
                  fill="var(--bg)"
                  stroke="var(--accent)"
                  strokeWidth={0.75}
                  strokeOpacity={0.5}
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  style={{
                    fill: "var(--accent)",
                    fontSize: "9px",
                    fontFamily: "var(--font-mono)",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  {e.label}
                </text>
              </g>
            )}
          </g>
        );
      })}

      {/* Rubber-band preview for the in-flight port-to-port drag.
          Different style (brighter, solid) so it stands out from
          committed edges. */}
      {draftEdge && (() => {
        const dx = Math.max(48, Math.abs(draftEdge.toX - draftEdge.fromX) * 0.4);
        const path =
          `M ${draftEdge.fromX} ${draftEdge.fromY} ` +
          `C ${draftEdge.fromX + dx} ${draftEdge.fromY} ` +
          `${draftEdge.toX - dx} ${draftEdge.toY} ` +
          `${draftEdge.toX} ${draftEdge.toY}`;
        return (
          <path
            d={path}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={1.75}
            strokeOpacity={0.9}
            markerEnd="url(#canvas-edge-arrow)"
          />
        );
      })()}
    </svg>
  );
}
