"use client";

import { useMemo, useCallback, useContext } from "react";
import { createPortal } from "react-dom";
import { Rnd } from "react-rnd";
import { useStore } from "@/store/useStore";
import { Chart } from "@/components/Chart";
import { NewsArticleWindow } from "./NewsArticleWindow";
import { SkillLauncherWindow } from "./SkillLauncherWindow";
import { WindowPorts } from "./WindowPorts";
import { SKILL_OUTPUT_COMPONENTS } from "@/components/BottomPanel";
import { setLiveCanvasPos, clearLiveCanvasPos } from "./liveCanvasPositions";
import { CanvasOverlayContext } from "./Canvas";
import { isCryptoSymbol, isSupportedKlineInterval } from "@/lib/cryptoStream";
import type { ChartWindow as ChartWindowType } from "@/types";

interface Props {
  window: ChartWindowType;
  focused: boolean;
  canvasBounds: { width: number; height: number };
  /** Current zoom factor of the Canvas world layer. Rnd needs this
   *  so its drag/resize math compensates for CSS transform scale —
   *  without it, moving the mouse 100px at 0.5× zoom would set the
   *  window's x to +200 instead of +100. */
  canvasScale?: number;
}

/**
 * Generic floating window on the Canvas.
 *
 * Despite the legacy name, this component renders any kind of Canvas
 * window — chart, news article, or future skill output. Kind-specific
 * bodies live in sibling files (NewsArticleWindow, etc.); this file
 * owns the shared chrome: drag, resize, close, expand, focus.
 *
 * Expand mode:
 *   Setting the store's `expandedWindowId` to this window's id renders
 *   it at Canvas-fill size (absolute-positioned over the dot grid,
 *   excluding the sidebars and any chrome above/below). Other windows
 *   stay mounted underneath but are hidden via z-index + opacity so
 *   their data stays live. Click the ⛶ icon again to collapse.
 */
