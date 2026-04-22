"""
News router — aggregates RSS feeds into a single unified stream for the
frontend News page.

Flow:
  Frontend (/news page) -> GET /news/rss?category=markets
                        -> parse each feed URL for the category in
                           parallel via feedparser
                        -> normalize + dedupe + sort
                        -> return NewsItem[]

Caching:
  In-memory TTL cache (5 min default) — RSS feeds don't update faster
  than that in practice, and DuckDuckGo-style rate-limiting hostility
  from aggregators is possible if we hammer. Key = category.

Failure modes:
  Any individual feed failing (network error, malformed XML) is logged
  and skipped. The aggregator never raises — it returns whatever it
  could fetch, with a per-feed status in the response so the UI can
  show "2/8 sources stale".

Feed catalogue sourced from API_INTEGRATION_GUIDE.md section 8.
Curated to the most reliable subset per category.
"""

from __future__ import annotations

import asyncio
import re
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import feedparser
from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

router = APIRouter(prefix="/news", tags=["news"])


# ─── Feed catalogue ─────────────────────────────────────────────────────────
# Curated subset of API_INTEGRATION_GUIDE.md section 8. Each entry:
#   (url, source_short_name, category). Short name shows up in the UI
#   as the 3-5 letter tag next to the timestamp (RTRS, BBG, WSJ, etc).
# Order within a category determines default ranking when timestamps tie.

FEEDS: List[Tuple[str, str, str]] = [
    # ─── Markets ────────────────────────────────────────────────────
    ("https://feeds.reuters.com/reuters/businessNews",           "RTRS", "markets"),
    ("https://feeds.reuters.com/reuters/financialsNews",         "RTRS", "markets"),
    ("https://feeds.bloomberg.com/markets/news.rss",             "BBG",  "markets"),
    ("https://feeds.a.dj.com/rss/RSSMarketsMain.xml",            "WSJ",  "markets"),
    ("https://feeds.marketwatch.com/marketwatch/topstories/",    "MKTW", "markets"),
    ("https://www.investing.com/rss/news.rss",                   "INVT", "markets"),

    # ─── Regulators / Central Banks ─────────────────────────────────
    ("https://www.sec.gov/news/pressreleases.rss",               "SEC",  "regulators"),
    ("https://www.federalreserve.gov/feeds/press_all.xml",       "FED",  "regulators"),
    ("https://www.bankofengland.co.uk/rss/news",                 "BOE",  "regulators"),
    ("https://www.imf.org/en/News/rss?language=eng",             "IMF",  "regulators"),

    # ─── Regional ───────────────────────────────────────────────────
    ("https://www.scmp.com/rss/91/feed",                         "SCMP", "regional"),
    ("https://asia.nikkei.com/rss/feed/nar",                     "NKEI", "regional"),
    ("https://www.livemint.com/rss/markets",                     "MINT", "regional"),
    ("https://economictimes.indiatimes.com/rssfeedstopstories.cms", "ET", "regional"),
    ("http://feeds.bbci.co.uk/news/business/rss.xml",            "BBC",  "regional"),

    # ─── Crypto ─────────────────────────────────────────────────────
    ("https://www.coindesk.com/arc/outboundfeeds/rss/",          "CDSK", "crypto"),
    ("https://cointelegraph.com/rss",                            "CTEL", "crypto"),
    ("https://www.theblock.co/rss.xml",                          "TBLK", "crypto"),
    ("https://decrypt.co/feed",                                  "DCRY", "crypto"),

    # ─── Tech ───────────────────────────────────────────────────────
    ("https://techcrunch.com/feed/",                             "TCR",  "tech"),
    ("https://www.wired.com/feed/rss",                           "WRD",  "tech"),
    ("https://feeds.arstechnica.com/arstechnica/index",          "ARS",  "tech"),
    ("https://www.theverge.com/rss/index.xml",                   "VRG",  "tech"),
    ("https://hnrss.org/frontpage",                              "HN",   "tech"),

    # ─── Geopolitics ────────────────────────────────────────────────
    ("https://foreignpolicy.com/feed/",                          "FP",   "geopolitics"),
    ("https://www.defenseone.com/rss/",                          "DFO",  "geopolitics"),
    ("https://www.aljazeera.com/xml/rss/all.xml",                "AJZ",  "geopolitics"),
    ("https://feeds.reuters.com/Reuters/worldNews",              "RTRS", "geopolitics"),
]

