export interface OHLCBar {
  time: string | number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface Dataset {
  id: string;
  name: string;
  metadata: {
    rows: number;
    startDate: string;
    endDate: string;
    symbol?: string;
    nativeTimeframe?: string;
    chartTimeframe?: string;
  };
}

/**
 * A single annotation a pattern-detection script can attach to a match.
 *
 * The old API gave each match only a bounding box (startIndex..endIndex
 * + min/max price). That's fine for a generic "something happened here"
 * highlight, but many real patterns are shaped NOT as a rectangle:
 * head-and-shoulders wants a neckline + three labelled peaks, double-
 * bottoms want a horizontal support line through the two troughs,
 * harmonics want fibonacci levels between key swing points.
 *
 * Each match's `drawings?` array carries these extra annotations. The
 * `PatternHighlightPrimitive` renders them on top of the existing box,
 * using the match's direction for default colours when omitted.
 *
 * Coordinates are in (idx, price) space — the renderer converts to
 * pixel space using the chart's timeScale + priceScale (same
 * transforms the bounding box uses).
 */
export type PatternDrawing =
  | {
      type: 'trendline';
      points: [{ idx: number; price: number }, { idx: number; price: number }];
      color?: string;
      label?: string;
      dashed?: boolean;
    }
  | {
      type: 'horizontal_line';
      price: number;
      /** Optional — defaults to the match's bounding box span if omitted. */
      start_idx?: number;
      end_idx?: number;
      color?: string;
      label?: string;
      dashed?: boolean;
    }
  | {
      type: 'point';
      idx: number;
      price: number;
      /** Text that floats next to the dot. Keep short. */
      label?: string;
      color?: string;
    }
  | {
      type: 'label';
      idx: number;
      price: number;
      text: string;
      color?: string;
    }
  | {
      type: 'fibonacci';
      points: [{ idx: number; price: number }, { idx: number; price: number }];
      /** Override default 0/23.6/38.2/50/61.8/78.6/100 set. */
      levels?: number[];
    };

export interface PatternMatch {
  id: string;
  name: string;
  startIndex: number;
  endIndex: number;
  startTime: string;
  endTime: string;
  direction: 'bullish' | 'bearish' | 'neutral';
  confidence: number;
  description?: string;
  /** Optional per-match annotations — see PatternDrawing docs above. */
  drawings?: PatternDrawing[];
}

export interface Strategy {
  id: string;
  name: string;
  code: string;
  type: 'pattern' | 'indicator' | 'composite';
  parameters: Record<string, number | string | boolean>;
}

export interface Trade {
  id: string;
  entryTime: string;
  exitTime: string;
  entryPrice: number;
  exitPrice: number;
  direction: 'long' | 'short';
  quantity: number;
  pnl: number;
  pnlPercent: number;
  reason?: string;
  // Expanded fields for deep analysis
  entryIdx?: number;
  exitIdx?: number;
  maxAdverseExcursion?: number;
  maxFavorableExcursion?: number;
  holdingBars?: number;
  drawdownAtEntry?: number;
  entryReason?: string;
  exitReason?: string;
}

export interface StrategyConfig {
  entryCondition: string;
  exitCondition: string;
  takeProfit: { type: 'percentage' | 'fixed'; value: number };
  stopLoss: { type: 'percentage' | 'trailing'; value: number };
  maxDrawdown: number;
  seedAmount: number;
  specialInstructions: string;
}

export interface PortfolioMetrics {
  totalTrades: number;
  winRate: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdown: number;
  totalReturn: number;
  avgWin: number;
  avgLoss: number;
  largestWin: number;
  largestLoss: number;
  avgHoldingBars: number;
  winStreak: number;
  loseStreak: number;
}

export interface StrategyResult {
  config: StrategyConfig;
  metrics: PortfolioMetrics;
  trades: Trade[];
  equity: number[];
  pnlPerTrade: number[];
  analysis: string;
  suggestions: string[];
}

export interface BacktestResult {
  strategyId: string;
  strategyName: string;
  totalTrades: number;
  winRate: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdown: number;
  totalReturn: number;
  annualizedReturn: number;
  trades: Trade[];
  equityCurve: { time: string; value: number }[];
  // Extended
  metrics?: PortfolioMetrics;
  pnlPerTrade?: number[];
  analysis?: string;
  suggestions?: string[];
}

/**
 * One step inside an agent-process trace. Used by the planner to surface
 * its real-time execution state inline in the chat (Claude-style thinking box).
 */
export interface TraceSubStep {
  label: string;
  status: 'pending' | 'running' | 'done';
}

export interface TraceStep {
  skill: string;
  message: string;
  rationale?: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  result?: string;        // short summary like "63 matches found"
  error?: string;         // populated when status === 'failed'
  subSteps?: TraceSubStep[];  // internal progress for long-running skills
  /** If present, this step is a Plan-First team plan rendered in the
   *  trace UI. Emitted by the backend before the skill actually runs. */
  teamPlan?: TeamPlan;
}

/**
 * The agent-process metadata attached to a `'trace'` message. Lives inline
 * in the chat but is rendered as a distinct collapsible box, NOT as a regular
 * agent reply, so the user can scroll past it without it cluttering the
 * back-and-forth conversation.
 */
export interface TraceData {
  status: 'planning' | 'running' | 'done' | 'failed';
  steps: TraceStep[];
  title?: string;          // e.g. "Vibe Trade is planning..."
}

export interface Message {
  id: string;
  role: 'user' | 'agent' | 'trace';
  content: string;
  timestamp: string;
  image?: string; // data URL for snapshot images
  /** Only set when role === 'trace'. Drives the collapsible TraceMessage UI. */
  trace?: TraceData;
}

/**
 * A persisted conversation. Holds a snapshot of all per-conversation state
 * so the user can switch between threads without losing work. Stored in
 * localStorage and restored on mount.
 */
export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  // App mode (building / playground) at last sync
  appMode: 'building' | 'playground' | 'simulation';
  // Chat messages, split by skill (matches the live store split)
  patternMessages: Message[];
  strategyMessages: Message[];
  // Code editor + outputs
  currentScript: string;
  // Pattern detection results
  patternMatches: PatternMatch[];
  // Strategy/backtest results
  strategyConfig: StrategyConfig | null;
  backtestResults: BacktestResult | null;
  // Active selections at last sync
  activeDataset: string | null;
  activeSkillIds: string[]; // serialized Set<string>
  // ─── Full session isolation ──────────────────────────────────────
  // Chart data — OHLCV bars displayed when this conversation was last active
  chartData?: OHLCBar[];
  // All datasets loaded in this session
  datasets?: Array<{ id: string; name: string; metadata: Record<string, unknown> }>;
  // Per-dataset chart data cache (avoids re-fetch on dataset switch)
  datasetChartData?: Record<string, OHLCBar[]>;
  // Selected timeframe (null = auto)
  selectedTimeframe?: string | null;
  // Swarm Intelligence debate result
  currentDebate?: SimulationDebate | null;
  // Chart drawings (trend lines, fibs, rectangles, etc.)
  drawings?: unknown[];
  // Historic news events (per-conversation; per-symbol map so
  // multiple asset news sets coexist).
  newsEventsBySymbol?: Record<string, NewsEvent[]>;
  activeNewsSymbol?: string | null;
  selectedNewsEventIdBySymbol?: Record<string, string | null>;
  // Canvas state — per-conversation chart windows + focus. When switching
  // conversations the whole layout (positions, sizes, count, which dataset
  // is in each window) is restored so every thread has its own workspace.
  chartWindows?: ChartWindow[];
  focusedWindowId?: string | null;
}

