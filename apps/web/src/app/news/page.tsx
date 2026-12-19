"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { useStore } from "@/store/useStore";
import { fetchNews, type NewsItem, type NewsFeedStatus } from "@/lib/api";
import { handleExternalClick } from "@/lib/openExternal";

/**
 * News page — Bloomberg Terminal-style feed reader.
 *
 * Phase 2.2: wired to the backend /news/rss endpoint which aggregates
 * real RSS feeds (Reuters, Bloomberg, WSJ, SEC, Fed, BBC, CoinDesk,
 * TechCrunch, ...) with a 5-min server-side cache.
 *
 * Auto-refresh: polls every 60s. Manual refresh via R button. Stale
 * sources show in the status bar at bottom.
 */

// Keep the category metadata client-side — labels + swatch colours.
// The backend returns the canonical slugs via /news/rss.
const CATEGORY_META: Record<string, { label: string; color: string }> = {
  markets:     { label: "Markets",     color: "var(--accent)" },
  regulators:  { label: "Regulators",  color: "var(--up)" },
  regional:    { label: "Regional",    color: "var(--info)" },
  crypto:      { label: "Crypto",      color: "var(--alert)" },
  tech:        { label: "Tech",        color: "#a78bfa" },
  geopolitics: { label: "Geopolitics", color: "var(--down)" },
};

function formatRelative(unixSec: number): string {
  const now = Date.now() / 1000;
  const diff = now - unixSec;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function formatTimeUTC(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toISOString().slice(11, 16);
  } catch {
    return "--:--";
  }
}

const POLL_INTERVAL_MS = 30_000;    // how often to re-fetch
const TICK_INTERVAL_MS = 1_000;      // how often the "age" counter updates

