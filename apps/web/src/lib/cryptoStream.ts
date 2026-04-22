/**
 * Binance WebSocket live quote stream.
 *
 * Binance publishes free, real-time 24h rolling ticker data over
 * `wss://stream.binance.com:9443/stream`. We open ONE connection for the
 * whole app and multiplex subscriptions — every crypto widget on the
 * dashboard reads from the same socket.
 *
 * Symbol normalisation:
 *   Internal symbol format is yfinance-style (BTC-USD, ETH-USD, ...).
 *   Binance uses lowercase USDT pairs (btcusdt, ethusdt, ...).
 *   `toBinanceSymbol()` maps between them. `isCryptoSymbol()` decides
 *   whether a given internal symbol is routable to Binance at all —
 *   non-matching symbols (AAPL, ^GSPC, GC=F) fall through to the
 *   polling path in widgets.tsx.
 *
 * Stream shape (from Binance):
 *   {
 *     "stream": "btcusdt@ticker",
 *     "data": {
 *       "s": "BTCUSDT",         // symbol
 *       "c": "68432.50",         // last price (close)
 *       "o": "67607.10",         // 24h open
 *       "h": "69100.00",         // 24h high
 *       "l": "67200.00",         // 24h low
 *       "v": "23451.234",        // 24h volume (base asset)
 *       "P": "1.22",             // 24h price change %
 *       "p": "825.40"            // 24h price change (absolute)
 *     }
 *   }
 *
 * We translate that into the same QuoteSnapshot shape the widgets
 * already consume via useQuote, so crypto / stock widgets look
 * identical even though the data path is different.
 */

import type { FetchedDataset } from "./api";
import type { OHLCBar } from "@/types";

// ─── Symbol routing ─────────────────────────────────────────────────────

// Mapping for symbols that don't follow the XXX-USD pattern.
const CUSTOM_MAP: Record<string, string> = {
  // Add overrides here if needed. Default is just strip "-USD" and
  // append "usdt".
};

export function isCryptoSymbol(symbol: string): boolean {
  if (!symbol) return false;
  const s = symbol.toUpperCase();
  if (CUSTOM_MAP[s]) return true;
  // Common patterns Binance serves: BTC-USD, ETH-USD, SOL-USD, ...
  return /^[A-Z0-9]{2,10}-USD(?:T)?$/.test(s);
}

export function toBinanceSymbol(symbol: string): string | null {
  const s = symbol.toUpperCase();
  if (CUSTOM_MAP[s]) return CUSTOM_MAP[s].toLowerCase();
  const m = s.match(/^([A-Z0-9]{2,10})-USD(?:T)?$/);
  if (!m) return null;
  return `${m[1]}usdt`.toLowerCase();
}

// ─── Stream types ───────────────────────────────────────────────────────

interface BinanceTicker {
  s: string;   // BTCUSDT
  c: string;   // last price
  o: string;   // 24h open
  h: string;   // 24h high
  l: string;   // 24h low
  v: string;   // 24h volume
  P: string;   // 24h change %
  p: string;   // 24h change absolute
}

export interface LiveTick {
  symbol: string;              // original (BTC-USD)
  last: number;
  open24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  changePct24h: number;
  changeAbs24h: number;
  fetchedAt: number;
}

type Listener = (tick: LiveTick) => void;

// ─── Stream manager ─────────────────────────────────────────────────────

const STREAM_URL = "wss://stream.binance.com:9443/stream";

// Symbol (yfinance format) → listeners subscribed to it
const _listeners = new Map<string, Set<Listener>>();
// Last tick per symbol so a late subscriber can get the most recent price
// without waiting for the next push.
const _lastTick = new Map<string, LiveTick>();

let _ws: WebSocket | null = null;
let _wsOpen = false;
let _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let _reconnectAttempts = 0;
let _pendingSubs: Set<string> = new Set();   // binance symbols to subscribe on open