export function ChartWindow({ window: w, focused, canvasBounds, canvasScale = 1 }: Props) {
  const kind = w.kind ?? "chart";
  const datasets = useStore((s) => s.datasets);
  const datasetChartData = useStore((s) => s.datasetChartData);
  const patternMatchesByDataset = useStore((s) => s.patternMatchesByDataset);
  const globalPatternMatches = useStore((s) => s.patternMatches);
  const patternMatches = w.datasetId && patternMatchesByDataset[w.datasetId]
    ? patternMatchesByDataset[w.datasetId]
    : (w.id === useStore.getState().focusedWindowId ? globalPatternMatches : []);
  const appMode = useStore((s) => s.appMode);
  const focusChartWindow = useStore((s) => s.focusChartWindow);
  const removeChartWindow = useStore((s) => s.removeChartWindow);
  const updateChartWindow = useStore((s) => s.updateChartWindow);
  const expandedWindowId = useStore((s) => s.expandedWindowId);
  const setExpandedWindowId = useStore((s) => s.setExpandedWindowId);

  const isExpanded = expandedWindowId === w.id;

  const ds = useMemo(
    () => (w.datasetId ? datasets.find((d) => d.id === w.datasetId) : undefined),
    [datasets, w.datasetId],
  );
  const data = useMemo(
    () => (w.datasetId ? datasetChartData[w.datasetId] || [] : []),
    [datasetChartData, w.datasetId],
  );

  // Drag + resize handlers split in two phases:
  //   - onDrag / onResize fire many times per second. They publish
  //     into the lightweight `liveCanvasPositions` pub/sub so the
  //     SVG wire overlay tracks the cursor live. Zustand is NOT
  //     touched here — otherwise every ChartWindow in the app would
  //     re-render on every frame and drag would stutter.
  //   - onDragStop / onResizeStop commit once to Zustand and clear
  //     the live entry so the overlay falls back to the committed
  //     position.

  const onDrag = useCallback(
    (_e: unknown, d: { x: number; y: number }) => {
      // Width/height don't change during drag — reuse the committed
      // values so the overlay draws from the right anchor.
      setLiveCanvasPos(w.id, {
        x: d.x,
        y: d.y,
        width: w.width,
        height: w.height,
      });
    },
    [w.id, w.width, w.height],
  );

  const onDragStop = useCallback(
    (_e: unknown, d: { x: number; y: number }) => {
      updateChartWindow(w.id, { x: d.x, y: d.y });
      clearLiveCanvasPos(w.id);
    },
    [updateChartWindow, w.id],
  );

  const onResize = useCallback(
    (
      _e: unknown,
      _dir: unknown,
      ref: HTMLElement,
      _delta: unknown,
      position: { x: number; y: number },
    ) => {
      setLiveCanvasPos(w.id, {
        x: position.x,
        y: position.y,
        width: ref.offsetWidth,
        height: ref.offsetHeight,
      });
    },
    [w.id],
  );

  const onResizeStop = useCallback(
    (
      _e: unknown,
      _dir: unknown,
      ref: HTMLElement,
      _delta: unknown,
      position: { x: number; y: number },
    ) => {
      updateChartWindow(w.id, {
        width: ref.offsetWidth,
        height: ref.offsetHeight,
        x: position.x,
        y: position.y,
      });
      clearLiveCanvasPos(w.id);
      globalThis.dispatchEvent(new Event("resize"));
    },
    [updateChartWindow, w.id],
  );

  const onFocus = useCallback(() => {
    if (!focused) focusChartWindow(w.id);
  }, [focused, focusChartWindow, w.id]);

  const onClose = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      // Closing an expanded window also collapses
      if (isExpanded) setExpandedWindowId(null);
      removeChartWindow(w.id);
    },
    [removeChartWindow, w.id, isExpanded, setExpandedWindowId],
  );

  const onToggleExpand = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      setExpandedWindowId(isExpanded ? null : w.id);
      // lightweight-charts / rgl content needs a resize event after
      // the container size changes. Fire on next tick.
      requestAnimationFrame(() => globalThis.dispatchEvent(new Event("resize")));
    },
    [isExpanded, setExpandedWindowId, w.id],
  );

  const effectiveWidth = w.width > 0 ? w.width : Math.max(600, canvasBounds.width * 0.8);
  const effectiveHeight = w.height > 0 ? w.height : Math.max(400, canvasBounds.height * 0.7);

  // Launcher title comes from the skill catalog so it reads the user's
  // selection ("Pattern Skill", "Strategy Skill") rather than the
  // generic "Window" fallback.
  const skills = useStore((s) => s.skills);
  const launcherSkill = kind === "skill_launcher"
    ? skills.find((s) => s.id === w.launcher?.skillId)
    : undefined;

  const title = w.title
    || (kind === "news" ? w.newsItem?.source ? `${w.newsItem.source} · ${w.newsItem.headline.slice(0, 60)}` : "News" : undefined)
    || (kind === "skill_launcher" ? (launcherSkill?.name ?? "Skill") : undefined)
    || ds?.metadata?.symbol
    || ds?.name
    || (kind === "chart" ? "Empty chart" : "Window");

  // Portal destination for the expanded state — a DOM node owned by
  // Canvas that sits OUTSIDE the transformed world div. Portalling
  // the window content here means the expanded window is not scaled
  // or translated by canvas zoom/pan; it truly fills the canvas
  // bounds regardless of the current viewport state.
  //
  // createPortal preserves React component identity — the Chart
  // component and its lightweight-charts instance keep running,
  // only the DOM parent changes. That's what makes this safe (no
  // remount crash).
  const overlayEl = useContext(CanvasOverlayContext);

  // Live feed status for the title-bar badge. Only charts can have
  // a feed; news + skill windows don't show the badge (undefined).
  //
  //   live     — symbol is crypto + interval is supported by Binance
  //              kline stream. The Chart component will open a WS
  //              and tick the last candle in real time.
  //   delayed  — symbol isn't routable to a free realtime source
  //              (stocks, indices, commodities). Data is from
  //              yfinance, typically 15-20 min delayed.
  //   null     — not a chart window.
  let liveStatus: "live" | "delayed" | null = null;
  if (kind === "chart") {
    const sym = ds?.metadata?.symbol ? String(ds.metadata.symbol) : "";
    const tf = ds?.metadata?.nativeTimeframe ? String(ds.metadata.nativeTimeframe) : "";
    if (sym && isCryptoSymbol(sym) && tf && isSupportedKlineInterval(tf)) {
      liveStatus = "live";
    } else if (sym) {
      liveStatus = "delayed";
    }
  }

  // The window chrome + body rendered identically in both modes —
  // only the wrapper differs (Rnd vs fixed-inset overlay).
  const windowBody = (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{
        background: "var(--surface)",
        border: `1px solid ${isExpanded ? "var(--accent)" : "var(--border)"}`,
        boxShadow: isExpanded
          ? "0 12px 40px rgba(0, 0, 0, 0.5)"
          : focused
            ? "0 6px 18px rgba(0, 0, 0, 0.30)"
            : "0 2px 8px rgba(0, 0, 0, 0.15)",
      }}
    >
      <WindowTitleBar
        title={title}
        focused={isExpanded ? true : focused}
        expanded={isExpanded}
        onClose={onClose}
        onToggleExpand={onToggleExpand}
        subtitle={kind === "chart" ? subtitleForChart(ds, data) : undefined}
        liveStatus={liveStatus}
      />
      <div className="flex-1 min-h-0 relative overflow-hidden">
        <WindowBody kind={kind} w={w} data={data} patternMatches={patternMatches} appMode={appMode} />
      </div>
    </div>
  );

  // Expanded path — portal through CanvasOverlayContext. Falls back
  // to the inline Rnd path if the overlay target isn't mounted yet
  // (shouldn't happen after initial render, but belt-and-suspenders).
  if (isExpanded && overlayEl) {
    return createPortal(
      <div
        className="pointer-events-auto absolute inset-0 flex"
        style={{ zIndex: 100 }}
      >
        {/* Backdrop — clicking anywhere outside the window collapses.
            The inset-2 container below captures clicks that land
            directly on the window. */}
        <div
          onClick={() => setExpandedWindowId(null)}
          className="absolute inset-0"
          style={{ background: "rgba(0,0,0,0.75)" }}
        />
        {/* Expanded window body. inset-2 leaves a 2px gap on each side
            so the amber focus border is visible. Filled-flex so the
            chart gets the full available height. */}
        <div
          className="absolute inset-2 flex flex-col"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {windowBody}
        </div>
      </div>,
      overlayEl,
    );
  }

  // Windowed path — the normal Rnd-wrapped floating window.
  // A thin `relative` wrapper anchors the input/output port handles
  // to the window's own coordinate space so they hang off the edges
  // at ±8px without being clipped by the body's overflow-hidden.
  const minLauncherW = 280;
  const minLauncherH = 160;
  const minW = kind === "skill_launcher" ? minLauncherW : 320;
  const minH = kind === "skill_launcher" ? minLauncherH : 220;
  return (
    <Rnd
      size={{ width: effectiveWidth, height: effectiveHeight }}
      position={{ x: w.x, y: w.y }}
      minWidth={minW}
      minHeight={minH}
      scale={canvasScale}
      dragHandleClassName="chart-window-drag-handle"
      onDrag={onDrag}
      onDragStop={onDragStop}
      onResize={onResize}
      onResizeStop={onResizeStop}
      onMouseDown={onFocus}
      style={{ zIndex: w.zIndex }}
      enableResizing={{
        top: true, right: true, bottom: true, left: true,
        topRight: true, bottomRight: true, bottomLeft: true, topLeft: true,
      }}
    >
      <div className="relative h-full w-full">
        {windowBody}
        <WindowPorts window={w} canvasScale={canvasScale ?? 1} />
      </div>
    </Rnd>
  );
}

