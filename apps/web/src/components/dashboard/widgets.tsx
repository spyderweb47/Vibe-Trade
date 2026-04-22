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

import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { useStore } from "@/store/useStore";
import { fetchNews, fetchMarketData, type NewsItem, type FetchedDataset } from "@/lib/api";
import { isCryptoSymbol, subscribeLive, tickToDataset } from "@/lib/cryptoStream";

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

/* ─── Shared quote-fetch layer ──────────────────────────────────────── */
// Live price feed:
//   - One fetch per unique symbol across the whole app (deduped via the
//     module-level _quoteCache + in-flight promise map)
//   - Every symbol re-polls at QUOTE_POLL_INTERVAL_MS so widgets feel
//     real-time. Flagged "isLive" on the state so widgets can animate
//     tick-flashes on price change.
//   - Subscribers (widgets) are notified via a simple observer pattern —
//     useQuote() registers a listener, unmount unregisters it. First
//     subscriber for a symbol kicks off the poll loop; last unsubscriber
//     tears it down.

// Polling interval for non-crypto (stocks/indices/commodities). yfinance
// is the data source so we can't hammer — 5s gives a snappy feel while
// staying under the unofficial rate limit. Crypto uses Binance WS instead
// (true realtime, no polling).
const QUOTE_POLL_INTERVAL_MS = 5_000;
const QUOTE_STALE_MS = 30_000;           // older than 30s counts as stale

interface QuoteSnapshot {
  loading: boolean;
  error: string | null;
  data: FetchedDataset | null;
  fetchedAt: number;        // unix ms when last successful fetch landed
}

const _quoteCache = new Map<string, QuoteSnapshot>();
const _quoteInflight = new Map<string, Promise<FetchedDataset>>();
const _quoteListeners = new Map<string, Set<(s: QuoteSnapshot) => void>>();
const _quotePollTimers = new Map<string, ReturnType<typeof setInterval>>();

function _notify(symbol: string) {
  const snap = _quoteCache.get(symbol);
  if (!snap) return;
  const subs = _quoteListeners.get(symbol);
  if (subs) subs.forEach((fn) => fn(snap));
}

