"use client";

import { useState, useMemo } from "react";
import { TopBar } from "@/components/TopBar";

/**
 * News page — Bloomberg Terminal-style feed reader.
 *
 * Layout:
 *   TopBar                                                        24px
 *   Command line header (NEWS <filter> <GO>)                      24px
 *   ┌─ Categories ──┬── Feed list ──────┬── Article preview ────┐
 *   │ MARKETS       │ 14:30 RTRS BTC…   │  Full headline         │
 *   │ REGULATORS    │ 14:22 BBG ECB…    │  Source · timestamp    │
 *   │ REGIONAL      │ 13:58 WSJ OIL…    │  Body excerpt          │
 *   │ CRYPTO        │ …                 │  [Read original ↗]     │
 *   │ TECH          │                   │                        │
 *   │ GEOPOLITICS   │                   │                        │
 *   └───────────────┴───────────────────┴────────────────────────┘
 *
 * Phase 2.1 (this file): skeleton UI with placeholder data so the
 * layout + visual language can be reviewed.
 *
 * Phase 2.2 (next): wire to /news/rss backend endpoint that fetches
 * + parses the RSS feeds catalogued in API_INTEGRATION_GUIDE.md
 * (Reuters, Bloomberg, WSJ, SEC, Fed, ECB, BBC, CoinDesk, etc.).
 */

// Mirrors the categorisation in API_INTEGRATION_GUIDE.md section 8.
const NEWS_CATEGORIES: Array<{ id: string; label: string; color: string; count: number }> = [
  { id: "markets",      label: "Markets",      color: "var(--accent)",  count: 48 },
  { id: "regulators",   label: "Regulators",   color: "var(--up)",      count: 12 },
  { id: "regional",     label: "Regional",     color: "var(--info)",    count: 23 },
  { id: "crypto",       label: "Crypto",       color: "var(--alert)",   count: 31 },
  { id: "tech",         label: "Tech",         color: "#a78bfa",        count: 19 },
  { id: "geopolitics",  label: "Geopolitics",  color: "var(--down)",    count: 15 },
];

// Sample source metadata — full list sourced at runtime from backend in Phase 2.2.
const SAMPLE_SOURCES = [
  "Reuters", "Bloomberg", "WSJ", "CNBC", "SEC", "FED",
  "ECB", "BBC", "CoinDesk", "TechCrunch",
];

// Placeholder items — replaced by real RSS aggregation in Phase 2.2.
interface NewsItem {
  id: string;
  category: string;
  source: string;
  ticker?: string;
  headline: string;
  summary: string;
  url: string;
  publishedAt: string;   // ISO 8601
}

const PLACEHOLDER_ITEMS: NewsItem[] = [
  {
    id: "p1",
    category: "markets",
    source: "RTRS",
    ticker: "BTC",
    headline: "Bitcoin climbs 2.4% as spot ETF inflows hit weekly high",
    summary: "Net inflows into US-listed spot Bitcoin ETFs topped $980m last week, the strongest five-session stretch since March, according to issuer data.",
    url: "https://example.com/1",
    publishedAt: "2026-04-22T14:30:00Z",
  },
  {
    id: "p2",
    category: "regulators",
    source: "SEC",
    headline: "SEC proposes updated disclosure rules for digital-asset intermediaries",
    summary: "The agency released a 214-page proposal covering registration, custody, and customer-fund segregation for crypto platforms operating in US markets.",
    url: "https://example.com/2",
    publishedAt: "2026-04-22T13:05:00Z",
  },
  {
    id: "p3",
    category: "markets",
    source: "BBG",
    ticker: "AAPL",
    headline: "Apple supplier orders signal muted demand ahead of June-quarter print",
    summary: "Foxconn and Pegatron reported sequential declines in March component bookings, according to supply-chain trackers.",
    url: "https://example.com/3",
    publishedAt: "2026-04-22T12:44:00Z",
  },
  {
    id: "p4",
    category: "geopolitics",
    source: "FT",
    headline: "Gulf producers discuss voluntary output adjustment ahead of OPEC+ meeting",
    summary: "Saudi Arabia and UAE officials met in Riyadh to align positions ahead of the June ministerial, sources with knowledge of the talks said.",
    url: "https://example.com/4",
    publishedAt: "2026-04-22T11:15:00Z",
  },
  {
    id: "p5",
    category: "crypto",
    source: "TBLK",
    ticker: "ETH",
    headline: "Ethereum gas fees slump to 11-month lows as L2 activity dominates",
    summary: "Daily transaction fees on Ethereum mainnet fell below $1.20 median for the first time since May, as user activity migrates to Base and Arbitrum.",
    url: "https://example.com/5",
    publishedAt: "2026-04-22T10:02:00Z",
  },
];

function formatRelative(iso: string): string {
  try {
    const ts = new Date(iso).getTime() / 1000;
    const now = Date.now() / 1000;
    const diff = now - ts;
    if (diff < 60) return "just now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  } catch {
    return iso;
  }
}

function formatTimeUTC(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toISOString().slice(11, 16);  // HH:MM
  } catch {
    return "--:--";
  }
}