export interface IndicatorConfig {
  name: string;
  backendName: string;
  active: boolean;
  params: Record<string, number | string>;
  /** Custom JS script for user-created indicators */
  script?: string;
  /** Whether this is a custom (AI-generated) indicator */
  custom?: boolean;
  /** Color for chart line */
  color?: string;
}

/**
 * A single chart window floating on the Canvas. Each window is a freely
 * draggable + resizable rectangle that shows OHLCV data for ONE dataset.
 * Users can add multiple windows with different tickers, resize them, and
 * close individual ones without affecting the others.
 *
 * Coordinates (x, y, width, height) are in pixels, relative to the Canvas
 * container's top-left corner. The Canvas uses absolute positioning; bounds
 * are clamped in the store actions so a window can't be dragged off-screen.
 */
/**
 * A floating window on the Canvas. Can carry one of several content
 * kinds — charts are the default and original use, but the Canvas
 * also hosts news articles pinned from the News page and (in future)
 * skill outputs that used to land in the Bottom Panel.
 *
 * A window with `kind="chart"` uses `datasetId` to find the OHLC data.
 * A window with `kind="news"` uses `newsItem` to render an article.
 * A window with `kind="skill"` uses `skillContent` to render an
 * arbitrary React component registered in a skill-output registry.
 */
