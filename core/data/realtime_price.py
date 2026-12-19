"""
Realtime price fetcher — queries the best available quote source for a
given symbol and returns (price, source, fetched_at).

Why not just use the last bar's close?

    The historical OHLC bars fed to predict_analysis are typically 15-30
    minutes stale (yfinance delay) or rate-limited to 1m candles (ccxt).
    For a reasoning-heavy skill that takes 30-60s to run, that's enough
    drift to let agents quote a price that no longer exists — and when
    the model hallucinates "BTC at $62k" during a run where the real
    price is $64k the downstream report is instantly obsolete.

    This module fetches the *current* tick right before the debate
    starts. The orchestrator wires the returned number into the agents'
    context as the canonical "current_price", overriding whatever
    `closes[-1]` would have given them.

Provider routing mirrors core.data.fetcher.detect_provider but uses
the cheapest / most-realtime endpoint per provider:

    - ccxt / binance → fetch_ticker  (~100 ms, live tick)
    - yfinance       → 1m bars, last close  (~delayed but ok as fallback)

Every path is wrapped in a short timeout so a dead upstream never
blocks the user's debate by more than ~2 seconds.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Optional

from core.data.fetcher import detect_provider, _normalize_ccxt_symbol


@dataclass
class RealtimeQuote:
    """A single price tick tagged with where it came from."""
    price: float
    source: str          # e.g. "binance", "yfinance"
    fetched_at: float    # unix seconds
    symbol: str          # echoed back for logs / prompts


def fetch_realtime_price(symbol: str, timeout_s: float = 2.5) -> Optional[RealtimeQuote]:
    """
    Return the latest tradable price for `symbol`, or None if every
    provider fails / times out. NEVER raises — callers can treat the
    return as "we tried and came up empty, keep going with the last
    bar close" without a try/except wrapper.
    """
    if not symbol:
        return None
    provider = detect_provider(symbol)
    deadline = time.monotonic() + timeout_s

    if provider == "ccxt":
        q = _ccxt_quote(symbol, deadline)
        if q is not None:
            return q
        # Fall through to yfinance as a secondary attempt
        return _yf_quote(symbol, deadline)

    # yfinance primary
    q = _yf_quote(symbol, deadline)
    if q is not None:
        return q
    return _ccxt_quote(symbol, deadline)


def _time_left(deadline: float) -> float:
    return max(0.0, deadline - time.monotonic())


def _ccxt_quote(symbol: str, deadline: float) -> Optional[RealtimeQuote]:
    if _time_left(deadline) <= 0.0:
        return None
    try:
        import ccxt  # type: ignore
    except Exception:
        return None
    try:
        pair = _normalize_ccxt_symbol(symbol)
        exchange = ccxt.binance({"enableRateLimit": True, "timeout": int(_time_left(deadline) * 1000)})
        ticker = exchange.fetch_ticker(pair)
        last = ticker.get("last") or ticker.get("close") or ticker.get("bid")
        if last is None:
            return None
        return RealtimeQuote(
            price=float(last),
            source="binance",
            fetched_at=time.time(),
            symbol=symbol,
        )
    except Exception:
        return None


def _yf_quote(symbol: str, deadline: float) -> Optional[RealtimeQuote]:
    if _time_left(deadline) <= 0.0:
        return None
    try:
        import yfinance as yf  # type: ignore
    except Exception:
        return None
    try:
        ticker = yf.Ticker(symbol)
        # fast_info is the cheap path (no earnings / options scrape);
        # .last_price returns the most recent trade tick available
        # to yfinance's free feed.
        fi = getattr(ticker, "fast_info", None)
        last = None
        if fi is not None:
            last = getattr(fi, "last_price", None) or fi.get("last_price", None) if hasattr(fi, "get") else None
        if last is None:
            # Fallback: 1d of 1m bars and take the last close.
            hist = ticker.history(period="1d", interval="1m", auto_adjust=False, prepost=True)
            if hist is not None and len(hist) > 0:
                last = float(hist["Close"].iloc[-1])
        if last is None:
            return None
        return RealtimeQuote(
            price=float(last),
            source="yfinance",
            fetched_at=time.time(),
            symbol=symbol,
        )
    except Exception:
        return None