# Mnemonic list of valid categories. Used to validate query params.
CATEGORIES: List[str] = sorted({c for _, _, c in FEEDS})


# ─── Response models ────────────────────────────────────────────────────────


class NewsItem(BaseModel):
    """One news headline — the UI-facing shape."""
    id: str
    source: str               # Short mnemonic (RTRS, BBG, SEC...)
    source_feed_url: str      # The RSS URL it came from
    category: str             # markets | regulators | regional | crypto | tech | geopolitics
    headline: str
    summary: str              # Short text extracted from <description>
    url: str                  # Link to original article
    published_at: str         # ISO 8601 UTC
    published_unix: int       # Unix seconds for sorting
    tickers: List[str] = Field(default_factory=list)


class FeedStatus(BaseModel):
    """Status of one RSS source on the last fetch."""
    url: str
    source: str
    category: str
    ok: bool
    item_count: int = 0
    error: Optional[str] = None


class NewsFeedResponse(BaseModel):
    """The /news/rss endpoint response."""
    items: List[NewsItem]
    statuses: List[FeedStatus]
    total_items: int
    cached: bool
    fetched_at: str
    categories: List[str]


# ─── Cache ──────────────────────────────────────────────────────────────────
# Simple module-level TTL cache. Fine for a single-process backend; if
# this ever needs to scale to multiple workers, move to Redis.
#
# TTL = 60s. RSS feeds rarely update faster than that and most
# publishers block clients that poll harder. The frontend can force
# a cache bypass with ?nocache=true when the user hits refresh.

_CACHE_TTL_S: float = 60.0
_cache: Dict[str, Tuple[float, NewsFeedResponse]] = {}


def _cache_get(key: str) -> Optional[NewsFeedResponse]:
    entry = _cache.get(key)
    if entry is None:
        return None
    ts, value = entry
    if time.time() - ts > _CACHE_TTL_S:
        _cache.pop(key, None)
        return None
    return value


def _cache_set(key: str, value: NewsFeedResponse) -> None:
    _cache[key] = (time.time(), value)


# ─── RSS parsing helpers ────────────────────────────────────────────────────


# US equity tickers: 1-5 uppercase letters, often prefixed with $ in
# headlines. Crypto 3-4 letters. Case-sensitive match — real tickers
# are uppercase in real headlines, which keeps "after" / "rose" /
# "earnings" out of the capture even when they appear next to a ticker.
_TICKER_RE = re.compile(
    r"(?:\$([A-Z]{1,5})\b)"                # $AAPL — always a ticker
    r"|(?:\b([A-Z]{2,5})\b(?=\s+(?:stock|shares|Inc|Corp|Ltd|PLC|ETF|rose|fell|jumped|dropped|earnings|reports|files|announces)))",
)

# Words to reject even if they match the ticker regex (too common or
# contextual noise). Narrower than before — just the acronyms that
# genuinely look like tickers (US, UK, EU, CEO, etc.), not every
# uppercase-ish word.
_TICKER_STOPWORDS = {
    "US", "UK", "EU", "UN", "USA",
    "CEO", "CFO", "COO", "CTO", "IPO", "IPO",
    "USD", "EUR", "JPY", "GBP", "CNY",
    "GDP", "CPI", "PPI", "FOMC", "ETF", "AI", "AML",
}