async function _doFetch(symbol: string): Promise<void> {
  // Dedupe: if a fetch is already in flight for this symbol, wait on it
  if (_quoteInflight.has(symbol)) {
    try { await _quoteInflight.get(symbol); } catch { /* swallow — our listener already got notified */ }
    return;
  }

  console.log(`[dashboard] fetching quote for ${symbol}`);
  const promise = fetchMarketData({ symbol, interval: "1d", limit: 2 });
  _quoteInflight.set(symbol, promise);

  try {
    const data = await promise;
    _quoteCache.set(symbol, {
      loading: false,
      error: null,
      data,
      fetchedAt: Date.now(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[dashboard] quote fetch failed for ${symbol}:`, msg);
    // Keep previously successful data if we have it, just update the
    // error flag — "stale but visible" > "error wipes the price".
    const prev = _quoteCache.get(symbol);
    _quoteCache.set(symbol, {
      loading: false,
      error: msg,
      data: prev?.data ?? null,
      fetchedAt: prev?.fetchedAt ?? 0,
    });
  } finally {
    _quoteInflight.delete(symbol);
    _notify(symbol);
  }
}

function _ensurePoller(symbol: string) {
  if (_quotePollTimers.has(symbol)) return;
  const id = setInterval(() => { _doFetch(symbol); }, QUOTE_POLL_INTERVAL_MS);
  _quotePollTimers.set(symbol, id);
}

function _teardownPoller(symbol: string) {
  const id = _quotePollTimers.get(symbol);
  if (id != null) {
    clearInterval(id);
    _quotePollTimers.delete(symbol);
  }
}

interface QuoteState {
  loading: boolean;
  error: string | null;
  data: FetchedDataset | null;
  fetchedAt: number;
  refetch: () => void;
}

function useQuote(symbol: string | null | undefined): QuoteState {
  const [snap, setSnap] = useState<QuoteSnapshot>(() => {
    if (!symbol) return { loading: false, error: null, data: null, fetchedAt: 0 };
    const cached = _quoteCache.get(symbol);
    return cached ?? { loading: true, error: null, data: null, fetchedAt: 0 };
  });

  // Route decision is stable for a given symbol, so computing once is fine.
  const useCryptoWS = !!symbol && isCryptoSymbol(symbol);

  useEffect(() => {
    if (!symbol) {
      setSnap({ loading: false, error: null, data: null, fetchedAt: 0 });
      return;
    }

    // ─── Crypto path — Binance WebSocket ──────────────────────────
    if (useCryptoWS) {
      setSnap((prev) => prev.data ? prev : { loading: true, error: null, data: null, fetchedAt: 0 });
      const unsub = subscribeLive(symbol, (tick) => {
        const ds = tickToDataset(tick);
        const nextSnap: QuoteSnapshot = {
          loading: false,
          error: null,
          data: ds,
          fetchedAt: tick.fetchedAt,
        };
        // Keep cache + listeners map in sync so the rest of the
        // infrastructure (dedup, debug, warm cache) still works
        // uniformly across WS + polling paths.
        _quoteCache.set(symbol, nextSnap);
        setSnap(nextSnap);
      });
      return unsub;
    }

    // ─── Stock / index path — HTTP polling ────────────────────────
    let subs = _quoteListeners.get(symbol);
    if (!subs) {
      subs = new Set();
      _quoteListeners.set(symbol, subs);
    }
    subs.add(setSnap);

    const cached = _quoteCache.get(symbol);
    if (cached) setSnap(cached);
    else setSnap({ loading: true, error: null, data: null, fetchedAt: 0 });

    const now = Date.now();
    if (!cached || now - cached.fetchedAt > QUOTE_STALE_MS) {
      _doFetch(symbol);
    }

    _ensurePoller(symbol);

    return () => {
      const set = _quoteListeners.get(symbol);
      if (set) {
        set.delete(setSnap);
        if (set.size === 0) {
          _quoteListeners.delete(symbol);
          _teardownPoller(symbol);
        }
      }
    };
  }, [symbol, useCryptoWS]);

  const refetch = useCallback(() => {
    if (symbol) _doFetch(symbol);
  }, [symbol]);

  return {
    loading: snap.loading,
    error: snap.error,
    data: snap.data,
    fetchedAt: snap.fetchedAt,
    refetch,
  };
}

/* ─── Live-age counter hook — ticks every second ────────────────────── */
// Used by widgets to render "Xs ago" under the price without triggering
// a re-fetch. Keyed on fetchedAt — any widget that wants a live clock
// can just read this.
function useSecondsAgo(fetchedAt: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (!fetchedAt) return 0;
  return Math.max(0, Math.floor((now - fetchedAt) / 1000));
}

/* ─── Price tick-flash helper ──────────────────────────────────────── */
// Returns a className to apply tick-up/tick-down animation (defined in
// globals.css) briefly whenever the price changes vs. the previous
// render.
function useTickFlash(price: number | null | undefined): string {
  const prev = useRef<number | null>(null);
  const [cls, setCls] = useState<string>("");

  useEffect(() => {
    if (price == null) return;
    if (prev.current != null && prev.current !== price) {
      const next = price > prev.current ? "tick-up" : "tick-down";
      setCls(next);
      const id = setTimeout(() => setCls(""), 200);
      return () => clearTimeout(id);
    }
    prev.current = price;
  }, [price]);

  return cls;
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

  const { loading, error, data, fetchedAt, refetch } = useQuote(symbol);
  const lastClose = data?.bars?.[data.bars.length - 1]?.close ?? null;
  const flashCls = useTickFlash(lastClose);
  const secondsAgo = useSecondsAgo(fetchedAt);

  // Only show loading on the VERY first render when we have no data at all.
  // Once a price has been fetched, subsequent poll fetches update in place —
  // the user sees the price the whole time, not a "Loading…" flash.
  if (!data && loading) return <WidgetShell><Loading /></WidgetShell>;
  if (!data && error) return <WidgetShell><ErrorMsg msg={error} onRetry={refetch} /></WidgetShell>;
  if (!data || !data.bars || data.bars.length === 0) {
    return <WidgetShell><EmptyMsg msg={`No data for ${symbol}`} /></WidgetShell>;
  }

  const bars = data.bars;
  const lastBar = bars[bars.length - 1];
  const prevBar = bars[bars.length - 2];
  const change = prevBar ? lastBar.close - prevBar.close : 0;
  const changePct = prevBar && prevBar.close ? (change / prevBar.close) * 100 : 0;
  const up = change >= 0;
  const stale = secondsAgo > 60;

  return (
    <WidgetShell>
      <div className={`flex flex-1 flex-col justify-center px-3 py-2 ${flashCls}`}>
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
        {/* Live age indicator */}
        <div
          className="mt-2 flex items-center gap-1.5 uppercase"
          style={{ color: "var(--text-muted)", fontSize: "9px" }}
        >
          <span
            className="h-1.5 w-1.5"
            style={{
              background: error ? "var(--down)" : stale ? "var(--alert)" : "var(--up)",
              animation: loading ? "pulse 1s infinite" : undefined,
            }}
          />
          <span>
            {error
              ? "error"
              : loading
                ? "updating"
                : secondsAgo < 2
                  ? "just now"
                  : `${secondsAgo}s ago`}
          </span>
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
  return (
    <WidgetShell>
      <ul className="flex-1 overflow-y-auto">
        {symbols.map((sym) => (
          <IndicesRow key={sym} symbol={sym} />
        ))}
      </ul>
    </WidgetShell>
  );
}

function IndicesRow({ symbol }: { symbol: string }) {
  // Each row is its own useQuote subscriber. Polling, tick-flash, and
  // age tracking are per-symbol so one slow feed doesn't hold up the
  // rest.
  const { loading, error, data } = useQuote(symbol);
  const lastClose = data?.bars?.[data.bars.length - 1]?.close ?? null;
  const flashCls = useTickFlash(lastClose);

  // Error / loading / no-data — still show the symbol so the user
  // knows what's in the widget, just with a status label instead of
  // a price.
  if (error && !data) {
    return (
      <li
        className="grid grid-cols-12 items-center gap-1 px-2 py-1 tabular-nums"
        style={{ borderBottom: "1px solid var(--border-subtle)", fontSize: "10px" }}
        title={error}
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
        className="grid grid-cols-12 items-center gap-1 px-2 py-1 tabular-nums"
        style={{ borderBottom: "1px solid var(--border-subtle)", fontSize: "10px" }}
      >
        <span className="col-span-4 truncate font-bold uppercase" style={{ color: "var(--text-primary)" }}>
          {symbol}
        </span>
        <span className="col-span-8 text-right uppercase" style={{ color: "var(--text-muted)", fontSize: "9px" }}>
          {loading ? "loading…" : "no data"}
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
      className={`grid grid-cols-12 items-center gap-1 px-2 py-1 tabular-nums ${flashCls}`}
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
