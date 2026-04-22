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
import { fetchNews, fetchMarketData, type NewsItem, type FetchedDataset } from "@/lib/api";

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

function ErrorMsg({ msg, onRetry }: { msg: string; onRetry?: () => void }) {
  // Trim common "API error 500: detail" prefix so the real cause is visible.
  const shortMsg = msg
    .replace(/^API error \d+:\s*/i, "")
    .replace(/^Failed to fetch.*$/, "Can't reach backend")
    .slice(0, 180);

  const hint =
    /can.?t reach|networkerror|fetch/i.test(msg) ? "Check that the backend is running (usually port 8001)" :
    /404/i.test(msg) ? "Endpoint not found — backend may be on the wrong port" :
    /yfinance|ccxt/i.test(msg) ? "Data provider failed — symbol may be invalid or rate-limited" :
    "Check the server console for details";

  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-1.5 px-3 text-center"
      style={{ fontSize: "10px" }}
    >
      <span className="font-bold uppercase" style={{ color: "var(--down)" }}>
        ⚠ Fetch Failed
      </span>
      <span
        className="max-w-full break-words"
        style={{ color: "var(--text-secondary)", fontSize: "9px" }}
      >
        {shortMsg}
      </span>
      <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>
        {hint}
      </span>
      {onRetry && (
        <button
          onClick={(e) => { e.stopPropagation(); onRetry(); }}
          onMouseDown={(e) => e.stopPropagation()}
          className="mt-1 px-2 py-0.5 font-bold uppercase transition-colors"
          style={{
            background: "var(--accent)",
            color: "#000000",
            fontSize: "9px",
          }}
        >
          ⟳ Retry
        </button>
      )}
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

/* ─── Shared quote-fetch hook ───────────────────────────────────────── */
// Each market-data widget can call useQuote(symbol) and get back
// {loading, error, bars, dataset} — one fetch per symbol via the
// backend /fetch-data endpoint, cached in module state so re-renders
// don't re-fetch. Refreshes every 5 min.

interface QuoteState {
  loading: boolean;
  error: string | null;
  data: FetchedDataset | null;
  refetch: () => void;
}

const _quoteCache = new Map<string, { ts: number; data: FetchedDataset }>();
const QUOTE_TTL_MS = 5 * 60_000;

function useQuote(symbol: string | null | undefined): QuoteState {
  const [state, setState] = useState<Omit<QuoteState, "refetch">>({
    loading: !!symbol,
    error: null,
    data: null,
  });
  // Bump this to force-refetch, bypassing the cache.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!symbol) {
      setState({ loading: false, error: null, data: null });
      return;
    }
    let cancelled = false;

    // Cache hit only when reloadKey === 0 (initial); otherwise bypass
    if (reloadKey === 0) {
      const cached = _quoteCache.get(symbol);
      if (cached && Date.now() - cached.ts < QUOTE_TTL_MS) {
        setState({ loading: false, error: null, data: cached.data });
        return;
      }
    }

    setState((prev) => ({ ...prev, loading: true, error: null }));
    // Console log helps users diagnose when widgets fail — the exact
    // endpoint hit + symbol show up in devtools network tab cross-referenced.
    console.log(`[dashboard] fetching quote for ${symbol}`);
    fetchMarketData({ symbol, interval: "1d", limit: 2 })
      .then((ds) => {
        if (cancelled) return;
        _quoteCache.set(symbol, { ts: Date.now(), data: ds });
        setState({ loading: false, error: null, data: ds });
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[dashboard] quote fetch failed for ${symbol}:`, msg);
        setState({
          loading: false,
          error: msg,
          data: null,
        });
      });
    return () => { cancelled = true; };
  }, [symbol, reloadKey]);

  return { ...state, refetch: () => setReloadKey((k) => k + 1) };
}

/* ─── 1. Stock Quote — self-fetches by configured symbol ───────────── */

function StockQuoteWidget({ config }: { config: Record<string, unknown> }) {
  // Symbol resolution:
  //   1. Configured symbol (from widget config modal — future)
  //   2. Active Canvas dataset's symbol
  //   3. Fallback to AAPL so the widget has something useful on first load
  const datasets = useStore((s) => s.datasets);
  const activeDatasetId = useStore((s) => s.activeDataset);
  const activeDs = datasets.find((d) => d.id === activeDatasetId);
  const configSymbol = typeof config?.symbol === "string" ? config.symbol : null;
  const activeSymbol = activeDs?.metadata?.symbol ? String(activeDs.metadata.symbol) : null;
  const symbol = configSymbol || activeSymbol || "AAPL";

  const { loading, error, data, refetch } = useQuote(symbol);

  if (loading) return <WidgetShell><Loading /></WidgetShell>;
  if (error) return <WidgetShell><ErrorMsg msg={error} onRetry={refetch} /></WidgetShell>;
  if (!data || !data.bars || data.bars.length === 0) {
    return <WidgetShell><EmptyMsg msg={`No data for ${symbol}`} /></WidgetShell>;
  }

  const bars = data.bars;
  const lastBar = bars[bars.length - 1];
  const prevBar = bars[bars.length - 2];
  const change = prevBar ? lastBar.close - prevBar.close : 0;
  const changePct = prevBar && prevBar.close ? (change / prevBar.close) * 100 : 0;
  const up = change >= 0;

  return (
    <WidgetShell>
      <div className="flex flex-1 flex-col justify-center px-3 py-2">
        <div className="flex items-baseline gap-2">
          <span className="font-bold uppercase" style={{ color: "var(--accent)", fontSize: "11px" }}>
            {data.symbol || symbol}
          </span>
          <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>
            {data.interval} · {bars.length} bars
          </span>
        </div>
        <div
          className="mt-1 font-bold tabular-nums"
          style={{ color: "var(--text-primary)", fontSize: "22px" }}
        >
          {lastBar.close.toFixed(2)}
        </div>
        <div className="mt-1 flex items-center gap-2 tabular-nums" style={{ fontSize: "11px" }}>
          <span style={{ color: up ? "var(--up)" : "var(--down)" }}>
            {up ? "+" : ""}{change.toFixed(2)}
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
  const [reloadKey, setReloadKey] = useState(0);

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
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[dashboard] News widget fetch failed:`, msg);
        if (!cancelled) setError(msg);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    const id = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [category, reloadKey]);

  const retry = () => setReloadKey((k) => k + 1);

  if (loading && items.length === 0) return <WidgetShell><Loading /></WidgetShell>;
  if (error) return <WidgetShell><ErrorMsg msg={error} onRetry={retry} /></WidgetShell>;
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

/* ─── 4. Indices — self-fetching quote strip ───────────────────────── */
// Fetches a list of symbols directly via /fetch-data, with a sensible
// default set of major instruments so the widget is useful on first
// render with no Canvas data loaded.

// Mix of major US equity indices, gold/oil, and top crypto. Uses
// yfinance-compatible symbols because that's the default backend
// source in /fetch-data.
const DEFAULT_INDICES = ["^GSPC", "^IXIC", "^DJI", "GC=F", "CL=F", "BTC-USD", "ETH-USD"];

function IndicesWidget({ config }: { config: Record<string, unknown> }) {
  const symbols = (config?.symbols as string[] | undefined) ?? DEFAULT_INDICES;
  const [rows, setRows] = useState<Array<{ symbol: string; data: FetchedDataset | null; error: string | null }>>(
    symbols.map((s) => ({ symbol: s, data: null, error: null }))
  );
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    console.log(`[dashboard] Indices widget fetching ${symbols.length} symbols`);

    // Fire all fetches in parallel. Use the module-level cache so
    // re-renders or navigations don't re-fetch. Bypass cache when
    // reloadKey > 0 (user hit retry).
    Promise.all(
      symbols.map(async (sym) => {
        if (reloadKey === 0) {
          const cached = _quoteCache.get(sym);
          if (cached && Date.now() - cached.ts < QUOTE_TTL_MS) {
            return { symbol: sym, data: cached.data, error: null };
          }
        }
        try {
          const ds = await fetchMarketData({ symbol: sym, interval: "1d", limit: 2 });
          _quoteCache.set(sym, { ts: Date.now(), data: ds });
          return { symbol: sym, data: ds, error: null };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[dashboard] Indices fetch failed for ${sym}:`, msg);
          return { symbol: sym, data: null, error: msg };
        }
      })
    ).then((results) => {
      if (!cancelled) setRows(results);
    });

    return () => { cancelled = true; };
  }, [symbols, reloadKey]);

  const anyLoaded = rows.some((r) => r.data);
  const allErrored = rows.every((r) => r.error);
  const retry = () => setReloadKey((k) => k + 1);

  if (!anyLoaded && !allErrored) {
    return <WidgetShell><Loading /></WidgetShell>;
  }
  if (allErrored) {
    // Show the first error message as the representative failure.
    const firstError = rows.find((r) => r.error)?.error || "Unknown error";
    return (
      <WidgetShell>
        <ErrorMsg
          msg={`All ${rows.length} quote fetches failed. ${firstError}`}
          onRetry={retry}
        />
      </WidgetShell>
    );
  }

  return (
    <WidgetShell>
      <ul className="flex-1 overflow-y-auto">
        {rows.map(({ symbol, data, error }) => {
          if (error) {
            return (
              <li
                key={symbol}
                className="grid grid-cols-12 items-center gap-1 px-2 py-1 tabular-nums"
                style={{ borderBottom: "1px solid var(--border-subtle)", fontSize: "10px" }}
              >
                <span className="col-span-4 truncate font-bold uppercase" style={{ color: "var(--text-primary)" }}>
                  {symbol}
                </span>
                <span className="col-span-8 text-right uppercase" style={{ color: "var(--down)", fontSize: "9px" }}>
                  FETCH ERROR
                </span>
              </li>
            );
          }
          if (!data || !data.bars || data.bars.length === 0) {
            return (
              <li
                key={symbol}
                className="grid grid-cols-12 items-center gap-1 px-2 py-1 tabular-nums"
                style={{ borderBottom: "1px solid var(--border-subtle)", fontSize: "10px" }}
              >
                <span className="col-span-4 truncate font-bold uppercase" style={{ color: "var(--text-primary)" }}>
                  {symbol}
                </span>
                <span className="col-span-8 text-right uppercase" style={{ color: "var(--text-muted)", fontSize: "9px" }}>
                  loading…
                </span>
              </li>
            );
          }
          const bars = data.bars;
          const last = bars[bars.length - 1];
          const prev = bars[bars.length - 2];
          const change = prev ? last.close - prev.close : 0;
          const changePct = prev && prev.close ? (change / prev.close) * 100 : 0;
          const up = change >= 0;
          return (
            <li
              key={symbol}
              className="grid grid-cols-12 items-center gap-1 px-2 py-1 tabular-nums"
              style={{ borderBottom: "1px solid var(--border-subtle)", fontSize: "10px" }}
            >
              <span className="col-span-4 truncate font-bold uppercase" style={{ color: "var(--text-primary)" }}>
                {symbol}
              </span>
              <span className="col-span-3 text-right" style={{ color: "var(--text-secondary)" }}>
                {last.close.toFixed(2)}
              </span>
              <span className="col-span-2 text-right" style={{ color: up ? "var(--up)" : "var(--down)" }}>
                {up ? "+" : ""}{change.toFixed(2)}
              </span>
              <span className="col-span-3 text-right" style={{ color: up ? "var(--up)" : "var(--down)" }}>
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