export interface ChartWindow {
  /** uuid — stable across position updates. */
  id: string;
  /** What kind of content this window holds. Defaults to "chart" for
   *  backward compatibility with windows created before the union was
   *  introduced. `skill_launcher` is a user-placeable node that
   *  represents "I want to run this skill" — it has an input wire
   *  slot for data and runs on demand, unlike `skill` which is an
   *  already-produced output. */
  kind?: "chart" | "news" | "skill" | "skill_launcher";

  /** Chart-kind only: which dataset this window shows. null = empty. */
  datasetId: string | null;

  /** News-kind only: the news item rendered in this window. Stored
   *  inline so the window survives News page unmount. */
  newsItem?: {
    id: string;
    source: string;
    source_feed_url?: string;
    category: string;
    headline: string;
    summary: string;
    url: string;
    published_at: string;
    published_unix: number;
    tickers?: string[];
  };

  /** Skill-kind only: which skill-output component renders inside +
   *  any serialisable state the component needs. */
  skillContent?: {
    componentId: string;   // must match a key in SKILL_OUTPUT_COMPONENTS
    props?: Record<string, unknown>;
  };

  /** Skill-launcher-kind only: state of the user-placed launcher node.
   *  `skillId` identifies which skill will be invoked when the user
   *  clicks Run; `status` is an in-memory run indicator; `summary`
   *  is a short human-readable note shown after a run completes. */
  launcher?: {
    skillId: string;
    status?: "idle" | "running" | "done" | "error";
    summary?: string;
  };

  /** Position in px from Canvas top-left. */
  x: number;
  y: number;
  /** Size in px. */
  width: number;
  height: number;
  /** Stacking order. The most recently focused window has the highest z. */
  zIndex: number;
  /** Optional custom title. Falls back to the dataset's symbol / news source. */
  title?: string;

  /** Other windows this one derived from. Used to render provenance
   *  wires on the Canvas — e.g. a Pattern skill-output node has
   *  sources=[chartWindowId] so the UI draws a line from the chart
   *  to the pattern results. Charts typically have no sources (they
   *  are roots). News-pinned-from-feed windows also have no sources. */
  sources?: string[];

  /** Short label shown on the edge going INTO this node, describing
   *  how the data flowed. E.g. "pattern detect", "predict analysis",
   *  "historic news". Useful when a skill has many nodes wired from
   *  one chart — the wire label disambiguates them at a glance. */
  edgeLabel?: string;
}

export interface Script {
  id: string;
  name: string;
  code: string;
  type: 'pattern' | 'strategy' | 'indicator';
}

export interface CapturedPatternData {
  bars: OHLCBar[];
  timeRange: [number, number];
  priceRange: [number, number];
  indicators: Record<string, (number | null)[]>;
  priceChangePercent: number;
  volatility: number;
  volumeProfile: number[];
  trendAngle: number;
  patternShape: number[];
  // Extended mathematical fingerprint
  candleSequence?: { bodySize: number; upperWick: number; lowerWick: number; direction: number; totalRange: number; bodyRatio: number }[];
  normOpen?: number[];
  normHigh?: number[];
  normLow?: number[];
  patternHeightRatio?: number;
  indicatorMath?: Record<string, {
    slope: number;
    curvature: number;
    positionRelativeToPrice: string;
    normalizedValues: number[];
    crossesPrice: number;
  }>;
}

// ============================================================================
// Playground Mode Types
// ============================================================================

export type AppMode = 'building' | 'playground' | 'simulation';

export type PositionSide = 'long' | 'short';
export type OrderType = 'market' | 'limit';
export type OrderStatus = 'pending' | 'filled' | 'cancelled';
export type ExitReason = 'manual' | 'tp' | 'sl' | 'liquidation';

export interface DemoWallet {
  initialBalance: number;
  balance: number;
}