function _buildStreamUrl(symbols: string[]): string {
  const streams = symbols.map((s) => `${s}@ticker`).join("/");
  return `${STREAM_URL}?streams=${streams}`;
}

function _allBinanceSymbols(): string[] {
  const out: string[] = [];
  for (const symbol of _listeners.keys()) {
    const bin = toBinanceSymbol(symbol);
    if (bin) out.push(bin);
  }
  return out;
}

function _notify(symbol: string, tick: LiveTick) {
  _lastTick.set(symbol, tick);
  const subs = _listeners.get(symbol);
  if (subs) subs.forEach((fn) => fn(tick));
}

function _handleMessage(raw: string) {
  let parsed: { stream?: string; data?: BinanceTicker };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  const data = parsed.data;
  if (!data || !data.s) return;

  // Reverse map: btcusdt → BTC-USD
  const binSym = data.s.toLowerCase();
  if (!binSym.endsWith("usdt")) return;
  const base = binSym.slice(0, -4).toUpperCase();
  const internal = `${base}-USD`;

  const tick: LiveTick = {
    symbol: internal,
    last: Number(data.c),
    open24h: Number(data.o),
    high24h: Number(data.h),
    low24h: Number(data.l),
    volume24h: Number(data.v),
    changePct24h: Number(data.P),
    changeAbs24h: Number(data.p),
    fetchedAt: Date.now(),
  };
  _notify(internal, tick);
}

function _openSocket() {
  if (typeof window === "undefined") return;
  if (_ws && (_ws.readyState === WebSocket.OPEN || _ws.readyState === WebSocket.CONNECTING)) return;

  const symbols = _allBinanceSymbols();
  if (symbols.length === 0) return;

  const url = _buildStreamUrl(symbols);
  console.log(`[crypto-stream] opening WS with ${symbols.length} symbol(s): ${symbols.join(", ")}`);
  const ws = new WebSocket(url);
  _ws = ws;
  _wsOpen = false;

  ws.onopen = () => {
    _wsOpen = true;
    _reconnectAttempts = 0;
    console.log("[crypto-stream] connected");
    // If any subs were added while connecting, send a SUBSCRIBE frame
    if (_pendingSubs.size > 0) {
      ws.send(JSON.stringify({
        method: "SUBSCRIBE",
        params: Array.from(_pendingSubs).map((s) => `${s}@ticker`),
        id: Date.now(),
      }));
      _pendingSubs.clear();
    }
  };

  ws.onmessage = (e) => _handleMessage(String(e.data));

  ws.onerror = (e) => {
    console.warn("[crypto-stream] error", e);
  };

  ws.onclose = () => {
    _wsOpen = false;
    console.log("[crypto-stream] closed");
    _ws = null;
    // Reconnect with exponential backoff — cap at 30s.
    if (_listeners.size > 0) {
      _reconnectAttempts++;
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(_reconnectAttempts, 5));
      console.log(`[crypto-stream] reconnecting in ${delay}ms (attempt ${_reconnectAttempts})`);
      if (_reconnectTimer) clearTimeout(_reconnectTimer);
      _reconnectTimer = setTimeout(() => { _openSocket(); }, delay);
    }
  };
}

function _closeSocketIfIdle() {
  if (_listeners.size === 0 && _ws) {
    console.log("[crypto-stream] no subscribers, closing");
    _ws.close();
    _ws = null;
  }
}

/**
 * Subscribe to live ticks for one symbol. Returns unsubscribe fn.
 * First subscriber opens the WS; last unsubscriber closes it.
 */
