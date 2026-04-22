"use client";

/**
 * Dashboard widget registry + implementations.
 *
 * Each widget is a plugin: it declares its type slug, human name,
 * category, default size, minimum size, and a React component that
 * renders its content. The dashboard page looks up the renderer by
 * type slug when rendering cells.
 *
 * Adding a new widget:
 *   1. Add a component function below
 *   2. Register it in WIDGET_CATALOG
 *   3. It appears in the Add-Widget gallery automatically
 */

import { useEffect, useMemo, useState } from "react";
import { useStore } from "@/store/useStore";
import { fetchNews, type NewsItem } from "@/lib/api";

/* ─── Types ─────────────────────────────────────────────────────────── */

export interface WidgetDef {
  type: string;                                   // unique slug
  name: string;                                   // display name
  category: "markets" | "portfolio" | "news" | "risk" | "utility";
  description: string;
  /** Default size (cols, rows) when added from gallery */
  defaultSize: { w: number; h: number };
  /** Minimum size user can't resize below */
  minSize: { w: number; h: number };
  /** Accent stripe color (CSS var ref) */
  accent: string;
  /** Renderer — receives the widget's stored config dict */
  component: React.ComponentType<{ config: Record<string, unknown> }>;
}

/* ─── Shared helpers ────────────────────────────────────────────────── */

function WidgetShell({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full w-full flex-col overflow-hidden">{children}</div>;
}

function Loading() {
  return (
    <div
      className="flex h-full items-center justify-center uppercase tracking-widest"
      style={{ color: "var(--text-muted)", fontSize: "9px" }}
    >
      Loading…
    </div>
  );
}

function ErrorMsg({ msg }: { msg: string }) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-1 px-3 text-center"
      style={{ color: "var(--down)", fontSize: "10px" }}
    >
      <span className="font-bold uppercase">Error</span>
      <span style={{ color: "var(--text-tertiary)", fontSize: "9px" }}>{msg}</span>
    </div>
  );
}

function EmptyMsg({ msg }: { msg: string }) {
  return (
    <div
      className="flex h-full items-center justify-center px-3 text-center uppercase"
      style={{ color: "var(--text-tertiary)", fontSize: "9px" }}
    >
      {msg}
    </div>
  );
}

/* ─── 1. Stock Quote — reads active dataset from store ─────────────── */

function StockQuoteWidget() {
  const datasets = useStore((s) => s.datasets);
  const activeDatasetId = useStore((s) => s.activeDataset);
  const datasetChartData = useStore((s) => s.datasetChartData);

  const ds = datasets.find((d) => d.id === activeDatasetId);
  const bars = (activeDatasetId && datasetChartData[activeDatasetId]) || [];
  const lastBar = bars[bars.length - 1];
  const prevBar = bars[bars.length - 2];

  if (!ds || !lastBar) {
    return (
      <WidgetShell>
        <EmptyMsg msg="Load a dataset on the Canvas first" />
      </WidgetShell>
    );
  }

  const change = prevBar ? lastBar.close - prevBar.close : 0;
  const changePct = prevBar && prevBar.close ? (change / prevBar.close) * 100 : 0;
  const up = change >= 0;

  return (
    <WidgetShell>
      <div className="flex flex-1 flex-col justify-center px-3 py-2">
        <div className="flex items-baseline gap-2">
          <span className="font-bold uppercase" style={{ color: "var(--accent)", fontSize: "11px" }}>
            {ds.metadata?.symbol || ds.name}
          </span>
          <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>
            {bars.length} bars
          </span>
        </div>
        <div
          className="mt-1 font-bold tabular-nums"
          style={{ color: "var(--text-primary)", fontSize: "24px" }}
        >
          {lastBar.close.toFixed(2)}
        </div>
        <div className="mt-1 flex items-center gap-2 tabular-nums" style={{ fontSize: "11px" }}>
          <span style={{ color: up ? "var(--up)" : "var(--down)" }}>
            {up ? "▲" : "▼"} {Math.abs(change).toFixed(2)}
          </span>
          <span style={{ color: up ? "var(--up)" : "var(--down)" }}>
            {up ? "+" : ""}{changePct.toFixed(2)}%
          </span>
        </div>
        <div
          className="mt-2 grid grid-cols-4 gap-2 tabular-nums"
          style={{ fontSize: "9px" }}
        >
          <div>
            <div style={{ color: "var(--text-muted)" }} className="uppercase">Open</div>
            <div style={{ color: "var(--text-secondary)" }}>{lastBar.open.toFixed(2)}</div>
          </div>
          <div>
            <div style={{ color: "var(--text-muted)" }} className="uppercase">High</div>
            <div style={{ color: "var(--text-secondary)" }}>{lastBar.high.toFixed(2)}</div>
          </div>
          <div>
            <div style={{ color: "var(--text-muted)" }} className="uppercase">Low</div>
            <div style={{ color: "var(--text-secondary)" }}>{lastBar.low.toFixed(2)}</div>
          </div>
          <div>
            <div style={{ color: "var(--text-muted)" }} className="uppercase">Vol</div>
            <div style={{ color: "var(--text-secondary)" }}>
              {lastBar.volume ? (lastBar.volume / 1e6).toFixed(2) + "M" : "—"}
            </div>
          </div>
        </div>
      </div>
    </WidgetShell>
  );
}