export default function NewsPage() {
  const router = useRouter();
  const addNewsWindow = useStore((s) => s.addNewsWindow);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<string>("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [pinnedFlash, setPinnedFlash] = useState(false);

  const handlePinToCanvas = useCallback((item: NewsItem) => {
    addNewsWindow({
      id: item.id,
      source: item.source,
      source_feed_url: item.source_feed_url,
      category: item.category,
      headline: item.headline,
      summary: item.summary,
      url: item.url,
      published_at: item.published_at,
      published_unix: item.published_unix,
      tickers: item.tickers,
    });
    setPinnedId(item.id);
    setPinnedFlash(true);
    // Brief success flash, then offer nav
    setTimeout(() => setPinnedFlash(false), 800);
  }, [addNewsWindow]);

  const handleViewOnCanvas = useCallback(() => {
    router.push("/");
  }, [router]);

  const [items, setItems] = useState<NewsItem[]>([]);
  const [statuses, setStatuses] = useState<NewsFeedStatus[]>([]);
  const [categories, setCategories] = useState<string[]>(Object.keys(CATEGORY_META));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string>("");
  const [cached, setCached] = useState<boolean>(false);
  // Ticks every second so the "Xs ago" age counter stays fresh
  // without re-rendering the feed list or triggering a fetch.
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), TICK_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);

  // Fetch function — shared by initial load, category change, and polling
  const load = useCallback(async (opts: { nocache?: boolean } = {}) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchNews({
        category: activeCategory ?? undefined,
        limit: 200,
        nocache: opts.nocache,
      });
      setItems(res.items);
      setStatuses(res.statuses);
      setCategories(res.categories.length > 0 ? res.categories : Object.keys(CATEGORY_META));
      setFetchedAt(res.fetched_at);
      setCached(res.cached);
      // Preserve selection if still in the list; else default to first
      setSelectedId((prev) =>
        res.items.some((it) => it.id === prev) ? prev : res.items[0]?.id ?? ""
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeCategory]);

  // Load on mount + whenever activeCategory changes
  useEffect(() => {
    load();
  }, [load]);

  // Poll every 60s
  useEffect(() => {
    const id = setInterval(() => load(), POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [load]);

  // Client-side source filter (backend supports it too but filtering
  // locally from the cached category payload avoids a round-trip)
  const filtered = useMemo(() => {
    if (!sourceFilter.trim()) return items;
    const s = sourceFilter.trim().toLowerCase();
    return items.filter((it) => it.source.toLowerCase().includes(s));
  }, [items, sourceFilter]);

  const selected = filtered.find((i) => i.id === selectedId) ?? filtered[0] ?? null;

  const okCount = statuses.filter((s) => s.ok).length;
  const failCount = statuses.filter((s) => !s.ok).length;

  // Per-category counts for the sidebar badges
  const countsByCategory = useMemo(() => {
    const m: Record<string, number> = {};
    for (const it of items) {
      m[it.category] = (m[it.category] ?? 0) + 1;
    }
    return m;
  }, [items]);

  // Unique source mnemonics for the "Sources" sidebar list
  const uniqueSources = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) set.add(it.source);
    return Array.from(set).sort();
  }, [items]);

  return (
    <AppShell>
      {/* Command-line header */}
      <div className="cmd-line shrink-0">
        <span style={{ color: "var(--accent)" }}>NEWS</span>
        <span style={{ color: "var(--text-muted)" }}>|</span>
        <input
          type="text"
          placeholder="FILTER SOURCE (e.g. RTRS, BBG, SEC)"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
        />
        <span className="go-indicator">&lt;GO&gt;</span>
        <button
          onClick={() => load({ nocache: true })}
          className="flex items-center gap-1 px-2 h-5 font-bold uppercase transition-colors hover:bg-[var(--surface-3)]"
          style={{
            color: "var(--text-secondary)",
            border: "1px solid var(--border)",
            fontSize: "9px",
          }}
          title="Force refresh (bypass cache)"
          disabled={loading}
        >
          {loading ? "…" : "R"} Refresh
        </button>
        <span style={{ color: "var(--text-tertiary)", fontSize: "9px", marginLeft: 8 }}>
          {filtered.length} items · {okCount}/{okCount + failCount} sources ok · {cached ? "cached" : "live"}
        </span>
      </div>

      {/* Main 3-column split */}
      <div className="flex flex-1 overflow-hidden">
        {/* Categories + sources column */}
        <div
          className="flex w-44 shrink-0 flex-col overflow-y-auto"
          style={{ borderRight: "1px solid var(--border)", background: "var(--surface-2)" }}
        >
          <div
            className="px-2 py-1.5 font-bold uppercase tracking-wider"
            style={{ color: "var(--text-tertiary)", fontSize: "9px", borderBottom: "1px solid var(--border-subtle)" }}
          >
            Categories
          </div>
          <button
            onClick={() => setActiveCategory(null)}
            className="flex items-center justify-between px-2 py-1.5 text-left font-semibold uppercase transition-colors hover:bg-[var(--surface-3)]"
            style={{
              color: activeCategory === null ? "var(--accent)" : "var(--text-secondary)",
              background: activeCategory === null ? "var(--surface-3)" : "transparent",
              borderLeft: `2px solid ${activeCategory === null ? "var(--accent)" : "transparent"}`,
              borderBottom: "1px solid var(--border-subtle)",
              fontSize: "10px",
            }}
          >
            <span>All Feeds</span>
            <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>
              {items.length}
            </span>
          </button>
          {categories.map((cat) => {
            const meta = CATEGORY_META[cat] ?? { label: cat, color: "var(--text-tertiary)" };
            const isActive = activeCategory === cat;
            const count = countsByCategory[cat] ?? 0;
            return (
              <button
                key={cat}
                onClick={() => setActiveCategory(isActive ? null : cat)}
                className="flex items-center justify-between px-2 py-1.5 text-left font-semibold uppercase transition-colors hover:bg-[var(--surface-3)]"
                style={{
                  color: isActive ? "var(--accent)" : "var(--text-secondary)",
                  background: isActive ? "var(--surface-3)" : "transparent",
                  borderLeft: `2px solid ${isActive ? "var(--accent)" : "transparent"}`,
                  borderBottom: "1px solid var(--border-subtle)",
                  fontSize: "10px",
                }}
              >
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 shrink-0" style={{ background: meta.color }} />
                  <span>{meta.label}</span>
                </span>
                <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>
                  {count}
                </span>
              </button>
            );
          })}

          {uniqueSources.length > 0 && (
            <>
              <div
                className="mt-4 px-2 py-1.5 font-bold uppercase tracking-wider"
                style={{ color: "var(--text-tertiary)", fontSize: "9px", borderBottom: "1px solid var(--border-subtle)" }}
              >
                Sources ({uniqueSources.length})
              </div>
              <div className="flex flex-col" style={{ fontSize: "10px" }}>
                {uniqueSources.map((src) => {
                  const srcStatus = statuses.find((s) => s.source === src);
                  const srcOk = srcStatus?.ok !== false;
                  return (
                    <button
                      key={src}
                      onClick={() => setSourceFilter(sourceFilter === src ? "" : src)}
                      className="flex items-center justify-between px-2 py-1 text-left uppercase hover:bg-[var(--surface-3)]"
                      style={{
                        color: sourceFilter === src ? "var(--accent)" : "var(--text-tertiary)",
                      }}
                    >
                      <span className="flex items-center gap-1.5">
                        <span
                          className="h-1.5 w-1.5 shrink-0"
                          style={{ background: srcOk ? "var(--up)" : "var(--down)" }}
                          title={srcOk ? "Feed OK" : "Feed error"}
                        />
                        {src}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Feed list */}
        <div
          className="flex w-[440px] shrink-0 flex-col overflow-y-auto"
          style={{ borderRight: "1px solid var(--border)" }}
        >
          <div
            className="sticky top-0 z-10 flex items-center justify-between px-2 py-1"
            style={{ background: "var(--surface-2)", borderBottom: "1px solid var(--border)", fontSize: "9px" }}
          >
            <span className="font-bold uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
              Time · Source · Headline
            </span>
            <span style={{ color: "var(--text-muted)" }}>UTC</span>
          </div>

          {loading && items.length === 0 ? (
            <div
              className="flex flex-1 items-center justify-center px-4 text-center uppercase"
              style={{ color: "var(--text-tertiary)", fontSize: "10px" }}
            >
              Loading feeds...
            </div>
          ) : error ? (
            <div
              className="flex flex-1 flex-col items-center justify-center px-4 text-center gap-2"
              style={{ color: "var(--down)", fontSize: "10px" }}
            >
              <div className="font-bold uppercase">Error loading news</div>
              <div style={{ color: "var(--text-tertiary)" }}>{error}</div>
              <button
                onClick={() => load({ nocache: true })}
                className="mt-2 px-3 py-1 uppercase font-bold"
                style={{
                  background: "var(--accent)",
                  color: "#000000",
                  fontSize: "10px",
                }}
              >
                Retry
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <div
              className="flex flex-1 items-center justify-center px-4 text-center uppercase"
              style={{ color: "var(--text-tertiary)", fontSize: "10px" }}
            >
              No matching items
            </div>
          ) : (
            <ul className="flex-1">
              {filtered.map((item) => {
                const isSelected = item.id === selected?.id;
                const meta = CATEGORY_META[item.category] ?? { label: item.category, color: "var(--text-tertiary)" };
                return (
                  <li key={item.id}>
                    <button
                      onClick={() => setSelectedId(item.id)}
                      className="flex w-full items-start gap-2 px-2 py-1.5 text-left transition-colors hover:bg-[var(--surface-3)]"
                      style={{
                        background: isSelected ? "var(--surface-3)" : "transparent",
                        borderBottom: "1px solid var(--border-subtle)",
                        borderLeft: `2px solid ${isSelected ? "var(--accent)" : "transparent"}`,
                      }}
                    >
                      <span
                        className="shrink-0 font-mono tabular-nums"
                        style={{ color: "var(--text-muted)", fontSize: "10px" }}
                      >
                        {formatTimeUTC(item.published_at)}
                      </span>
                      <span
                        className="shrink-0 font-bold uppercase truncate"
                        style={{ color: meta.color, fontSize: "10px", width: "40px" }}
                      >
                        {item.source}
                      </span>
                      <span className="min-w-0 flex-1">
                        {item.tickers.length > 0 && (
                          <span
                            className="mr-1 font-bold uppercase"
                            style={{ color: "var(--info)", fontSize: "10px" }}
                          >
                            {item.tickers.slice(0, 2).join(" ")}
                          </span>
                        )}
                        <span
                          className="line-clamp-2 leading-tight"
                          style={{ color: isSelected ? "var(--text-primary)" : "var(--text-secondary)", fontSize: "11px" }}
                        >
                          {item.headline}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Article preview */}
        <div className="flex flex-1 flex-col overflow-y-auto">
          {selected ? (
            <article className="max-w-3xl p-4">
              <div className="mb-2 flex items-center gap-2 flex-wrap" style={{ fontSize: "10px" }}>
                <span
                  className="font-bold uppercase"
                  style={{ color: (CATEGORY_META[selected.category]?.color) || "var(--accent)" }}
                >
                  {selected.source}
                </span>
                <span style={{ color: "var(--text-muted)" }}>·</span>
                <span style={{ color: "var(--text-tertiary)" }}>
                  {formatTimeUTC(selected.published_at)} UTC · {formatRelative(selected.published_unix)}
                </span>
                {selected.tickers.length > 0 && (
                  <>
                    <span style={{ color: "var(--text-muted)" }}>·</span>
                    <span className="font-bold uppercase" style={{ color: "var(--info)" }}>
                      {selected.tickers.join(" ")}
                    </span>
                  </>
                )}
                <span style={{ color: "var(--text-muted)" }}>·</span>
                <span className="uppercase" style={{ color: "var(--text-tertiary)" }}>
                  {CATEGORY_META[selected.category]?.label ?? selected.category}
                </span>
              </div>

              <h1
                className="mb-3 font-bold leading-tight font-sans"
                style={{ color: "var(--text-primary)", fontSize: "18px" }}
              >
                {selected.headline}
              </h1>

              {selected.summary && (
                <p
                  className="leading-relaxed font-sans"
                  style={{ color: "var(--text-secondary)", fontSize: "13px" }}
                >
                  {selected.summary}
                </p>
              )}

              <div className="mt-4 flex items-center gap-2 flex-wrap">
                <a
                  href={selected.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleExternalClick(selected.url)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold uppercase transition-colors"
                  style={{
                    background: "var(--accent)",
                    color: "#000000",
                    fontSize: "10px",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  Read original
                  <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                  </svg>
                </a>

                {/* Pin to Canvas — spawns a floating news window on the
                    Canvas page. If already pinned, shows a "View on
                    Canvas" nav button instead. */}
                {pinnedId === selected.id && !pinnedFlash ? (
                  <button
                    onClick={handleViewOnCanvas}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold uppercase transition-colors hover:bg-[var(--surface-2)]"
                    style={{
                      background: "transparent",
                      color: "var(--accent)",
                      fontSize: "10px",
                      fontFamily: "var(--font-mono)",
                      border: "1px solid var(--accent)",
                    }}
                  >
                    <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path d="M3 3h18v18H3z" />
                      <path d="M3 15l5-5 4 4 8-8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    View on Canvas
                  </button>
                ) : (
                  <button
                    onClick={() => handlePinToCanvas(selected)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold uppercase transition-colors hover:bg-[var(--surface-2)]"
                    style={{
                      background: pinnedFlash && pinnedId === selected.id ? "var(--up)" : "transparent",
                      color: pinnedFlash && pinnedId === selected.id ? "#000000" : "var(--text-secondary)",
                      fontSize: "10px",
                      fontFamily: "var(--font-mono)",
                      border: `1px solid ${pinnedFlash && pinnedId === selected.id ? "var(--up)" : "var(--border)"}`,
                      transition: "all 0.15s",
                    }}
                    title="Open this article as a floating window on the Canvas"
                  >
                    {pinnedFlash && pinnedId === selected.id ? (
                      <>
                        <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                        Pinned
                      </>
                    ) : (
                      <>
                        <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path d="M8 4l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />
                        </svg>
                        Pin to Canvas
                      </>
                    )}
                  </button>
                )}
              </div>

              {/* Show originating feed for transparency */}
              <div className="mt-4" style={{ fontSize: "9px", color: "var(--text-muted)" }}>
                From: <span style={{ fontFamily: "var(--font-mono)" }}>{selected.source_feed_url}</span>
              </div>
            </article>
          ) : (
            <div
              className="flex flex-1 items-center justify-center uppercase"
              style={{ color: "var(--text-tertiary)", fontSize: "10px" }}
            >
              {loading ? "Loading..." : "Select a headline to read"}
            </div>
          )}
        </div>
      </div>

      {/* Status bar — with live age counter (ticks every 1s) */}
      <div
        className="shrink-0 flex items-center gap-3 px-2 h-5 uppercase"
        style={{
          background: "var(--surface-2)",
          borderTop: "1px solid var(--border)",
          fontSize: "9px",
          color: "var(--text-tertiary)",
        }}
      >
        {/* Live connection dot: pulses amber while loading, green when fresh,
            yellow when stale (>POLL interval), red on error. */}
        <span className="flex items-center gap-1.5">
          <span
            className="h-1.5 w-1.5"
            style={{
              background: error
                ? "var(--down)"
                : loading
                  ? "var(--accent)"
                  : fetchedAt && nowMs - new Date(fetchedAt).getTime() < POLL_INTERVAL_MS * 2
                    ? "var(--up)"
                    : "var(--alert)",
              animation: loading ? "pulse 1s infinite" : undefined,
            }}
          />
          <span>{loading ? "Fetching" : error ? "Error" : "Live"}</span>
        </span>
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span>
          Updated{" "}
          {fetchedAt
            ? ((age) =>
                age < 60
                  ? `${age}s ago`
                  : age < 3600
                    ? `${Math.floor(age / 60)}m ${age % 60}s ago`
                    : `${Math.floor(age / 3600)}h ago`)(
                Math.max(0, Math.floor((nowMs - new Date(fetchedAt).getTime()) / 1000))
              )
            : "—"}
        </span>
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span>{okCount} feeds OK</span>
        {failCount > 0 && (
          <>
            <span style={{ color: "var(--text-muted)" }}>·</span>
            <span style={{ color: "var(--down)" }}>{failCount} stale</span>
          </>
        )}
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span>Auto-poll 30s · Cache 60s</span>
      </div>
    </AppShell>
  );
}