export function subscribeLive(symbol: string, listener: Listener): () => void {
  const binSym = toBinanceSymbol(symbol);
  if (!binSym) {
    throw new Error(`Not a crypto symbol routable to Binance: ${symbol}`);
  }

  let subs = _listeners.get(symbol);
  const wasEmpty = !subs || subs.size === 0;
  if (!subs) {
    subs = new Set();
    _listeners.set(symbol, subs);
  }
  subs.add(listener);

  // If we already have a cached tick for this symbol, fire it
  // immediately so new subscribers don't have to wait for the next
  // WS push.
  const cached = _lastTick.get(symbol);
  if (cached) listener(cached);

  // Connect / add to subscription
  if (!_ws) {
    _openSocket();
  } else if (wasEmpty) {
    // Socket already open for other symbols — SUBSCRIBE to this new one
    if (_wsOpen) {
      _ws.send(JSON.stringify({
        method: "SUBSCRIBE",
        params: [`${binSym}@ticker`],
        id: Date.now(),
      }));
    } else {
      // WS is still opening — queue for onopen
      _pendingSubs.add(binSym);
    }
  }

  return () => {
    const set = _listeners.get(symbol);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) {
      _listeners.delete(symbol);
      _lastTick.delete(symbol);
      // Unsubscribe on the server side
      if (_ws && _wsOpen) {
        try {
          _ws.send(JSON.stringify({
            method: "UNSUBSCRIBE",
            params: [`${binSym}@ticker`],
            id: Date.now(),
          }));
        } catch {
          /* socket may already be closing */
        }
      }
      _closeSocketIfIdle();
    }
  };
}

/* ─── Adapt LiveTick to the FetchedDataset shape widgets expect ─────── */
// Synthesise a 2-bar "dataset" so the existing widget code (which reads
// data.bars[-1].close etc.) works without changes.

/* ─── Kline (candle) stream — for live Chart updates ───────────────── */
// Binance publishes per-interval candle updates on kline streams.
// Each message carries the CURRENT candle — `x: true` means the
// candle just closed and the next push will be a new interval.
// We use this to tick the last bar on a chart in real time.
//
// Stream URL shape: wss://.../ws/<symbol>@kline_<interval>
//   Example: wss://stream.binance.com:9443/ws/btcusdt@kline_1m

interface BinanceKline {
  t: number;    // kline open time (unix ms)
  T: number;    // kline close time (unix ms)
  s: string;    // symbol, e.g. "BTCUSDT"
  i: string;    // interval, e.g. "1m"
  o: string;    // open
  h: string;    // high
  l: string;    // low
  c: string;    // close
  v: string;    // base-asset volume
  x: boolean;   // is this kline closed (final)
}

interface BinanceKlineMessage {
  e: string;    // event type: "kline"
  s: string;    // symbol
  k: BinanceKline;
}

export interface LiveKline {
  symbol: string;       // original (BTC-USD)
  interval: string;     // e.g. "1m"
  time: number;         // kline open time in unix SECONDS (chart convention)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;      // true when this kline is final (next push opens a new bar)
}

type KlineListener = (bar: LiveKline) => void;

// Binance-supported intervals. If the user's dataset timeframe isn't
// on this list, we can't provide a live feed.
const SUPPORTED_INTERVALS = new Set([
  "1s", "1m", "3m", "5m", "15m", "30m",
  "1h", "2h", "4h", "6h", "8h", "12h",
  "1d", "3d", "1w", "1M",
]);

export function isSupportedKlineInterval(interval: string): boolean {
  return SUPPORTED_INTERVALS.has(interval);
}

// Per-(symbol, interval) state. One WebSocket each — simpler than
// multiplexing kline streams alongside the ticker multiplex.
interface KlineState {
  ws: WebSocket | null;
  listeners: Set<KlineListener>;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempts: number;
}
const _klineState = new Map<string, KlineState>();

function _klineKey(symbol: string, interval: string): string {
  return `${toBinanceSymbol(symbol)}@${interval}`;
}