export interface Position {
  id: string;
  side: PositionSide;
  size: number;              // USD notional
  leverage: number;          // 1 — 20
  entryPrice: number;
  margin: number;            // size / leverage
  liquidationPrice: number;
  takeProfit?: number;
  stopLoss?: number;
  openedAtBarIdx: number;
  openedAtTime: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
}

export interface PerpOrder {
  id: string;
  type: OrderType;
  side: PositionSide;
  size: number;
  leverage: number;
  limitPrice?: number;
  takeProfit?: number;
  stopLoss?: number;
  reduceOnly: boolean;
  status: OrderStatus;
  createdAtBarIdx: number;
}

export interface PlaygroundTrade {
  id: string;
  side: PositionSide;
  size: number;
  leverage: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: number;
  exitTime: number;
  pnl: number;
  pnlPct: number;
  fees: number;
  exitReason: ExitReason;
}

export interface PlaygroundReplay {
  isPlaying: boolean;
  speed: number;             // 0.5, 1, 2, 5, 10, 1000
  currentBarIndex: number;
  totalBars: number;
}

// ============================================================================
// Simulation Mode Types (Multi-Agent Debate)
// ============================================================================

export type AgentStatus = 'pending' | 'running' | 'done' | 'error';
export type TradeDecision = 'BUY' | 'SELL' | 'HOLD';

export interface EntityProfile {
  id: string;
  name: string;
  role: string;
  background: string;
  bias: string;
  personality: string;
  // Extended metadata (previously hidden)
  stance?: string;              // bull / bear / neutral / observer
  influence?: number;           // 0.5 - 3.0
  specialization?: string;      // technical / macro / fundamental / etc.
  tools?: string[];             // assigned tool names
}

export interface DiscussionMessage {
  id: string;
  round: number;
  entityId: string;
  entityName: string;
  entityRole: string;
  content: string;
  sentiment: number;
  pricePrediction?: number | null;
  agreedWith?: string[];
  disagreedWith?: string[];
  isChartSupport?: boolean;
  // Tool usage tracking — which tools this agent called in this message
  toolsUsed?: string[];
  toolResults?: Record<string, string>;
}

export interface SimulationSummary {
  consensusDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidence: number;
  keyArguments: string[];
  dissentingViews: string[];
  priceTargets: { low: number; mid: number; high: number };
  riskFactors: string[];
  recommendation: { action: string; entry?: number; stop?: number; target?: number; position_size_pct?: number };
  convictionShifts?: string[];
}

export interface IntelBriefing {
  executiveSummary?: string;
  bullCase?: string[];
  bearCase?: string[];
  keyEvents?: string[];
  sentimentReading?: string;
  dataPoints?: string[];
  rawFindings?: {
    recentNews?: string;
    marketAnalysis?: string;
    regulatory?: string;
    technicalIndicators?: string;
    keyLevels?: string;
  };
}

export interface CrossExamResult {
  entityId: string;
  entityName: string;
  entityRole: string;
  question: string;
  response: string;
  convictionChange: 'unchanged' | 'strengthened' | 'weakened' | 'reversed';
  newSentiment?: number | null;
}

export interface MarketContext {
  marketRegime?: string;
  keyPriceLevels?: {
    strongResistance?: number[];
    strongSupport?: number[];
    recentPivot?: string | number;
  };
  technicalSignals?: string[];
  volumeAnalysis?: string;
  keyThemes?: string[];
  riskEvents?: string[];
}

export interface AgentResearchFinding {
  iteration: number;
  query: string;
  reasoning: string;
  tool: string;
  result: string;
}

export interface ConvergenceDataPoint {
  round: number;
  sentiment: number;
}

export interface RunEvent {
  /** ISO-ish local timestamp from the backend (e.g. "2026-04-17T15:23:45"). */
  timestamp: string;
  /** info | warn | error */
  level: 'info' | 'warn' | 'error';
  /** stage1 / stage1.5 / stage2 / stage3 / stage4 / stage5 / complete. */
  stage: string;
  /** Human-readable description of what happened. */
  message: string;
}

/**
 * One news event produced by the Historic News skill. Plotted on the
 * chart as a vertical line + colored dot at `timestamp`, and listed in
 * the Historic News bottom-panel tab.
 */
export type NewsCategory =
  | 'earnings'
  | 'regulatory'
  | 'macro'
  | 'product'
  | 'sentiment'
  | 'geopolitical'
  | 'technical';