def _extract_tickers(text: str, limit: int = 3) -> List[str]:
    """Pull plausible tickers from a headline. Conservative — false negatives
    over false positives. Returns uppercase, deduped, max `limit`."""
    found: List[str] = []
    seen: set = set()
    for m in _TICKER_RE.finditer(text or ""):
        candidate = (m.group(1) or m.group(2) or "").upper()
        if not candidate:
            continue
        if candidate in _TICKER_STOPWORDS:
            continue
        if candidate in seen:
            continue
        seen.add(candidate)
        found.append(candidate)
        if len(found) >= limit:
            break
    return found


def _clean_summary(raw: str, max_chars: int = 400) -> str:
    """Strip HTML tags from <description> and cap length."""
    if not raw:
        return ""
    # Fast path: strip tags with BeautifulSoup (already a dep)
    try:
        from bs4 import BeautifulSoup
        text = BeautifulSoup(raw, "html.parser").get_text(separator=" ", strip=True)
    except Exception:
        # Fallback — simple regex strip
        text = re.sub(r"<[^>]+>", "", raw)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:max_chars]


def _normalise_item(
    entry: Any,
    source: str,
    feed_url: str,
    category: str,
) -> Optional[NewsItem]:
    """Convert a feedparser entry into a NewsItem. Drops entries with
    no usable title or link. Robust to missing fields."""
    title = (getattr(entry, "title", "") or "").strip()
    link = (getattr(entry, "link", "") or "").strip()
    if not title or not link:
        return None

    summary_raw = (
        getattr(entry, "summary", "")
        or getattr(entry, "description", "")
        or ""
    )
    summary = _clean_summary(summary_raw)

    # Published timestamp — feedparser parses to time.struct_time in
    # `published_parsed`. Falls back to `updated_parsed`, then `now`.
    pub_struct = getattr(entry, "published_parsed", None) or getattr(entry, "updated_parsed", None)
    if pub_struct:
        try:
            pub_unix = int(time.mktime(pub_struct))
        except Exception:
            pub_unix = int(time.time())
    else:
        pub_unix = int(time.time())
    pub_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(pub_unix))

    # Stable id = hash(source + link). Lets the frontend dedupe across
    # re-fetches without changing which item is "selected".
    import hashlib
    item_id = hashlib.sha1(f"{source}|{link}".encode("utf-8")).hexdigest()[:16]

    tickers = _extract_tickers(title)

    return NewsItem(
        id=item_id,
        source=source,
        source_feed_url=feed_url,
        category=category,
        headline=title,
        summary=summary,
        url=link,
        published_at=pub_iso,
        published_unix=pub_unix,
        tickers=tickers,
    )


def _fetch_one_feed(url: str, source: str, category: str, timeout_s: float = 8.0) -> Tuple[List[NewsItem], FeedStatus]:
    """Fetch + parse one RSS feed. Never raises — returns empty list +
    error status on any failure."""
    try:
        # feedparser doesn't have a timeout arg directly; we use
        # requests to enforce one, then feed the response body in.
        import requests
        resp = requests.get(
            url,
            timeout=timeout_s,
            headers={
                "User-Agent": "VibeTrade/1.0 (+https://github.com/spyderweb47/Vibe-Trade)",
                "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml",
            },
        )
        resp.raise_for_status()
        parsed = feedparser.parse(resp.content)

        items: List[NewsItem] = []
        for entry in parsed.entries[:50]:  # cap per feed — 50 is plenty
            item = _normalise_item(entry, source, url, category)
            if item is not None:
                items.append(item)

        return items, FeedStatus(
            url=url, source=source, category=category,
            ok=True, item_count=len(items),
        )
    except Exception as exc:  # noqa: BLE001 — we want to swallow everything
        return [], FeedStatus(
            url=url, source=source, category=category,
            ok=False, error=f"{type(exc).__name__}: {str(exc)[:180]}",
        )


