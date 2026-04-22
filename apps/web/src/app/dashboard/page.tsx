"use client";

import { useState } from "react";
import { TopBar } from "@/components/TopBar";

/**
 * Dashboard page — customisable 12-column widget grid.
 *
 * Phase 2.1 (this file): skeleton UI. Shows the template picker,
 * the empty-state grid, the command-line header, and mock widget
 * frames so the visual language is reviewable before wiring the
 * drag-resize engine.
 *
 * Phase 2.3 (next): real grid engine (12-col, draggable, resizable
 * with react-grid-layout or custom), 3-5 starter widgets hooked to
 * live data, persistence to localStorage, widget gallery modal.
 *
 * Spec reference: DASHBOARD_SPEC.md
 *   - 12-column grid, per-widget minimum sizes
 *   - Collision resolution (swap, slide, reject)
 *   - Widget frame with title / refresh / config / close
 *   - 6 starter templates
 *   - 30+ widget catalog grouped by category
 *   - Persistence (one JSON blob per user)
 */

// Templates from the spec — section 6. Each is a preset layout the
// user can pick as their starting point.
const TEMPLATES: Array<{ id: string; name: string; tagline: string; widgets: string[] }> = [
  {
    id: "portfolio_manager",
    name: "Portfolio Manager",
    tagline: "Holdings, performance, risk, watchlist",
    widgets: ["Indices", "Performance", "Risk Metrics", "Portfolio Summary", "Watchlist", "News", "Economic Calendar"],
  },
  {
    id: "hedge_fund",
    name: "Hedge Fund",
    tagline: "Sector heatmap, screener, risk, macro",
    widgets: ["Sector Heatmap", "Screener", "Risk Metrics", "Performance", "Econ Calendar", "News"],
  },
  {
    id: "crypto_trader",
    name: "Crypto Trader",
    tagline: "Prices, quick trade, sentiment, movers",
    widgets: ["Crypto", "Top Movers", "Quick Trade", "Watchlist", "Market Sentiment", "News"],
  },
  {
    id: "equity_trader",
    name: "Equity Trader",
    tagline: "Indices, forex, commodities, screener, movers",
    widgets: ["Indices", "Forex", "Commodities", "Stock Quote", "Screener", "Top Movers", "News"],
  },
  {
    id: "macro_economist",
    name: "Macro Economist",
    tagline: "Economic calendar, indices, commodities, news",
    widgets: ["Economic Calendar", "Indices", "Commodities", "Performance", "News", "Risk Metrics"],
  },
  {
    id: "geopolitics",
    name: "Geopolitics Analyst",
    tagline: "News-heavy with sentiment + macro context",
    widgets: ["News", "Market Sentiment", "Economic Calendar", "Screener", "Indices"],
  },
];

// Mock widgets to render when a template is chosen (Phase 2.1 only —
// real data in Phase 2.3).
interface MockWidget {
  title: string;
  category: string;
  accent: string;
  span: string;  // tailwind col-span + row-span shorthand
}

