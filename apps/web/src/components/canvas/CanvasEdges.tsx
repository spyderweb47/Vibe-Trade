"use client";

import { useMemo } from "react";
import { useStore } from "@/store/useStore";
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
  const expandedWindowId = useStore((s) => s.expandedWindowId);

  // Hide edges when a window is expanded — fullscreen overlay covers
  // the grid, and edges from hidden windows would clip awkwardly.
  if (expandedWindowId) return null;

  // Resolve position for each window — fall back to (x,y) if width/
  // height aren't set yet. The anchor points are the mid-right of
  // source and mid-left of target so the curve flows naturally.
  const byId = useMemo(() => {
    const m = new Map<string, ChartWindow>();
    for (const w of windows) m.set(w.id, w);
    return m;
  }, [windows]);

  const edges: EdgeRender[] = useMemo(() => {
    const out: EdgeRender[] = [];
    for (const target of windows) {
      if (!target.sources || target.sources.length === 0) continue;
      for (const srcId of target.sources) {
        const src = byId.get(srcId);
        if (!src) continue;
        // Skip edges to/from the expanded window (defensive — already
        // short-circuited above, but belt-and-suspenders).
        if (expandedWindowId === src.id || expandedWindowId === target.id) continue;

        // Source: mid-right edge
        const fromX = src.x + src.width;
        const fromY = src.y + src.height / 2;
        // Target: mid-left edge
        const toX = target.x;
        const toY = target.y + target.height / 2;
        out.push({
          id: `${srcId}->${target.id}`,
          fromX, fromY, toX, toY,
          label: target.edgeLabel,
        });
      }
    }
    return out;
  }, [windows, byId, expandedWindowId]);

  if (edges.length === 0) return null;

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
    </svg>
  );
}
