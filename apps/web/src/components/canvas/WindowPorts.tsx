"use client";

import { useCallback, useEffect } from "react";
import { useStore } from "@/store/useStore";
import type { ChartWindow } from "@/types";
import { getLiveCanvasPos } from "./liveCanvasPositions";

/**
 * WindowPorts — the input / output connectors rendered on the edges
 * of every Canvas node. Replaces the old "auto-wired by the store,
 * never editable" model with a user-drivable graph:
 *
 *   - Chart         → OUTPUT only (charts are roots / data sources)
 *   - Skill output  → INPUT + OUTPUT (can consume and feed downstream)
 *   - Skill launcher→ INPUT + OUTPUT (same shape; INPUT is the
 *                     data-to-run-against, OUTPUT chains into another
 *                     launcher once the run completes)
 *   - News article  → OUTPUT only (same rationale as chart)
 *
 * Drag behaviour:
 *   - pointerdown on an OUTPUT port starts a wire-draft held in the
 *     store (`wireDraft.fromWindowId`) — CanvasEdges picks it up and
 *     renders a rubber-band preview to the cursor.
 *   - window-level pointermove updates cursor coords in the draft.
 *   - pointerup on an INPUT port calls `addWindowSource(target, src)`.
 *     pointerup anywhere else clears the draft (cancelled).
 */

interface WindowPortsProps {
  window: ChartWindow;
  canvasScale: number;
}

export function WindowPorts({ window: w, canvasScale }: WindowPortsProps) {
  const kind = w.kind ?? "chart";
  const showInput = kind === "skill" || kind === "skill_launcher";
  const showOutput = true; // every kind emits downstream

  const wireDraft = useStore((s) => s.wireDraft);
  const setWireDraft = useStore((s) => s.setWireDraft);
  const addWindowSource = useStore((s) => s.addWindowSource);

  // Screen → world coords for the pointermove / pointerup trackers.
  // The canvas transforms happen in a parent div so we can't use
  // clientX directly — we use the shared liveCanvasPositions helper
  // that already accounts for the transform when reading window pos.
  const computeCursorWorld = useCallback((ev: PointerEvent): { x: number; y: number } => {
    // Find the transformed `world` div. Walk up from the canvas
    // container that we know is `.relative.h-full.w-full.overflow-hidden`.
    // Cheaper approach: use getBoundingClientRect of document.body and
    // the same transform as live positions — but simplest is to read
    // the world element directly via a known class.
    const worldEl = document.querySelector<HTMLDivElement>("[data-canvas-world]");
    if (!worldEl) return { x: ev.clientX, y: ev.clientY };
    const rect = worldEl.getBoundingClientRect();
    // rect is post-transform; inverse-transform the cursor back into
    // world coords. canvasScale is the zoom factor.
    const x = (ev.clientX - rect.left) / canvasScale;
    const y = (ev.clientY - rect.top) / canvasScale;
    return { x, y };
  }, [canvasScale]);

  // Global pointer listeners while a wire-draft is active. Setting
  // them conditionally ensures we don't leak listeners between drags.
  useEffect(() => {
    if (!wireDraft || wireDraft.fromWindowId !== w.id) return;

    const onMove = (ev: PointerEvent) => {
      const { x, y } = computeCursorWorld(ev);
      setWireDraft({ fromWindowId: wireDraft.fromWindowId, cursorX: x, cursorY: y });
    };
    const onUp = (ev: PointerEvent) => {
      // Was the pointerup on an input port? ports set
      // `data-port-target="<windowId>"` so we can detect it.
      const targetEl = ev.target as HTMLElement | null;
      const inputTargetId = targetEl?.closest("[data-port-target]")?.getAttribute("data-port-target");
      if (inputTargetId && inputTargetId !== wireDraft.fromWindowId) {
        addWindowSource(inputTargetId, wireDraft.fromWindowId);
      }
      setWireDraft(null);
    };

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    return () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
    };
  }, [wireDraft, w.id, setWireDraft, addWindowSource, computeCursorWorld]);

  const onOutputPointerDown = (ev: React.PointerEvent) => {
    ev.stopPropagation();
    ev.preventDefault();
    // Seed the draft at the port's own position (center of the
    // right edge of the window). Using liveCanvasPositions keeps us
    // in sync with ongoing drags.
    const pos = getLiveCanvasPos(w.id) ?? { x: w.x, y: w.y };
    const x = pos.x + w.width;
    const y = pos.y + w.height / 2;
    setWireDraft({ fromWindowId: w.id, cursorX: x, cursorY: y });
  };

  return (
    <>
      {showInput && (
        <div
          data-port-target={w.id}
          className="absolute"
          style={{
            left: -8,
            top: "50%",
            transform: "translateY(-50%)",
            width: 16,
            height: 16,
            borderRadius: 8,
            background: "var(--surface-2)",
            border: "2px solid var(--border)",
            cursor: "crosshair",
            zIndex: 20,
          }}
          title="Input — drop a wire here"
        >
          <div
            style={{
              position: "absolute",
              inset: 3,
              borderRadius: 5,
              background:
                wireDraft && wireDraft.fromWindowId !== w.id
                  ? "#10b981" // ready-to-receive while dragging
                  : "var(--text-muted)",
            }}
          />
        </div>
      )}
      {showOutput && (
        <div
          onPointerDown={onOutputPointerDown}
          className="absolute"
          style={{
            right: -8,
            top: "50%",
            transform: "translateY(-50%)",
            width: 16,
            height: 16,
            borderRadius: 8,
            background: "var(--surface-2)",
            border: "2px solid var(--accent)",
            cursor: "crosshair",
            zIndex: 20,
          }}
          title="Output — drag to connect"
        >
          <div
            style={{
              position: "absolute",
              inset: 3,
              borderRadius: 5,
              background: "var(--accent)",
            }}
          />
        </div>
      )}
    </>
  );
}
