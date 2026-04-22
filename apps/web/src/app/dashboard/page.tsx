"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import GridLayout, { type Layout } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import { AppShell } from "@/components/AppShell";
import { WIDGET_CATALOG, getWidgetDef, type WidgetDef } from "@/components/dashboard/widgets";

/**
 * Dashboard page — Phase 2.3. 12-column grid with drag/resize/swap
 * collision resolution via react-grid-layout.
 *
 * Widgets are a plugin registry (components/dashboard/widgets.tsx).
 * Layout persists to localStorage so everything survives refresh.
 *
 * Not yet implemented (future phases):
 *   - Multi-dashboard tabs (Trading / Research / Overnight)
 *   - Widget config modals (per spec 4.D)
 *   - Export/import layout JSON
 */

// Layout item stored in state + localStorage. Matches react-grid-layout's
// item shape, plus our `type` tag that drives which widget to render.
interface WidgetInstance {
  i: string;      // unique id (rgl convention)
  type: string;   // widget type slug (see WIDGET_CATALOG)
  x: number;
  y: number;
  w: number;
  h: number;
  config?: Record<string, unknown>;
}

interface DashboardState {
  widgets: WidgetInstance[];
  editMode: boolean;
  /** Once a template is picked (incl. blank) we stop showing the picker.
   * Otherwise picking "Start Blank" would show widgets=[] and the picker
   * keeps re-rendering because "length === 0" is still true. */
  hasStarted: boolean;
}

const STORAGE_KEY = "vibe-trade.dashboard.v1";

const TEMPLATES: Array<{ id: string; name: string; tagline: string; widgets: Array<Partial<WidgetInstance> & { type: string }> }> = [
  {
    id: "portfolio_manager",
    name: "Portfolio Manager",
    tagline: "Quote, indices, performance, watchlist + news",
    widgets: [
      { type: "stock_quote", x: 0, y: 0, w: 3, h: 3 },
      { type: "indices",     x: 3, y: 0, w: 4, h: 3 },
      { type: "performance", x: 7, y: 0, w: 5, h: 3 },
      { type: "watchlist",   x: 0, y: 3, w: 3, h: 5 },
      { type: "news",        x: 3, y: 3, w: 9, h: 5 },
    ],
  },
  {
    id: "news_focused",
    name: "News Focused",
    tagline: "Big news feed + quick market snapshot",
    widgets: [
      { type: "news",        x: 0, y: 0, w: 8, h: 8 },
      { type: "indices",     x: 8, y: 0, w: 4, h: 4 },
      { type: "watchlist",   x: 8, y: 4, w: 4, h: 4 },
    ],
  },
  {
    id: "trader",
    name: "Trader",
    tagline: "Quote up front, watchlist + news in reach",
    widgets: [
      { type: "stock_quote", x: 0, y: 0, w: 4, h: 4 },
      { type: "performance", x: 4, y: 0, w: 8, h: 4 },
      { type: "watchlist",   x: 0, y: 4, w: 3, h: 4 },
      { type: "indices",     x: 3, y: 4, w: 4, h: 4 },
      { type: "news",        x: 7, y: 4, w: 5, h: 4 },
    ],
  },
];

function loadDashboard(): DashboardState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.widgets)) return null;
    return parsed as DashboardState;
  } catch {
    return null;
  }
}

function saveDashboard(state: DashboardState) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* localStorage full or disabled — fail silently */
  }
}