export interface NewsEvent {
  id: string;
  /** Unix timestamp in SECONDS (matches OHLC bar timestamps). */
  timestamp: number;
  headline: string;
  summary: string;
  source: string;
  url?: string | null;
  category: NewsCategory;
  impact: 'high' | 'medium' | 'low';
  direction: 'bullish' | 'bearish' | 'neutral';
  /** Rough estimate of the event's price effect (%). Optional. */
  price_impact_pct?: number | null;
}

/**
 * Team plan emitted by the backend `TeamPlanner` before a skill actually
 * executes. Rendered in the trace UI so the user sees which agents are
 * being assembled and why — plan-first flow.
 */
export interface TeamPlan {
  skill_id: string;
  user_message: string;
  reasoning: string;
  execution_mode: 'qa_loop' | 'parallel' | 'sequential' | 'discussion' | string;
  agents: Array<{
    role: string;
    task: string;
    tools: string[];
    mandatory: boolean;
    persona_name: string;
  }>;
  qa?: {
    producer: string | null;
    verifier: string | null;
    max_iterations: number;
  } | null;
}

export interface SimulationDebate {
  id: string;
  datasetId: string;
  symbol: string;
  assetClass: string;
  assetName: string;
  entities: EntityProfile[];
  thread: DiscussionMessage[];
  currentRound: number;
  totalRounds: number;
  summary: SimulationSummary | null;
  status: 'idle' | 'classifying' | 'generating_entities' | 'discussing' | 'summarizing' | 'complete' | 'error';
  error?: string;
  // Pipeline-rich data
  intelBriefing?: IntelBriefing;
  crossExamResults?: CrossExamResult[];
  marketContext?: MarketContext;
  dataFeeds?: Record<string, string>;                       // general/technical/volume/quant/macro/structure
  agentResearch?: Record<string, AgentResearchFinding[]>;   // entityId → findings
  convergenceTimeline?: ConvergenceDataPoint[];
  // Live tick fetched right before the run — agents were pinned to
  // this price to prevent quoting stale bars. Source is one of
  // "binance" / "yfinance" / etc. Absent when the realtime fetch
  // failed (network, unsupported symbol) — renderer then falls back
  // to closes[-1].
  realtimePrice?: {
    price: number;
    source: string;
    fetched_at: number;
    symbol: string;
  } | null;
  // News articles the user wired into the predict_analysis launcher.
  // Normalized shape from the backend — renderer echoes this as the
  // "Attached News" section per the layout spec.
  attachedNews?: Array<{
    title: string;
    url: string;
    source: string;
    summary: string;
    published_at: string;
    tickers: string[];
  }>;
  // Asset-aware layout picked by the LayoutDesigner agent (Stage 5.5).
  // Frontend renderer + PDF export iterate `sections` in priority
  // order; any `id` the renderer doesn't recognise is silently
  // skipped, so adding new slots is backward-compatible.
  layout?: {
    sections: Array<{
      id: string;
      title: string;
      priority: number;
      emphasis: "hero" | "standard" | "compact";
      rationale: string;
    }>;
    layout_rationale?: string;
  } | null;
  // Asset-class-aware PROSE report (news blog / research note / macro
  // brief / policy brief) that replaces the tile grid in Run Stats.
  // `body_md` strings contain inline citation tokens:
  //   [[agent:<entity_id>]]   → clickable panelist pill
  //   [[src:<N>]]             → superscript footnote
  // `sources[]` carries the numbered footnotes. Frontend resolver:
  // `apps/web/src/lib/narrativeCitations.ts`.
  narrativeReport?: {
    style: "news_blog" | "research_note" | "macro_brief" | "policy_brief";
    title: string;
    subtitle?: string;
    byline?: string;
    sections: Array<{ heading: string; body_md: string }>;
    sources: Array<{
      id: number;
      url: string;
      title: string;
      publisher?: string;
      via?: "attached_news" | "agent_research" | "cross_exam" | string;
      cited_by_agent?: string;
    }>;
  } | null;
  // Errors / timeouts / warnings emitted by the backend pipeline. Rendered
  // as a prominent banner in Run Stats so the user can see what went wrong
  // without opening server logs.
  events?: RunEvent[];
}