function _openKlineSocket(symbol: string, interval: string): void {
  if (typeof window === "undefined") return;
  const binSym = toBinanceSymbol(symbol);
  if (!binSym) return;
  if (!SUPPORTED_INTERVALS.has(interval)) return;

  const key = _klineKey(symbol, interval);
  const state = _klineState.get(key);
  if (!state) return;
  if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) return;

  const url = `wss://stream.binance.com:9443/ws/${binSym}@kline_${interval}`;
  console.log(`[crypto-kline] opening WS ${binSym} ${interval}`);
  const ws = new WebSocket(url);
  state.ws = ws;

  ws.onopen = () => {
    state.reconnectAttempts = 0;
    console.log(`[crypto-kline] connected ${binSym} ${interval}`);
  };

  ws.onmessage = (e) => {
    let parsed: BinanceKlineMessage;
    try {
      parsed = JSON.parse(String(e.data));
    } catch { return; }
    const k = parsed.k;
    if (!k) return;
    const bar: LiveKline = {
      symbol,
      interval,
      time: Math.floor(k.t / 1000),  // ms → sec
      open: Number(k.o),
      high: Number(k.h),
      low: Number(k.l),
      close: Number(k.c),
      volume: Number(k.v),
      closed: Boolean(k.x),
    };
    state.listeners.forEach((fn) => fn(bar));
  };

  ws.onerror = (e) => {
    console.warn(`[crypto-kline] error ${binSym} ${interval}`, e);
  };

  ws.onclose = () => {
    console.log(`[crypto-kline] closed ${binSym} ${interval}`);
    state.ws = null;
    if (state.listeners.size > 0) {
      state.reconnectAttempts++;
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(state.reconnectAttempts, 5));
      console.log(`[crypto-kline] reconnecting ${binSym} in ${delay}ms (attempt ${state.reconnectAttempts})`);
      if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
      state.reconnectTimer = setTimeout(() => _openKlineSocket(symbol, interval), delay);
    }
  };
}

/**
 * Subscribe to live kline (candle) updates for a symbol at an interval.
 * Returns an unsubscribe function. First subscriber opens the WS;
 * last unsubscriber closes it.
 *
 * Returns null if the symbol isn't routable to Binance or the
 * interval isn't supported. Callers should show "realtime not
 * available" UI in that case.
 */
export function subscribeLiveKline(
  symbol: string,
  interval: string,
  listener: KlineListener,
): (() => void) | null {
  const binSym = toBinanceSymbol(symbol);
  if (!binSym) return null;
  if (!SUPPORTED_INTERVALS.has(interval)) return null;

  const key = _klineKey(symbol, interval);
  let state = _klineState.get(key);
  if (!state) {
    state = {
      ws: null,
      listeners: new Set(),
      reconnectTimer: null,
      reconnectAttempts: 0,
    };
    _klineState.set(key, state);
  }
  state.listeners.add(listener);
  if (!state.ws) _openKlineSocket(symbol, interval);

  return () => {
    const s = _klineState.get(key);
    if (!s) return;
    s.listeners.delete(listener);
    if (s.listeners.size === 0) {
      if (s.reconnectTimer) { clearTimeout(s.reconnectTimer); s.reconnectTimer = null; }
      if (s.ws) {
        try { s.ws.close(); } catch { /* ignore */ }
      }
      _klineState.delete(key);
    }
  };
}


export function tickToDataset(tick: LiveTick): FetchedDataset {
  // Bar 0 = synthetic 24h-open anchor
  // Bar 1 = current tick
  const bars: OHLCBar[] = [
    {
      time: Math.floor(tick.fetchedAt / 1000) - 86400,
      open: tick.open24h,
      high: tick.open24h,
      low: tick.open24h,
      close: tick.open24h,
      volume: 0,
    },
    {
      time: Math.floor(tick.fetchedAt / 1000),
      open: tick.open24h,
      high: tick.high24h,
      low: tick.low24h,
      close: tick.last,
      volume: tick.volume24h,
    },
  ];
  return {
    symbol: tick.symbol,
    source: "binance-ws",
    interval: "live",
    bars,
    metadata: {
      rows: bars.length,
      startDate: new Date(Number(bars[0].time) * 1000).toISOString(),
      endDate: new Date(Number(bars[1].time) * 1000).toISOString(),
      symbol: tick.symbol,
      nativeTimeframe: "live",
    },
  };
}