const TEMPLATE_WIDGETS: Record<string, MockWidget[]> = {
  portfolio_manager: [
    { title: "Indices",           category: "markets",    accent: "var(--accent)",  span: "col-span-4 row-span-2" },
    { title: "Performance",       category: "portfolio",  accent: "var(--up)",      span: "col-span-4 row-span-2" },
    { title: "Risk Metrics",      category: "risk",       accent: "var(--down)",    span: "col-span-4 row-span-2" },
    { title: "Portfolio Summary", category: "portfolio",  accent: "var(--up)",      span: "col-span-6 row-span-3" },
    { title: "Watchlist",         category: "markets",    accent: "var(--accent)",  span: "col-span-6 row-span-3" },
    { title: "News",              category: "news",       accent: "var(--info)",    span: "col-span-8 row-span-2" },
    { title: "Economic Calendar", category: "news",       accent: "var(--info)",    span: "col-span-4 row-span-2" },
  ],
  hedge_fund: [
    { title: "Sector Heatmap",    category: "markets",    accent: "var(--accent)",  span: "col-span-8 row-span-3" },
    { title: "Screener",          category: "markets",    accent: "var(--accent)",  span: "col-span-4 row-span-3" },
    { title: "Risk Metrics",      category: "risk",       accent: "var(--down)",    span: "col-span-4 row-span-2" },
    { title: "Performance",       category: "portfolio",  accent: "var(--up)",      span: "col-span-4 row-span-2" },
    { title: "Econ Calendar",     category: "news",       accent: "var(--info)",    span: "col-span-4 row-span-2" },
    { title: "News",              category: "news",       accent: "var(--info)",    span: "col-span-12 row-span-2" },
  ],
  crypto_trader: [
    { title: "Crypto",            category: "markets",    accent: "var(--accent)",  span: "col-span-6 row-span-2" },
    { title: "Top Movers",        category: "markets",    accent: "var(--accent)",  span: "col-span-6 row-span-2" },
    { title: "Quick Trade",       category: "portfolio",  accent: "var(--up)",      span: "col-span-4 row-span-3" },
    { title: "Watchlist",         category: "markets",    accent: "var(--accent)",  span: "col-span-8 row-span-3" },
    { title: "Market Sentiment",  category: "news",       accent: "var(--info)",    span: "col-span-6 row-span-2" },
    { title: "News",              category: "news",       accent: "var(--info)",    span: "col-span-6 row-span-2" },
  ],
  equity_trader: [
    { title: "Indices",           category: "markets",    accent: "var(--accent)",  span: "col-span-4 row-span-2" },
    { title: "Forex",             category: "markets",    accent: "var(--accent)",  span: "col-span-4 row-span-2" },
    { title: "Commodities",       category: "markets",    accent: "var(--accent)",  span: "col-span-4 row-span-2" },
    { title: "Stock Quote",       category: "markets",    accent: "var(--accent)",  span: "col-span-6 row-span-3" },
    { title: "Screener",          category: "markets",    accent: "var(--accent)",  span: "col-span-6 row-span-3" },
    { title: "Top Movers",        category: "markets",    accent: "var(--accent)",  span: "col-span-6 row-span-2" },
    { title: "News",              category: "news",       accent: "var(--info)",    span: "col-span-6 row-span-2" },
  ],
  macro_economist: [
    { title: "Economic Calendar", category: "news",       accent: "var(--info)",    span: "col-span-6 row-span-3" },
    { title: "Indices",           category: "markets",    accent: "var(--accent)",  span: "col-span-3 row-span-2" },
    { title: "Commodities",       category: "markets",    accent: "var(--accent)",  span: "col-span-3 row-span-2" },
    { title: "Risk Metrics",      category: "risk",       accent: "var(--down)",    span: "col-span-6 row-span-2" },
    { title: "Performance",       category: "portfolio",  accent: "var(--up)",      span: "col-span-6 row-span-2" },
    { title: "News",              category: "news",       accent: "var(--info)",    span: "col-span-12 row-span-2" },
  ],
  geopolitics: [
    { title: "News",              category: "news",       accent: "var(--info)",    span: "col-span-8 row-span-4" },
    { title: "Market Sentiment",  category: "news",       accent: "var(--info)",    span: "col-span-4 row-span-2" },
    { title: "Economic Calendar", category: "news",       accent: "var(--info)",    span: "col-span-4 row-span-2" },
    { title: "Screener",          category: "markets",    accent: "var(--accent)",  span: "col-span-6 row-span-2" },
    { title: "Indices",           category: "markets",    accent: "var(--accent)",  span: "col-span-6 row-span-2" },
  ],
};

export default function DashboardPage() {
  const [activeTemplate, setActiveTemplate] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);

  const widgets = activeTemplate ? TEMPLATE_WIDGETS[activeTemplate] || [] : [];

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden" style={{ background: "var(--bg)" }}>
      <TopBar />

      {/* Command-line header */}
      <div className="cmd-line shrink-0">
        <span style={{ color: "var(--accent)" }}>DASH</span>
        <span style={{ color: "var(--text-muted)" }}>|</span>
        <span className="flex-1" style={{ color: "var(--text-secondary)" }}>
          {activeTemplate
            ? `Template: ${TEMPLATES.find((t) => t.id === activeTemplate)?.name ?? activeTemplate}`
            : "Pick a template or start blank"}
        </span>
        {activeTemplate && (
          <>
            <button
              onClick={() => setEditMode((v) => !v)}
              className="flex items-center gap-1 px-2 h-5 font-bold uppercase transition-colors"
              style={{
                color: editMode ? "#000000" : "var(--accent)",
                background: editMode ? "var(--accent)" : "transparent",
                border: "1px solid var(--accent)",
                fontSize: "10px",
              }}
            >
              {editMode ? "Edit Mode" : "Lock"}
            </button>
            <button
              className="flex items-center gap-1 px-2 h-5 font-bold uppercase transition-colors hover:bg-[var(--surface-3)]"
              style={{
                color: "var(--text-secondary)",
                border: "1px solid var(--border)",
                fontSize: "10px",
              }}
              title="Add a widget — wired in Phase 2.3"
            >
              + Add Widget
            </button>
            <button
              onClick={() => setActiveTemplate(null)}
              className="flex items-center gap-1 px-2 h-5 font-bold uppercase transition-colors hover:bg-[var(--surface-3)]"
              style={{
                color: "var(--text-tertiary)",
                border: "1px solid var(--border)",
                fontSize: "10px",
              }}
            >
              Reset Layout
            </button>
          </>
        )}
      </div>

      {/* Main area: template picker (empty state) or grid (with template) */}
      <div className="flex-1 overflow-auto">
        {!activeTemplate ? (
          <TemplatePicker onPick={setActiveTemplate} />
        ) : (
          <WidgetGrid widgets={widgets} editMode={editMode} />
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
        <span>{widgets.length} widget{widgets.length === 1 ? "" : "s"}</span>
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span>Mode: {editMode ? "Editing" : "Locked"}</span>
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span style={{ color: "var(--alert)" }}>Placeholder — Phase 2.3 wires live data + drag/resize</span>
      </div>
    </div>
  );
}