/* ─── Title bar (shared between windowed + expanded) ──────────────── */

function WindowTitleBar({
  title,
  focused,
  expanded,
  subtitle,
  liveStatus,
  onClose,
  onToggleExpand,
}: {
  title: string;
  focused: boolean;
  expanded: boolean;
  subtitle?: string;
  /** Optional live-feed indicator — rendered as a green pulsing dot
   *  ("LIVE") when a realtime WebSocket is streaming ticks into this
   *  chart, or a muted "DELAYED" label when the asset has no free
   *  realtime source (stocks, indices, commodities).
   *  undefined → nothing shown (non-chart windows). */
  liveStatus?: "live" | "delayed" | null;
  onClose: (e: React.MouseEvent) => void;
  onToggleExpand: (e: React.MouseEvent) => void;
}) {
  return (
    <div
      className={`chart-window-drag-handle flex items-center gap-1.5 px-2 py-0.5 shrink-0 select-none ${expanded ? "" : "cursor-move"}`}
      style={{
        background: "var(--surface-2)",
        borderBottom: "1px solid var(--border)",
      }}
    >
      <div
        className="h-1.5 w-1.5 rounded-full shrink-0"
        style={{
          background: focused ? "var(--accent)" : "var(--text-muted)",
        }}
      />
      <span
        className="text-[10px] font-bold uppercase tracking-wider truncate"
        style={{ color: "var(--text-primary)" }}
      >
        {title}
      </span>
      {subtitle && (
        <span className="text-[8px] uppercase truncate" style={{ color: "var(--text-muted)" }}>
          {subtitle}
        </span>
      )}
      {liveStatus === "live" && (
        <span
          className="flex items-center gap-1 px-1 text-[8px] font-bold uppercase tracking-wider"
          style={{ color: "var(--up)" }}
          title="Real-time feed from Binance WebSocket"
        >
          <span
            className="h-1.5 w-1.5"
            style={{ background: "var(--up)", animation: "pulse 1s infinite" }}
          />
          Live
        </span>
      )}
      {liveStatus === "delayed" && (
        <span
          className="text-[8px] font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
          title="No free realtime feed for this asset. Showing yfinance data (typically 15-20 min delayed)."
        >
          Delayed
        </span>
      )}

      <div className="ml-auto flex items-center gap-0.5">
        {/* Expand / collapse */}
        <button
          onClick={onToggleExpand}
          onMouseDown={(e) => e.stopPropagation()}
          className="flex h-4 w-4 items-center justify-center transition-colors"
          style={{ color: expanded ? "var(--accent)" : "var(--text-muted)" }}
          title={expanded ? "Collapse" : "Expand to fullscreen"}
          onMouseEnter={(e) => { e.currentTarget.style.background = "var(--surface-3)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
        >
          {expanded ? (
            // Collapse icon: inward arrows
            <svg className="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 9h6m0 0v6m0-6L4 20M15 9L4 20M15 15h-6m0 0V9m0 6L20 4M9 15L20 4" />
            </svg>
          ) : (
            // Expand icon: outward arrows
            <svg className="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 4h6m-6 0v6m0-6l8 8m6 6h-6m6 0v-6m0 6l-8-8" />
            </svg>
          )}
        </button>
        {/* Close — hidden in expanded mode. When a window is blown up
            to fullscreen, the × sits close to the ⛶ collapse button
            and users routinely click it by accident thinking they're
            just closing the expanded view (not removing the node
            entirely). In expanded mode, close the overlay via the
            collapse button or by clicking the backdrop; actual node
            removal stays available in windowed mode. */}
        {!expanded && (
          <button
            onClick={onClose}
            onMouseDown={(e) => e.stopPropagation()}
            className="flex h-4 w-4 items-center justify-center transition-colors"
            style={{ color: "var(--text-muted)" }}
            title="Close"
            onMouseEnter={(e) => {
              e.currentTarget.style.background = "rgba(239, 68, 68, 0.18)";
              e.currentTarget.style.color = "#ef4444";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent";
              e.currentTarget.style.color = "var(--text-muted)";
            }}
          >
            <svg className="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

/* ─── Body router (chart / news / skill) ──────────────────────────── */

type Dataset = { id: string; name: string; metadata: Record<string, unknown> };
interface WindowBodyProps {
  kind: "chart" | "news" | "skill" | "skill_launcher";
  w: ChartWindowType;
  data: { time: string | number; open: number; high: number; low: number; close: number; volume?: number }[];
  patternMatches: Parameters<typeof Chart>[0]["patternMatches"];
  appMode: string;
}

function WindowBody({ kind, w, data, patternMatches, appMode }: WindowBodyProps) {
  if (kind === "news") {
    return w.newsItem ? <NewsArticleWindow item={w.newsItem} /> : <EmptyNewsState />;
  }
  if (kind === "skill") {
    const componentId = w.skillContent?.componentId;
    if (!componentId) return <SkillContentPlaceholder msg="No component configured" />;
    const Cmp = SKILL_OUTPUT_COMPONENTS[componentId];
    if (!Cmp) return <SkillContentPlaceholder msg={`Unknown component: ${componentId}`} />;
    // Skill output components read live state from Zustand directly —
    // they don't need props passed through. The optional props object
    // on skillContent is reserved for future-proofing (per-instance
    // config like "show only this symbol's matches").
    return (
      <div className="h-full w-full overflow-auto" style={{ background: "var(--bg)" }}>
        <Cmp />
      </div>
    );
  }
  if (kind === "skill_launcher") {
    return <SkillLauncherWindow window={w} />;
  }
  // Default: chart
  if (w.datasetId && data.length > 0) {
    return (
      <Chart
        data={data}
        patternMatches={appMode === "playground" ? [] : patternMatches}
        datasetId={w.datasetId}
      />
    );
  }
  return <EmptyChartState hasDatasetId={!!w.datasetId} />;
}

function subtitleForChart(
  ds: Dataset | undefined,
  data: { time: string | number; open: number; high: number; low: number; close: number; volume?: number }[],
): string | undefined {
  const parts: string[] = [];
  const tf = ds?.metadata?.chartTimeframe;
  if (typeof tf === "string") parts.push(tf);
  if (data.length > 0) parts.push(`${data.length} bars`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function EmptyChartState({ hasDatasetId }: { hasDatasetId: boolean }) {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center"
      style={{ background: "var(--bg)", color: "var(--text-muted)" }}
    >
      <svg
        className="h-8 w-8"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={1.5}
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M7 12l3-3 3 3 4-4" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 3v18h18" />
      </svg>
      <div className="text-[11px] font-bold uppercase tracking-wider">
        {hasDatasetId ? "Dataset not loaded" : "No data"}
      </div>
      <div className="text-[10px] max-w-[260px] leading-relaxed">
        {hasDatasetId
          ? "The dataset assigned to this chart isn't available in the current session."
          : "Ask the AI to fetch data, for example: \"load AAPL 1d last 2 years\". The data will appear here."}
      </div>
    </div>
  );
}

function EmptyNewsState() {
  return (
    <div
      className="flex h-full w-full items-center justify-center p-6 text-center uppercase"
      style={{ color: "var(--text-muted)", fontSize: "10px" }}
    >
      No article attached
    </div>
  );
}

function SkillContentPlaceholder({ msg }: { msg: string }) {
  return (
    <div
      className="flex h-full w-full items-center justify-center p-6 text-center uppercase"
      style={{ color: "var(--text-muted)", fontSize: "10px" }}
    >
      {msg}
    </div>
  );
}
