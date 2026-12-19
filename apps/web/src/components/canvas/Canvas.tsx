"use client";

import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useStore } from "@/store/useStore";
import { CanvasEdges } from "./CanvasEdges";

/**
 * Overlay target for the fullscreen-expand feature. ChartWindow
 * portals its expanded content into this DOM node so the content
 * escapes the transformed `world` div — meaning the expanded window
 * is never scaled/panned by the canvas transform, always truly
 * fullscreen over the canvas area.
 *
 * Value: a stable DOM node, or null before Canvas mounts.
 */
export const CanvasOverlayContext = createContext<HTMLDivElement | null>(null);

// react-rnd touches `document` at module load, so the ChartWindow must
// be client-only. next/dynamic with ssr:false is the recommended escape
// hatch in the current App-Router Next build.
const ChartWindow = dynamic(
  () => import("./ChartWindow").then((m) => m.ChartWindow),
  { ssr: false },
);

/**
 * Canvas — the freeform zoom/pan workspace that hosts N floating
 * windows (charts, news articles, skill outputs). Windows are nodes
 * on a graph; wires between them show data-flow provenance.
 *
 * Zoom / pan:
 *   Ctrl + wheel     → zoom at cursor (cursor stays pinned)
 *   Middle drag      → pan
 *   Right-click drag → pan (alternative)
 *   Space + drag     → pan (alternative, designer-tool convention)
 *   Toolbar buttons  → zoom in/out/fit/reset (bottom-left corner)
 *
 * The transform is applied to an inner "world" div. All windows +
 * wires live inside this world and use world coordinates; the
 * cursor-to-world math is handled here so windows' drag handlers
 * never have to think about zoom.
 */