/* ─── 2. Watchlist — per-user, localStorage persisted ──────────────── */

const WATCHLIST_KEY = "vibe-trade.watchlist.v1";

function WatchlistWidget() {
  const [symbols, setSymbols] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = window.localStorage.getItem(WATCHLIST_KEY);
      return raw ? JSON.parse(raw) : ["AAPL", "MSFT", "NVDA", "TSLA", "BTC-USD"];
    } catch {
      return ["AAPL", "MSFT", "NVDA"];
    }
  });
  const [input, setInput] = useState("");

  useEffect(() => {
    try {
      window.localStorage.setItem(WATCHLIST_KEY, JSON.stringify(symbols));
    } catch {
      /* quota */
    }
  }, [symbols]);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const t = input.trim().toUpperCase();
    if (!t || symbols.includes(t)) return;
    setSymbols([...symbols, t]);
    setInput("");
  };
  const remove = (s: string) => setSymbols(symbols.filter((x) => x !== s));

  return (
    <WidgetShell>
      <div className="flex-1 overflow-y-auto">
        {symbols.length === 0 ? (
          <EmptyMsg msg="Add a symbol below" />
        ) : (
          <ul>
            {symbols.map((sym) => (
              <li
                key={sym}
                className="group flex items-center justify-between px-3 py-1.5"
                style={{ borderBottom: "1px solid var(--border-subtle)", fontSize: "11px" }}
              >
                <span className="font-bold uppercase" style={{ color: "var(--text-primary)" }}>
                  {sym}
                </span>
                <div className="flex items-center gap-2">
                  <span style={{ color: "var(--text-muted)", fontSize: "9px" }} className="uppercase">
                    click canvas to load
                  </span>
                  <button
                    onClick={() => remove(sym)}
                    className="opacity-0 group-hover:opacity-100 transition-opacity"
                    style={{ color: "var(--down)", fontSize: "12px", lineHeight: 1 }}
                    title={`Remove ${sym}`}
                  >
                    ×
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <form
        onSubmit={add}
        className="flex shrink-0 items-center gap-1 px-2 py-1"
        style={{ borderTop: "1px solid var(--border-subtle)", background: "var(--surface-2)" }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="ADD SYMBOL…"
          className="flex-1 bg-transparent outline-none uppercase"
          style={{ color: "var(--fg)", fontSize: "10px" }}
        />
        <button
          type="submit"
          className="px-2 font-bold uppercase"
          style={{ color: "var(--accent)", fontSize: "10px" }}
        >
          + Add
        </button>
      </form>
    </WidgetShell>
  );
}

/* ─── 3. News Feed — compact version of the News page ──────────────── */

function NewsWidget({ config }: { config: Record<string, unknown> }) {
  const category = (config?.category as string) || undefined;
  const [items, setItems] = useState<NewsItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const res = await fetchNews({ category, limit: 30 });
        if (!cancelled) {
          setItems(res.items);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    const id = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [category]);

  if (loading && items.length === 0) return <WidgetShell><Loading /></WidgetShell>;
  if (error) return <WidgetShell><ErrorMsg msg={error} /></WidgetShell>;
  if (items.length === 0) return <WidgetShell><EmptyMsg msg="No headlines" /></WidgetShell>;

  return (
    <WidgetShell>
      <ul className="flex-1 overflow-y-auto">
        {items.map((item) => {
          const t = new Date(item.published_at).toISOString().slice(11, 16);
          return (
            <li key={item.id}>
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block px-2 py-1.5 transition-colors hover:bg-[var(--surface-3)]"
                style={{ borderBottom: "1px solid var(--border-subtle)", fontSize: "10px" }}
              >
                <div className="flex items-start gap-1.5">
                  <span className="shrink-0 tabular-nums" style={{ color: "var(--text-muted)", fontSize: "9px" }}>
                    {t}
                  </span>
                  <span className="shrink-0 font-bold uppercase" style={{ color: "var(--accent)", fontSize: "9px", width: "36px" }}>
                    {item.source}
                  </span>
                  <span
                    className="line-clamp-2 leading-tight"
                    style={{ color: "var(--text-secondary)", fontSize: "10px" }}
                  >
                    {item.tickers[0] && (
                      <span className="mr-1 font-bold" style={{ color: "var(--info)" }}>
                        {item.tickers[0]}
                      </span>
                    )}
                    {item.headline}
                  </span>
                </div>
              </a>
            </li>
          );
        })}
      </ul>
    </WidgetShell>
  );
}

/* ─── 4. Indices — quick snapshot of major indices ─────────────────── */
// Phase 2.3: Uses the Canvas's currently-loaded datasets as a proxy for
// "indices the user cares about". A real backend /indices endpoint is
// a future add-on — for now we surface whatever's on the chart.

function IndicesWidget() {
  const datasets = useStore((s) => s.datasets);
  const datasetChartData = useStore((s) => s.datasetChartData);

  if (datasets.length === 0) {
    return (
      <WidgetShell>
        <EmptyMsg msg="No datasets loaded — fetch some on the Canvas" />
      </WidgetShell>
    );
  }

  return (
    <WidgetShell>
      <ul className="flex-1 overflow-y-auto">
        {datasets.map((ds) => {
          const bars = datasetChartData[ds.id] || [];
          const last = bars[bars.length - 1];
          const prev = bars[bars.length - 2];
          if (!last) return null;
          const change = prev ? last.close - prev.close : 0;
          const changePct = prev && prev.close ? (change / prev.close) * 100 : 0;
          const up = change >= 0;
          return (
            <li
              key={ds.id}
              className="grid grid-cols-12 items-center gap-1 px-2 py-1 tabular-nums"
              style={{ borderBottom: "1px solid var(--border-subtle)", fontSize: "10px" }}
            >
              <span className="col-span-4 truncate font-bold uppercase" style={{ color: "var(--text-primary)" }}>
                {String(ds.metadata?.symbol || ds.name)}
              </span>
              <span className="col-span-3 text-right" style={{ color: "var(--text-secondary)" }}>
                {last.close.toFixed(2)}
              </span>
              <span
                className="col-span-2 text-right"
                style={{ color: up ? "var(--up)" : "var(--down)" }}
              >
                {up ? "+" : ""}{change.toFixed(2)}
              </span>
              <span
                className="col-span-3 text-right"
                style={{ color: up ? "var(--up)" : "var(--down)" }}
              >
                {up ? "+" : ""}{changePct.toFixed(2)}%
              </span>
            </li>
          );
        })}
      </ul>
    </WidgetShell>
  );
}

/* ─── 5. Performance — pulls from store.backtestResults ────────────── */

function PerformanceWidget() {
  const r = useStore((s) => s.backtestResults);

  if (!r) {
    return (
      <WidgetShell>
        <EmptyMsg msg="Run a backtest on the Canvas to see P&L" />
      </WidgetShell>
    );
  }

  const metrics = [
    { label: "Total Return", value: `${(r.totalReturn * 100).toFixed(1)}%`, color: r.totalReturn >= 0 ? "var(--up)" : "var(--down)" },
    { label: "Win Rate",     value: `${(r.winRate * 100).toFixed(1)}%` },
    { label: "Profit Factor", value: r.profitFactor.toFixed(2) },
    { label: "Sharpe",       value: r.sharpeRatio.toFixed(2) },
    { label: "Max DD",       value: `${(r.maxDrawdown * 100).toFixed(1)}%`, color: "var(--down)" },
    { label: "Trades",       value: String(r.totalTrades) },
  ];

  return (
    <WidgetShell>
      <div className="grid flex-1 grid-cols-3 gap-px p-px">
        {metrics.map((m) => (
          <div
            key={m.label}
            className="flex flex-col justify-center p-2"
            style={{ background: "var(--surface)", fontSize: "10px" }}
          >
            <div className="uppercase" style={{ color: "var(--text-muted)", fontSize: "9px" }}>
              {m.label}
            </div>
            <div
              className="mt-0.5 font-bold tabular-nums"
              style={{ color: m.color || "var(--text-primary)", fontSize: "14px" }}
            >
              {m.value}
            </div>
          </div>
        ))}
      </div>
    </WidgetShell>
  );
}

/* ─── Catalog ───────────────────────────────────────────────────────── */

export const WIDGET_CATALOG: WidgetDef[] = [
  {
    type: "stock_quote",
    name: "Stock Quote",
    category: "markets",
    description: "Current price, change %, OHLV of the active Canvas dataset",
    defaultSize: { w: 3, h: 3 },
    minSize: { w: 3, h: 2 },
    accent: "var(--accent)",
    component: StockQuoteWidget,
  },
  {
    type: "indices",
    name: "Indices",
    category: "markets",
    description: "All loaded Canvas datasets with last price + % change",
    defaultSize: { w: 4, h: 3 },
    minSize: { w: 3, h: 2 },
    accent: "var(--accent)",
    component: IndicesWidget,
  },
  {
    type: "watchlist",
    name: "Watchlist",
    category: "portfolio",
    description: "Your pinned symbols — persists in localStorage",
    defaultSize: { w: 3, h: 4 },
    minSize: { w: 2, h: 3 },
    accent: "var(--up)",
    component: WatchlistWidget,
  },
  {
    type: "news",
    name: "News",
    category: "news",
    description: "Live RSS feed — polls /news/rss every 60s",
    defaultSize: { w: 5, h: 4 },
    minSize: { w: 3, h: 3 },
    accent: "var(--info)",
    component: NewsWidget,
  },
  {
    type: "performance",
    name: "Performance",
    category: "portfolio",
    description: "Backtest P&L, Sharpe, drawdown, win rate",
    defaultSize: { w: 4, h: 2 },
    minSize: { w: 3, h: 2 },
    accent: "var(--up)",
    component: PerformanceWidget,
  },
];

export function getWidgetDef(type: string): WidgetDef | null {
  return WIDGET_CATALOG.find((w) => w.type === type) ?? null;
}