export default function NewsPage() {
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string>(PLACEHOLDER_ITEMS[0]?.id ?? "");
  const [sourceFilter, setSourceFilter] = useState<string>("");

  const filtered = useMemo(() => {
    return PLACEHOLDER_ITEMS.filter((item) => {
      if (activeCategory && item.category !== activeCategory) return false;
      if (sourceFilter && !item.source.toLowerCase().includes(sourceFilter.toLowerCase())) return false;
      return true;
    });
  }, [activeCategory, sourceFilter]);

  const selected = filtered.find((i) => i.id === selectedId) ?? filtered[0] ?? null;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden" style={{ background: "var(--bg)" }}>
      <TopBar />

      {/* Command-line header — Bloomberg panel style */}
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
        <span style={{ color: "var(--text-tertiary)", fontSize: "9px", marginLeft: 8 }}>
          {filtered.length} of {PLACEHOLDER_ITEMS.length} items · placeholder data · Phase 2.2 wires real RSS
        </span>
      </div>

      {/* Main 3-column split */}
      <div className="flex flex-1 overflow-hidden">
        {/* Categories column */}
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
            className="flex items-center justify-between px-2 py-1.5 text-left font-semibold uppercase transition-colors"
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
              {PLACEHOLDER_ITEMS.length}
            </span>
          </button>
          {NEWS_CATEGORIES.map((cat) => {
            const isActive = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                onClick={() => setActiveCategory(isActive ? null : cat.id)}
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
                  <span className="h-2 w-2 shrink-0" style={{ background: cat.color }} />
                  <span>{cat.label}</span>
                </span>
                <span style={{ color: "var(--text-muted)", fontSize: "9px" }}>
                  {cat.count}
                </span>
              </button>
            );
          })}

          <div
            className="mt-4 px-2 py-1.5 font-bold uppercase tracking-wider"
            style={{ color: "var(--text-tertiary)", fontSize: "9px", borderBottom: "1px solid var(--border-subtle)" }}
          >
            Sources
          </div>
          <div className="flex flex-col" style={{ fontSize: "10px" }}>
            {SAMPLE_SOURCES.map((src) => (
              <button
                key={src}
                onClick={() => setSourceFilter(sourceFilter === src ? "" : src)}
                className="px-2 py-1 text-left uppercase hover:bg-[var(--surface-3)]"
                style={{
                  color: sourceFilter === src ? "var(--accent)" : "var(--text-tertiary)",
                }}
              >
                · {src}
              </button>
            ))}
          </div>
        </div>

        {/* Feed list */}
        <div
          className="flex w-[420px] shrink-0 flex-col overflow-y-auto"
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

          {filtered.length === 0 ? (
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
                const cat = NEWS_CATEGORIES.find((c) => c.id === item.category);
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
                        {formatTimeUTC(item.publishedAt)}
                      </span>
                      <span
                        className="shrink-0 font-bold uppercase"
                        style={{ color: cat?.color || "var(--text-tertiary)", fontSize: "10px", width: "36px" }}
                      >
                        {item.source}
                      </span>
                      <span className="min-w-0 flex-1">
                        {item.ticker && (
                          <span
                            className="mr-1 font-bold uppercase"
                            style={{ color: "var(--info)", fontSize: "10px" }}
                          >
                            {item.ticker}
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
            <article className="max-w-3xl p-4 font-sans">
              <div className="mb-2 flex items-center gap-2" style={{ fontSize: "10px" }}>
                <span
                  className="font-bold uppercase"
                  style={{ color: NEWS_CATEGORIES.find((c) => c.id === selected.category)?.color || "var(--accent)" }}
                >
                  {selected.source}
                </span>
                <span style={{ color: "var(--text-muted)" }}>·</span>
                <span style={{ color: "var(--text-tertiary)" }}>
                  {formatTimeUTC(selected.publishedAt)} UTC · {formatRelative(selected.publishedAt)}
                </span>
                {selected.ticker && (
                  <>
                    <span style={{ color: "var(--text-muted)" }}>·</span>
                    <span className="font-bold uppercase" style={{ color: "var(--info)" }}>
                      {selected.ticker}
                    </span>
                  </>
                )}
                <span style={{ color: "var(--text-muted)" }}>·</span>
                <span className="uppercase" style={{ color: "var(--text-tertiary)" }}>
                  {NEWS_CATEGORIES.find((c) => c.id === selected.category)?.label}
                </span>
              </div>

              <h1
                className="mb-3 font-bold leading-tight"
                style={{ color: "var(--text-primary)", fontSize: "18px", fontFamily: "var(--font-sans)" }}
              >
                {selected.headline}
              </h1>

              <p
                className="leading-relaxed"
                style={{ color: "var(--text-secondary)", fontSize: "13px", fontFamily: "var(--font-sans)" }}
              >
                {selected.summary}
              </p>

              <a
                href={selected.url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold uppercase transition-colors"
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

              {/* Placeholder notice */}
              <div
                className="mt-6 border-l-2 p-3"
                style={{ borderColor: "var(--alert)", background: "rgba(255, 214, 0, 0.04)", fontSize: "10px", fontFamily: "var(--font-mono)" }}
              >
                <div className="font-bold uppercase" style={{ color: "var(--alert)" }}>Placeholder Data</div>
                <p className="mt-1" style={{ color: "var(--text-secondary)" }}>
                  Phase 2.2 will wire this page to a backend <code>/news/rss</code> endpoint that
                  aggregates real feeds from Reuters, Bloomberg, WSJ, SEC, Fed, ECB, BBC,
                  CoinDesk, and other sources listed in the API integration guide. Expect real
                  data within the next commit.
                </p>
              </div>
            </article>
          ) : (
            <div
              className="flex flex-1 items-center justify-center uppercase"
              style={{ color: "var(--text-tertiary)", fontSize: "10px" }}
            >
              Select a headline to read
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
