"use client";

import type { ChartWindow } from "@/types";
import { handleExternalClick } from "@/lib/openExternal";

type NewsItem = NonNullable<ChartWindow["newsItem"]>;

/**
 * Body renderer for a news-kind Canvas window. Receives the pinned
 * NewsItem via props (stored inside the window) so the article
 * survives unmounting the News page.
 *
 * Chrome (title bar, drag handle, expand button) lives in the parent
 * ChartWindow component. This file owns only the article body.
 */
export function NewsArticleWindow({ item }: { item: NewsItem }) {
  return (
    <article className="h-full w-full overflow-y-auto p-4" style={{ background: "var(--surface)" }}>
      {/* Meta row */}
      <div className="mb-2 flex flex-wrap items-center gap-2" style={{ fontSize: "10px" }}>
        <span className="font-bold uppercase" style={{ color: "var(--accent)" }}>
          {item.source}
        </span>
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span style={{ color: "var(--text-tertiary)" }}>
          {formatTimeUTC(item.published_at)} UTC · {formatRelative(item.published_unix)}
        </span>
        {item.tickers && item.tickers.length > 0 && (
          <>
            <span style={{ color: "var(--text-muted)" }}>·</span>
            <span className="font-bold uppercase" style={{ color: "var(--info)" }}>
              {item.tickers.join(" ")}
            </span>
          </>
        )}
        <span style={{ color: "var(--text-muted)" }}>·</span>
        <span className="uppercase" style={{ color: "var(--text-tertiary)" }}>
          {item.category}
        </span>
      </div>

      {/* Headline — use humanist sans for long-form reading */}
      <h1
        className="mb-3 font-bold leading-tight font-sans"
        style={{ color: "var(--text-primary)", fontSize: "16px" }}
      >
        {item.headline}
      </h1>

      {item.summary && (
        <p
          className="leading-relaxed font-sans"
          style={{ color: "var(--text-secondary)", fontSize: "12px" }}
        >
          {item.summary}
        </p>
      )}

      {/* External link */}
      <a
        href={item.url}
        target="_blank"
        rel="noopener noreferrer"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={handleExternalClick(item.url)}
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

      {item.source_feed_url && (
        <div className="mt-4" style={{ fontSize: "9px", color: "var(--text-muted)" }}>
          From: <span style={{ fontFamily: "var(--font-mono)" }}>{item.source_feed_url}</span>
        </div>
      )}
    </article>
  );
}

function formatTimeUTC(iso: string): string {
  try {
    return new Date(iso).toISOString().slice(11, 16);
  } catch {
    return "--:--";
  }
}
function formatRelative(unixSec: number): string {
  const diff = Date.now() / 1000 - unixSec;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}