export function Canvas() {
  const windows = useStore((s) => s.chartWindows);
  const focusedId = useStore((s) => s.focusedWindowId);
  const addChartWindow = useStore((s) => s.addChartWindow);
  const activeDataset = useStore((s) => s.activeDataset);

  const containerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  // Store the overlay DOM node in state so a mount update triggers
  // re-render — the Context value needs to be the actual element, not
  // the ref object.
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });

  // Zoom/pan state — kept in local state (not Zustand) because it's
  // per-viewport. Each Canvas instance on the page could have its
  // own transform (e.g. if we add a mini-map later).
  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);

  // Track container size so windows spawned with zero dimensions can
  // fill the canvas initially, and react-rnd's bounds="parent" has
  // meaningful limits.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setBounds({ width: rect.width, height: rect.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track whether the cursor is inside the canvas viewport. Keyboard
  // shortcuts (Ctrl+=/-/0) only fire when the cursor is here — so we
  // don't steal Ctrl+0 from the browser when the user is typing in a
  // chat input outside the canvas.
  const cursorInsideRef = useRef(false);

  // Space-to-pan + keyboard zoom shortcuts.
  useEffect(() => {
    const isTypingTarget = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    };
    const down = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.code === "Space" && !e.repeat) {
        setSpaceDown(true);
        e.preventDefault();
        return;
      }
      // Zoom shortcuts — only when cursor is inside the canvas so we
      // don't fight the rest of the app's Ctrl+0 semantics.
      if (!cursorInsideRef.current) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        zoomBy(1.2);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        zoomBy(1 / 1.2);
      } else if (e.key === "0") {
        e.preventDefault();
        resetView();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceDown(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Native non-passive wheel listener for pan + zoom. Attached here
  // (not as an onWheel prop) so preventDefault actually works —
  // otherwise Ctrl+wheel triggers browser zoom on Chrome/Edge.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheelNative = (e: WheelEvent) => {
      // Scope gate — if the wheel target is inside any floating
      // window (windowed Rnd OR portalled expanded-mode overlay),
      // the window handles the event (chart scrolls its time axis,
      // article body scrolls, list scrolls). We do nothing — no
      // preventDefault, no zoom.
      //
      // Two things identify "inside a window":
      //   1. .react-draggable ancestor → windowed Rnd wrapper
      //   2. Descendant of the overlay DOM node → expanded portal
      const targetEl = e.target as HTMLElement | null;
      if (targetEl) {
        if (targetEl.closest(".react-draggable")) return;
        if (overlayRef.current && overlayRef.current.contains(targetEl)) return;
      }

      // Empty canvas — zoom at cursor. preventDefault stops browser-
      // level page zoom (Ctrl+wheel) and page scroll.
      e.preventDefault();
      e.stopPropagation();

      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;

      setTransform((prev) => {
        // Normalise deltaY — trackpad wheel emits small values while
        // mouse wheel emits larger steps. Softer zoom factor for
        // smaller deltas keeps trackpad feeling smooth.
        const absDelta = Math.min(Math.abs(e.deltaY), 100);
        const stepFactor = 1 + absDelta * 0.003;  // roughly 1.01–1.3
        const delta = e.deltaY < 0 ? stepFactor : 1 / stepFactor;
        const nextScale = Math.max(0.25, Math.min(2.5, prev.scale * delta));
        const worldX = (cx - prev.x) / prev.scale;
        const worldY = (cy - prev.y) / prev.scale;
        return {
          x: cx - worldX * nextScale,
          y: cy - worldY * nextScale,
          scale: nextScale,
        };
      });
    };

    // passive: false is essential for preventDefault() to work.
    el.addEventListener("wheel", onWheelNative, { passive: false });

    // Track cursor-inside-canvas for keyboard shortcuts
    const onEnter = () => { cursorInsideRef.current = true; };
    const onLeave = () => { cursorInsideRef.current = false; };
    el.addEventListener("pointerenter", onEnter);
    el.addEventListener("pointerleave", onLeave);

    return () => {
      el.removeEventListener("wheel", onWheelNative);
      el.removeEventListener("pointerenter", onEnter);
      el.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  // Wheel handling — attached via a native non-passive listener below.
  //
  // Scope gate: we ONLY zoom when the wheel target is on the canvas
  // background. If the cursor is inside a window (chart, news article,
  // skill-output list), we let the window handle its own wheel:
  //
  //   Chart          → lightweight-charts scrolls the time axis
  //   News article   → article body scrolls vertically
  //   Skill output   → list / table scrolls
  //   Empty canvas   → zoom at cursor
  //
  // Critical: we must NOT preventDefault when the target is a window
  // descendant, or the browser default scroll + the chart's own
  // wheel handler both get suppressed. `closest(".react-draggable")`
  // reliably detects "inside a window" because Rnd wraps every
  // ChartWindow in that class.

  // Pan activation rules:
  //   Left-click on EMPTY canvas (not over a window) → pan
  //   Middle-click anywhere                          → pan
  //   Right-click drag anywhere                      → pan
  //   Space-hold + any-button drag                   → pan
  //
  // Windows' Rnd components attach their own pointerdown handlers and
  // call stopPropagation, so left-clicks on the title bar or window
  // body never reach this handler — they drag the window as before.
  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const isLeft = e.button === 0;
    const isMiddle = e.button === 1;
    const isRight = e.button === 2;

    // For a left-click, we only pan if the target is the canvas
    // background — NOT any window descendant (windowed or expanded).
    //
    //   .react-draggable ancestor          → windowed Rnd
    //   inside overlayRef.current          → expanded portal
    const targetEl = e.target as HTMLElement;
    const overWindow =
      targetEl.closest(".react-draggable") ||
      targetEl.closest(".chart-window-drag-handle") ||
      (overlayRef.current && overlayRef.current.contains(targetEl));

    const shouldPan =
      spaceDown ||
      isMiddle ||
      isRight ||
      (isLeft && !overWindow);

    if (!shouldPan) return;

    e.preventDefault();
    setIsPanning(true);
    const startX = e.clientX;
    const startY = e.clientY;
    const startT = { ...transform };

    const onMove = (ev: PointerEvent) => {
      setTransform({
        x: startT.x + (ev.clientX - startX),
        y: startT.y + (ev.clientY - startY),
        scale: startT.scale,
      });
    };
    const onUp = () => {
      setIsPanning(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [spaceDown, transform]);

  // Suppress the context menu when panning with right-click
  const onContextMenu = useCallback((e: React.MouseEvent) => {
    if (spaceDown || isPanning) e.preventDefault();
  }, [spaceDown, isPanning]);

  const zoomBy = useCallback((factor: number) => {
    setTransform((prev) => {
      const nextScale = Math.max(0.25, Math.min(2.5, prev.scale * factor));
      // Zoom around the viewport center
      const cx = bounds.width / 2;
      const cy = bounds.height / 2;
      const worldX = (cx - prev.x) / prev.scale;
      const worldY = (cy - prev.y) / prev.scale;
      return { x: cx - worldX * nextScale, y: cy - worldY * nextScale, scale: nextScale };
    });
  }, [bounds.width, bounds.height]);

  const resetView = useCallback(() => {
    setTransform({ x: 0, y: 0, scale: 1 });
  }, []);

  // Fit all windows into the viewport
  const fitToContent = useCallback(() => {
    if (windows.length === 0) return resetView();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const w of windows) {
      minX = Math.min(minX, w.x);
      minY = Math.min(minY, w.y);
      maxX = Math.max(maxX, w.x + w.width);
      maxY = Math.max(maxY, w.y + w.height);
    }
    const pad = 40;
    const contentW = maxX - minX + pad * 2;
    const contentH = maxY - minY + pad * 2;
    const scaleX = bounds.width / contentW;
    const scaleY = bounds.height / contentH;
    const scale = Math.max(0.25, Math.min(1.5, Math.min(scaleX, scaleY)));
    const x = -minX * scale + pad * scale + (bounds.width - contentW * scale) / 2;
    const y = -minY * scale + pad * scale + (bounds.height - contentH * scale) / 2;
    setTransform({ x, y, scale });
  }, [windows, bounds.width, bounds.height, resetView]);

  // One-shot: if there's data loaded but no chart window (e.g. the
  // conversation was hydrated mid-session before windows existed),
  // spawn one so the user sees the chart instead of a blank canvas.
  useEffect(() => {
    if (windows.length === 0 && activeDataset) {
      addChartWindow(activeDataset);
    }
  }, [windows.length, activeDataset, addChartWindow]);

  const hasWindows = windows.length > 0;

  // Pan cursor: grab hints the empty canvas as draggable. Grabbing
  // while an actual pan is in flight. Windows override with their own
  // cursors (cursor-move on title bars, pointer on buttons) — the
  // browser picks the innermost element's cursor, so our "grab"
  // default only shows over the grid background.
  const cursor = isPanning ? "grabbing" : spaceDown ? "grab" : "grab";

  // Background grid size scales with zoom so dots feel consistent.
  const gridSize = 24 * transform.scale;
  // Offset the grid background with the transform so dots appear to pan.
  const gridBgPos = `${transform.x}px ${transform.y}px`;

  return (
    <CanvasOverlayContext.Provider value={overlayEl}>
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden"
        style={{
          background: "var(--bg)",
          backgroundImage: "radial-gradient(circle, var(--border) 1px, transparent 1px)",
          backgroundSize: `${gridSize}px ${gridSize}px`,
          backgroundPosition: gridBgPos,
          cursor,
        }}
        onPointerDown={onPointerDown}
        onContextMenu={onContextMenu}
      >
        {!hasWindows && <CanvasEmptyState />}

        {/* World — holds all windows + wires in canvas coordinates. The
            transform is applied here; everything inside is zoom-aware.
            `data-canvas-world` marks this element so port components
            can back-compute cursor coords in world space.
            `onDragOver` + `onDrop` accept skills dragged from the
            LeftSidebar dropdown and spawn them at the drop location. */}
        <div
          data-canvas-world
          className="absolute inset-0"
          onDragOver={(e) => {
            // Accept drops of `application/x-skill-id`. `onDragOver`
            // must preventDefault to signal a valid drop target,
            // otherwise onDrop never fires.
            if (Array.from(e.dataTransfer.types).includes("application/x-skill-id")) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }
          }}
          onDrop={(e) => {
            const skillId = e.dataTransfer.getData("application/x-skill-id");
            if (!skillId) return;
            e.preventDefault();
            // Back-compute world coords: the world div currently has
            // `translate(tx, ty) scale(scale)` applied, so invert it.
            const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
            const worldX = (e.clientX - rect.left) / transform.scale;
            const worldY = (e.clientY - rect.top) / transform.scale;
            useStore.getState().addSkillLauncherWindow({
              skillId,
              x: Math.max(0, worldX - 140),  // center the 280px node on cursor
              y: Math.max(0, worldY - 80),
            });
          }}
          style={{
            transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
            transformOrigin: "0 0",
          }}
        >
          {hasWindows && <CanvasEdges windows={windows} />}

          {hasWindows &&
            windows.map((w) => (
              <ChartWindow
                key={w.id}
                window={w}
                focused={w.id === focusedId}
                canvasBounds={bounds}
                canvasScale={transform.scale}
              />
            ))}
        </div>

        {/* Zoom toolbar — bottom-left corner, screen-space (NOT inside
            the transformed world) so it stays fixed size. */}
        {hasWindows && (
          <ZoomToolbar
            scale={transform.scale}
            onZoomIn={() => zoomBy(1.2)}
            onZoomOut={() => zoomBy(1 / 1.2)}
            onFit={fitToContent}
            onReset={resetView}
          />
        )}

        {/* Overlay target for expanded windows. Position absolute
            inset-0 so it fills the canvas bounds (not the whole
            viewport). Sits above the world at zIndex 100, below the
            toolbar at zIndex 20... wait — above everything so the
            expanded window covers the toolbar too. NOT inside the
            world div, so the canvas transform does NOT affect it —
            the expanded window is truly fullscreen within the
            canvas area regardless of zoom/pan.
            Empty + pointer-events-none by default; ChartWindow
            portals into it when a window is expanded. */}
        <div
          ref={(el) => {
            overlayRef.current = el;
            setOverlayEl(el);
          }}
          className="absolute inset-0 pointer-events-none"
          style={{ zIndex: 100 }}
        />
      </div>
    </CanvasOverlayContext.Provider>
  );
}