async def _fetch_all(feeds: List[Tuple[str, str, str]]) -> Tuple[List[NewsItem], List[FeedStatus]]:
    """Fetch every feed in parallel via thread pool (feedparser is sync)."""
    loop = asyncio.get_running_loop()
    tasks = [
        loop.run_in_executor(None, _fetch_one_feed, url, src, cat)
        for url, src, cat in feeds
    ]
    results = await asyncio.gather(*tasks, return_exceptions=True)

    all_items: List[NewsItem] = []
    all_statuses: List[FeedStatus] = []
    for i, r in enumerate(results):
        if isinstance(r, BaseException):
            url, src, cat = feeds[i]
            all_statuses.append(FeedStatus(
                url=url, source=src, category=cat,
                ok=False, error=f"{type(r).__name__}: {str(r)[:120]}",
            ))
            continue
        items, status = r  # type: ignore[misc]
        all_items.extend(items)
        all_statuses.append(status)

    # Sort newest-first. Dedupe by id (same article often syndicated
    # through multiple feeds). Keep the first occurrence — stable order.
    all_items.sort(key=lambda it: it.published_unix, reverse=True)
    seen_ids: set = set()
    deduped: List[NewsItem] = []
    for it in all_items:
        if it.id in seen_ids:
            continue
        seen_ids.add(it.id)
        deduped.append(it)
    return deduped, all_statuses


# ─── Endpoints ──────────────────────────────────────────────────────────────


@router.get("/rss", response_model=NewsFeedResponse)
async def get_news(
    category: Optional[str] = Query(
        default=None,
        description=f"Filter by category. Valid values: {', '.join(CATEGORIES)}. Omit for all.",
    ),
    limit: int = Query(default=100, ge=1, le=500),
    source: Optional[str] = Query(
        default=None,
        description="Filter by source mnemonic (e.g. RTRS, BBG). Case-insensitive.",
    ),
    nocache: bool = Query(default=False, description="Bypass the 5-min TTL cache"),
) -> NewsFeedResponse:
    """Aggregate + return news items, optionally filtered by category and source."""
    # Cache key is the category only — source + limit filters are
    # applied client-side from the cached full category payload.
    cache_key = category or "__all__"

    if not nocache:
        cached = _cache_get(cache_key)
        if cached is not None:
            # Apply source / limit filters on the cached data
            items = cached.items
            if source:
                s = source.upper()
                items = [it for it in items if it.source.upper() == s]
            items = items[:limit]
            return NewsFeedResponse(
                items=items,
                statuses=cached.statuses,
                total_items=len(items),
                cached=True,
                fetched_at=cached.fetched_at,
                categories=CATEGORIES,
            )

    # Cache miss → fetch
    feeds_to_fetch = (
        [(u, s, c) for u, s, c in FEEDS if c == category]
        if category and category in CATEGORIES
        else FEEDS
    )
    items, statuses = await _fetch_all(feeds_to_fetch)

    fetched_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    full_response = NewsFeedResponse(
        items=items,
        statuses=statuses,
        total_items=len(items),
        cached=False,
        fetched_at=fetched_at,
        categories=CATEGORIES,
    )
    _cache_set(cache_key, full_response)

    # Apply source / limit filters for this response (cache holds the full)
    filtered = items
    if source:
        s = source.upper()
        filtered = [it for it in filtered if it.source.upper() == s]
    filtered = filtered[:limit]

    return NewsFeedResponse(
        items=filtered,
        statuses=statuses,
        total_items=len(filtered),
        cached=False,
        fetched_at=fetched_at,
        categories=CATEGORIES,
    )


@router.get("/categories", response_model=List[str])
async def get_categories() -> List[str]:
    """Return the list of valid category slugs."""
    return CATEGORIES


@router.post("/cache/clear")
async def clear_cache() -> Dict[str, Any]:
    """Nuke the RSS cache — next /rss call will re-fetch everything."""
    keys = list(_cache.keys())
    _cache.clear()
    return {"cleared": keys, "count": len(keys)}