function nextInstanceId(): string {
  return `w_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function DashboardPage() {
  const [state, setState] = useState<DashboardState>({ widgets: [], editMode: false, hasStarted: false });
  const [hydrated, setHydrated] = useState(false);
  const [showGallery, setShowGallery] = useState(false);
  const [gridWidth, setGridWidth] = useState(1200);

  // Hydrate from localStorage on mount (client-only)
  useEffect(() => {
    const loaded = loadDashboard();
    if (loaded) setState(loaded);
    setHydrated(true);
  }, []);

  // Persist on every state change (after hydration so we don't blow
  // away saved data with the initial empty state on first render)
  useEffect(() => {
    if (!hydrated) return;
    saveDashboard(state);
  }, [state, hydrated]);

  // Track grid width for responsive rgl sizing
  useEffect(() => {
    const update = () => {
      // Subtract a bit for scrollbar + any left chrome
      setGridWidth(Math.max(300, window.innerWidth - 16));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const applyTemplate = useCallback((templateId: string) => {
    if (templateId === "__blank__") {
      setState({ widgets: [], editMode: true, hasStarted: true });
      return;
    }
    const tpl = TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    const widgets: WidgetInstance[] = tpl.widgets.map((w) => {
      const def = getWidgetDef(w.type);
      return {
        i: nextInstanceId(),
        type: w.type,
        x: w.x ?? 0,
        y: w.y ?? 0,
        w: w.w ?? def?.defaultSize.w ?? 3,
        h: w.h ?? def?.defaultSize.h ?? 3,
        config: w.config ?? {},
      };
    });
    setState({ widgets, editMode: false, hasStarted: true });
  }, []);

  const onLayoutChange = useCallback((layout: Layout[]) => {
    setState((s) => ({
      ...s,
      widgets: s.widgets.map((w) => {
        const match = layout.find((l) => l.i === w.i);
        return match ? { ...w, x: match.x, y: match.y, w: match.w, h: match.h } : w;
      }),
    }));
  }, []);

  const addWidget = useCallback((def: WidgetDef) => {
    setState((s) => {
      // Find first empty row at the bottom
      const maxY = s.widgets.reduce((m, w) => Math.max(m, w.y + w.h), 0);
      const instance: WidgetInstance = {
        i: nextInstanceId(),
        type: def.type,
        x: 0,
        y: maxY,
        w: def.defaultSize.w,
        h: def.defaultSize.h,
        config: {},
      };
      return { ...s, widgets: [...s.widgets, instance], hasStarted: true };
    });
    setShowGallery(false);
  }, []);

  const removeWidget = useCallback((id: string) => {
    setState((s) => ({ ...s, widgets: s.widgets.filter((w) => w.i !== id) }));
  }, []);

  const resetDashboard = useCallback(() => {
    if (!confirm("Reset dashboard? This will clear all widgets and return to template picker.")) return;
    setState({ widgets: [], editMode: false, hasStarted: false });
  }, []);

  const toggleEditMode = useCallback(() => {
    setState((s) => ({ ...s, editMode: !s.editMode }));
  }, []);

  // The rgl layout derives from our widgets' (x,y,w,h) plus per-widget
  // min sizes from the registry.
  const rglLayout = useMemo<Layout[]>(() => {
    return state.widgets.map((w) => {
      const def = getWidgetDef(w.type);
      return {
        i: w.i,
        x: w.x,
        y: w.y,
        w: w.w,
        h: w.h,
        minW: def?.minSize.w ?? 2,
        minH: def?.minSize.h ?? 2,
      };
    });
  }, [state.widgets]);

  return (
    <AppShell>
      {/* Command-line header */}
      <div className="cmd-line shrink-0">
        <span style={{ color: "var(--accent)" }}>DASH</span>
        <span style={{ color: "var(--text-muted)" }}>|</span>
        <span className="flex-1" style={{ color: "var(--text-secondary)" }}>
          {state.widgets.length === 0
            ? "Pick a template or add widgets"
            : `${state.widgets.length} widget${state.widgets.length === 1 ? "" : "s"} · ${state.editMode ? "edit mode" : "locked"}`}
        </span>
        <button
          onClick={toggleEditMode}
          className="flex items-center gap-1 px-2 h-5 font-bold uppercase transition-colors"
          style={{
            color: state.editMode ? "#000000" : "var(--accent)",
            background: state.editMode ? "var(--accent)" : "transparent",
            border: "1px solid var(--accent)",
            fontSize: "10px",
          }}
          title="Toggle drag + resize"
        >
          {state.editMode ? "Edit" : "Lock"}
        </button>
        <button
          onClick={() => setShowGallery(true)}
          className="flex items-center gap-1 px-2 h-5 font-bold uppercase transition-colors hover:bg-[var(--surface-3)]"
          style={{
            color: "var(--text-secondary)",
            border: "1px solid var(--border)",
            fontSize: "10px",
          }}
        >
          + Add Widget
        </button>
        {state.widgets.length > 0 && (
          <button
            onClick={resetDashboard}
            className="flex items-center gap-1 px-2 h-5 font-bold uppercase transition-colors hover:bg-[var(--surface-3)]"
            style={{
              color: "var(--text-tertiary)",
              border: "1px solid var(--border)",
              fontSize: "10px",
            }}
          >
            Reset
          </button>
        )}
      </div>

      {/* Main area: hasn't-started -> picker, started+empty -> add-widget CTA, else -> grid */}
      <div className="flex-1 overflow-auto">
        {!hydrated ? (
          <div className="flex h-full items-center justify-center uppercase" style={{ color: "var(--text-muted)", fontSize: "10px" }}>
            Loading dashboard…
          </div>
        ) : !state.hasStarted ? (
          <TemplatePicker onPick={applyTemplate} />
        ) : state.widgets.length === 0 ? (
          <BlankDashboardPrompt onAdd={() => setShowGallery(true)} onReset={resetDashboard} />
        ) : (
          <GridLayout
            className="layout"
            layout={rglLayout}
            cols={12}
            rowHeight={48}
            width={gridWidth}
            margin={[2, 2]}
            containerPadding={[2, 2]}
            isDraggable={state.editMode}
            isResizable={state.editMode}
            draggableHandle=".widget-drag-handle"
            onLayoutChange={onLayoutChange}
            compactType="vertical"
            preventCollision={false}
          >
            {state.widgets.map((w) => {
              const def = getWidgetDef(w.type);
              if (!def) {
                return (
                  <div key={w.i}>
                    <UnknownWidget type={w.type} onRemove={() => removeWidget(w.i)} editMode={state.editMode} />
                  </div>
                );
              }
              const WidgetComponent = def.component;
              return (
                <div key={w.i}>
                  <WidgetFrame
                    def={def}
                    editMode={state.editMode}
                    onRemove={() => removeWidget(w.i)}
                  >
                    <WidgetComponent config={w.config ?? {}} />
                  </WidgetFrame>
                </div>
              );
            })}
          </GridLayout>
        )}
      </div>

      {/* Status bar */}
      <div
        className="shrink-0 flex items-center gap-3 px-2 h-5 uppercase"
        style={{
          background: "var(--surface-2)",
          borderTop: "1px solid var(--border)",
          fontSize: "9px",
          color: "var(--text-tertiary)",
        }}
      >
        <span>{state.widgets.length} widget{state.widgets.length === 1 ? "" : "s"}</span>
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span>Mode: {state.editMode ? "Editing" : "Locked"}</span>
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span>Auto-saved locally</span>
      </div>

      {/* Add-widget gallery modal */}
      {showGallery && (
        <WidgetGallery onPick={addWidget} onClose={() => setShowGallery(false)} />
      )}
    </AppShell>
  );
}

/* ─── Widget frame (title bar + controls) ──────────────────────────── */

function WidgetFrame({
  def,
  editMode,
  onRemove,
  children,
}: {
  def: WidgetDef;
  editMode: boolean;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  // The × button sits INSIDE .widget-drag-handle so clicking it used to
  // start a drag instead of firing onClick. Stop mousedown/pointerdown
  // propagation on the button so rgl's drag handler ignores it.
  const stopDrag = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      <div
        className={`widget-drag-handle flex items-center gap-1 h-5 shrink-0 px-2 ${editMode ? "cursor-move" : ""}`}
        style={{
          background: "var(--surface-2)",
          borderBottom: "1px solid var(--border)",
          borderLeft: `3px solid ${def.accent}`,
          fontSize: "9px",
        }}
      >
        <span className="font-bold uppercase tracking-wider truncate" style={{ color: "var(--text-secondary)" }}>
          {def.name}
        </span>
        <div className="flex-1" />
        {editMode && (
          <button
            onClick={(e) => { e.stopPropagation(); onRemove(); }}
            onMouseDown={stopDrag}
            onPointerDown={stopDrag}
            onTouchStart={stopDrag}
            className="flex h-4 w-4 items-center justify-center transition-colors hover:bg-[var(--down)] hover:text-white"
            style={{ color: "var(--text-tertiary)", fontSize: "14px", lineHeight: 1, cursor: "pointer" }}
            title="Remove widget"
            aria-label={`Remove ${def.name} widget`}
          >
            ×
          </button>
        )}
      </div>
      <div className="flex-1 overflow-hidden">{children}</div>
    </div>
  );
}

function UnknownWidget({ type, onRemove, editMode }: { type: string; onRemove: () => void; editMode: boolean }) {
  return (
    <div className="flex h-full w-full flex-col" style={{ background: "var(--surface)", border: "1px solid var(--down)" }}>
      <div
        className="widget-drag-handle flex items-center justify-between h-5 shrink-0 px-2"
        style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--down)", fontSize: "9px" }}
      >
        <span className="font-bold uppercase" style={{ color: "var(--down)" }}>Unknown: {type}</span>
        {editMode && (
          <button onClick={onRemove} style={{ color: "var(--down)", fontSize: "13px" }}>×</button>
        )}
      </div>
      <div className="flex flex-1 items-center justify-center p-2 text-center uppercase" style={{ color: "var(--text-tertiary)", fontSize: "9px" }}>
        Widget type <code>{type}</code> not in catalog
      </div>
    </div>
  );
}

/* ─── Blank dashboard prompt — shown after "Start Blank" picked ─────── */

function BlankDashboardPrompt({ onAdd, onReset }: { onAdd: () => void; onReset: () => void }) {
  return (
    <div className="flex h-full items-center justify-center px-8">
      <div className="flex flex-col items-center gap-3 text-center">
        <div
          className="font-bold uppercase tracking-wider"
          style={{ color: "var(--accent)", fontSize: "14px" }}
        >
          Blank Dashboard
        </div>
        <p style={{ color: "var(--text-tertiary)", fontSize: "11px", maxWidth: 320 }}>
          Click <strong>+ Add Widget</strong> in the command bar above to drop in your first panel,
          or pick a template to start from a preset layout.
        </p>
        <div className="flex items-center gap-2">
          <button
            onClick={onAdd}
            className="flex items-center gap-1 px-3 py-1.5 font-bold uppercase transition-colors"
            style={{
              background: "var(--accent)",
              color: "#000000",
              fontSize: "11px",
            }}
          >
            + Add Widget
          </button>
          <button
            onClick={onReset}
            className="flex items-center gap-1 px-3 py-1.5 font-bold uppercase transition-colors hover:bg-[var(--surface-2)]"
            style={{
              color: "var(--text-tertiary)",
              border: "1px solid var(--border)",
              fontSize: "11px",
            }}
          >
            Pick Template
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Template picker ──────────────────────────────────────────────── */

function TemplatePicker({ onPick }: { onPick: (id: string) => void }) {
  return (
    <div className="mx-auto max-w-5xl p-8">
      <div className="mb-6">
        <h1
          className="mb-1 font-bold uppercase tracking-wider"
          style={{ color: "var(--accent)", fontSize: "14px" }}
        >
          Pick a starting template
        </h1>
        <p style={{ color: "var(--text-tertiary)", fontSize: "11px" }}>
          Or start blank and add widgets one by one. Everything is draggable + resizable in edit mode.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
        {TEMPLATES.map((t) => (
          <button
            key={t.id}
            onClick={() => onPick(t.id)}
            className="group flex flex-col items-start p-3 text-left transition-colors hover:bg-[var(--surface-2)]"
            style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
          >
            <div className="mb-2 font-bold uppercase tracking-wider" style={{ color: "var(--accent)", fontSize: "11px" }}>
              {t.name}
            </div>
            <div className="mb-3" style={{ color: "var(--text-secondary)", fontSize: "10px" }}>
              {t.tagline}
            </div>
            <div className="flex flex-wrap gap-1">
              {t.widgets.map((w, i) => {
                const def = getWidgetDef(w.type);
                return (
                  <span
                    key={i}
                    className="px-1 py-0.5 uppercase"
                    style={{
                      background: "var(--surface-2)",
                      color: "var(--text-tertiary)",
                      fontSize: "8px",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    {def?.name ?? w.type}
                  </span>
                );
              })}
            </div>
          </button>
        ))}
        <button
          onClick={() => onPick("__blank__")}
          className="flex flex-col items-center justify-center p-3 text-center transition-colors hover:bg-[var(--surface-2)]"
          style={{
            background: "transparent",
            border: "1px dashed var(--border)",
            minHeight: "120px",
          }}
        >
          <div className="font-bold uppercase" style={{ color: "var(--text-tertiary)", fontSize: "11px" }}>
            Start Blank
          </div>
          <div className="mt-1" style={{ color: "var(--text-muted)", fontSize: "9px" }}>
            Empty canvas — add widgets manually
          </div>
        </button>
      </div>
    </div>
  );
}

/* ─── Widget gallery modal ─────────────────────────────────────────── */

function WidgetGallery({
  onPick,
  onClose,
}: {
  onPick: (def: WidgetDef) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [activeCat, setActiveCat] = useState<string | null>(null);

  const categories = Array.from(new Set(WIDGET_CATALOG.map((w) => w.category)));
  const filtered = WIDGET_CATALOG.filter((w) => {
    if (activeCat && w.category !== activeCat) return false;
    if (search.trim() && !(w.name + " " + w.description).toLowerCase().includes(search.trim().toLowerCase())) return false;
    return true;
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.7)" }}
      onClick={onClose}
    >
      <div
        className="flex flex-col"
        style={{
          background: "var(--surface)",
          border: "1px solid var(--accent)",
          width: "min(720px, 90vw)",
          maxHeight: "80vh",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center gap-2 px-3 h-7 shrink-0"
          style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--accent)" }}
        >
          <span className="font-bold uppercase" style={{ color: "var(--accent)", fontSize: "11px" }}>
            Add Widget
          </span>
          <span style={{ color: "var(--text-muted)" }}>|</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="SEARCH WIDGETS..."
            className="flex-1 bg-transparent uppercase outline-none"
            style={{ color: "var(--fg)", fontSize: "11px" }}
            autoFocus
          />
          <button
            onClick={onClose}
            className="uppercase font-bold px-2 h-5"
            style={{ color: "var(--text-tertiary)", fontSize: "10px", border: "1px solid var(--border)" }}
          >
            ✕ Close
          </button>
        </div>

        {/* Category pills */}
        <div className="flex items-center gap-1 px-3 py-1.5 shrink-0" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
          <button
            onClick={() => setActiveCat(null)}
            className="px-2 py-0.5 uppercase font-semibold"
            style={{
              color: activeCat === null ? "var(--accent)" : "var(--text-tertiary)",
              border: `1px solid ${activeCat === null ? "var(--accent)" : "var(--border)"}`,
              fontSize: "9px",
            }}
          >
            All
          </button>
          {categories.map((c) => (
            <button
              key={c}
              onClick={() => setActiveCat(activeCat === c ? null : c)}
              className="px-2 py-0.5 uppercase font-semibold"
              style={{
                color: activeCat === c ? "var(--accent)" : "var(--text-tertiary)",
                border: `1px solid ${activeCat === c ? "var(--accent)" : "var(--border)"}`,
                fontSize: "9px",
              }}
            >
              {c}
            </button>
          ))}
        </div>

        {/* Widget cards */}
        <div className="flex-1 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="p-8 text-center uppercase" style={{ color: "var(--text-tertiary)", fontSize: "10px" }}>
              No matching widgets
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {filtered.map((def) => (
                <button
                  key={def.type}
                  onClick={() => onPick(def)}
                  className="flex flex-col items-start p-3 text-left transition-colors hover:bg-[var(--surface-2)]"
                  style={{
                    background: "var(--surface)",
                    border: "1px solid var(--border)",
                    borderLeft: `3px solid ${def.accent}`,
                  }}
                >
                  <div className="flex items-baseline gap-2 w-full">
                    <span className="font-bold uppercase tracking-wider" style={{ color: "var(--accent)", fontSize: "11px" }}>
                      {def.name}
                    </span>
                    <span className="uppercase" style={{ color: "var(--text-muted)", fontSize: "9px" }}>
                      {def.category}
                    </span>
                    <span className="ml-auto tabular-nums" style={{ color: "var(--text-muted)", fontSize: "9px" }}>
                      {def.defaultSize.w}×{def.defaultSize.h}
                    </span>
                  </div>
                  <div className="mt-1" style={{ color: "var(--text-secondary)", fontSize: "10px" }}>
                    {def.description}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