/* ─── Template picker ────────────────────────────────────────────── */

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
          Six curated layouts for different roles. You can rearrange, resize, add, and remove widgets after selecting.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
        {TEMPLATES.map((t) => (
          <button
            key={t.id}
            onClick={() => onPick(t.id)}
            className="group flex flex-col items-start p-3 text-left transition-colors hover:bg-[var(--surface-2)]"
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
            }}
          >
            <div
              className="mb-2 font-bold uppercase tracking-wider"
              style={{ color: "var(--accent)", fontSize: "11px" }}
            >
              {t.name}
            </div>
            <div className="mb-3" style={{ color: "var(--text-secondary)", fontSize: "10px" }}>
              {t.tagline}
            </div>
            <div className="flex flex-wrap gap-1">
              {t.widgets.map((w) => (
                <span
                  key={w}
                  className="px-1 py-0.5 uppercase"
                  style={{
                    background: "var(--surface-2)",
                    color: "var(--text-tertiary)",
                    fontSize: "8px",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {w}
                </span>
              ))}
            </div>
          </button>
        ))}
        {/* Start blank */}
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

/* ─── Widget grid (mock) ─────────────────────────────────────────── */

function WidgetGrid({ widgets, editMode }: { widgets: MockWidget[]; editMode: boolean }) {
  if (widgets.length === 0) {
    return (
      <div
        className="flex h-full items-center justify-center p-8 text-center uppercase"
        style={{ color: "var(--text-tertiary)", fontSize: "10px" }}
      >
        Empty canvas — click "+ Add Widget" to start
      </div>
    );
  }

  return (
    <div className="grid grid-cols-12 gap-[2px] p-[2px]" style={{ gridAutoRows: "64px" }}>
      {widgets.map((w, i) => (
        <WidgetFrame key={`${w.title}-${i}`} widget={w} editMode={editMode} />
      ))}
    </div>
  );
}

function WidgetFrame({ widget, editMode }: { widget: MockWidget; editMode: boolean }) {
  return (
    <div
      className={`flex flex-col ${widget.span}`}
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      {/* Title bar with accent stripe on the left */}
      <div
        className="flex items-center gap-1 h-5 shrink-0 px-2"
        style={{
          background: "var(--surface-2)",
          borderBottom: "1px solid var(--border)",
          borderLeft: `3px solid ${widget.accent}`,
          fontSize: "9px",
        }}
      >
        <span className="font-bold uppercase tracking-wider truncate" style={{ color: "var(--text-secondary)" }}>
          {widget.title}
        </span>
        <div className="flex-1" />
        {/* Widget controls — only enabled in edit mode */}
        <span
          className="cursor-pointer"
          style={{ color: editMode ? "var(--text-tertiary)" : "var(--text-muted)", fontSize: "10px" }}
          title="Refresh"
        >
          ⟳
        </span>
        <span
          className="cursor-pointer"
          style={{ color: editMode ? "var(--text-tertiary)" : "var(--text-muted)", fontSize: "10px" }}
          title="Config"
        >
          ⚙
        </span>
        {editMode && (
          <span
            className="cursor-pointer"
            style={{ color: "var(--down)", fontSize: "12px", lineHeight: 1 }}
            title="Remove"
          >
            ×
          </span>
        )}
      </div>

      {/* Mock content — placeholder dots pattern until Phase 2.3 wires real widgets */}
      <div className="flex flex-1 items-center justify-center p-3">
        <span className="uppercase tracking-widest" style={{ color: "var(--text-muted)", fontSize: "9px" }}>
          {widget.title}
        </span>
      </div>
    </div>
  );
}