/* ─── Zoom toolbar ─────────────────────────────────────────────── */

interface ZoomToolbarProps {
  scale: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onReset: () => void;
}

function ZoomToolbar({ scale, onZoomIn, onZoomOut, onFit, onReset }: ZoomToolbarProps) {
  return (
    <div
      className="absolute bottom-2 left-2 z-20 flex items-center gap-0.5 font-mono"
      style={{
        background: "var(--surface-2)",
        border: "1px solid var(--border)",
        fontSize: "10px",
      }}
    >
      <ZoomBtn onClick={onZoomOut} title="Zoom out (Ctrl + wheel down)">−</ZoomBtn>
      <button
        onClick={onReset}
        className="flex h-6 min-w-[48px] items-center justify-center px-2 font-bold uppercase tabular-nums transition-colors hover:bg-[var(--surface-3)]"
        style={{ color: "var(--accent)", fontSize: "10px" }}
        title="Reset zoom (100%)"
      >
        {Math.round(scale * 100)}%
      </button>
      <ZoomBtn onClick={onZoomIn} title="Zoom in (Ctrl + wheel up)">+</ZoomBtn>
      <span style={{ width: "1px", height: "16px", background: "var(--border)", margin: "0 4px" }} />
      <ZoomBtn onClick={onFit} title="Fit all windows">⤢</ZoomBtn>
      <span
        className="px-2 uppercase tracking-wider"
        style={{ color: "var(--text-muted)", fontSize: "8px" }}
      >
        Scroll zoom · L-click drag pans · Ctrl+0 reset
      </span>
    </div>
  );
}

function ZoomBtn({ onClick, title, children }: { onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className="flex h-6 w-6 items-center justify-center font-bold transition-colors hover:bg-[var(--surface-3)]"
      style={{ color: "var(--text-secondary)", fontSize: "12px" }}
      title={title}
    >
      {children}
    </button>
  );
}

function CanvasEmptyState() {
  return (
    <div
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-8 text-center pointer-events-none"
      style={{ color: "var(--text-muted)" }}
    >
      <svg
        className="h-10 w-10"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={1.4}
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M7 12l3-3 3 3 4-4" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 3v18h18" />
      </svg>
      <div className="text-[12px] font-bold uppercase tracking-wider">
        Empty canvas
      </div>
      <div className="max-w-[360px] text-[10px] leading-relaxed">
        Ask the AI in the chat to fetch data — a chart window opens here for
        each fetch. Drag the title bar to move a window, resize from any
        corner, × to close, ⛶ to expand. Scroll to zoom; left-click drag
        on the empty canvas to pan.
      </div>
    </div>
  );
}
