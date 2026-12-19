import { create } from 'zustand';
import type {
  OHLCBar,
  Dataset,
  PatternMatch,
  Script,
  Message,
  BacktestResult,
  IndicatorConfig,
  CapturedPatternData,
  Conversation,
} from '@/types';
import type { Drawing, DrawingType } from '@/lib/chart-primitives/drawingTypes';
import { resampleToTimeframe, resampleOHLC } from '@/lib/csv/resampleOHLC';
import type { SkillMetadata } from '@/lib/api';
import { getCanvasSourceOverride } from '@/lib/canvasSourceOverride';

// ─── Conversations persistence ────────────────────────────────────────────
// Conversations are saved to localStorage so they survive page reloads.
// The persistence layer is intentionally explicit (not Zustand persist
// middleware) so we control exactly when snapshots are taken and what's
// included — playground/simulation slices stay live-only.

const CONV_STORAGE_KEY = 'vibe-trade.conversations.v1';
const CONV_ACTIVE_KEY = 'vibe-trade.conversations.activeId.v1';

function loadPersistedConversations(): { conversations: Conversation[]; activeId: string | null } {
  if (typeof window === 'undefined') return { conversations: [], activeId: null };
  try {
    const raw = window.localStorage.getItem(CONV_STORAGE_KEY);
    const conversations = raw ? (JSON.parse(raw) as Conversation[]) : [];
    const activeId = window.localStorage.getItem(CONV_ACTIVE_KEY);
    return { conversations, activeId };
  } catch {
    return { conversations: [], activeId: null };
  }
}

function savePersistedConversations(conversations: Conversation[], activeId: string | null) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CONV_STORAGE_KEY, JSON.stringify(conversations));
    if (activeId) {
      window.localStorage.setItem(CONV_ACTIVE_KEY, activeId);
    } else {
      window.localStorage.removeItem(CONV_ACTIVE_KEY);
    }
  } catch {
    // Quota exceeded or disabled — silently degrade
  }
}

function makeNewConversation(): Conversation {
  const now = Date.now();
  return {
    id: typeof crypto !== 'undefined' ? crypto.randomUUID() : `c_${now}_${Math.random().toString(36).slice(2)}`,
    title: 'New chat',
    createdAt: now,
    updatedAt: now,
    appMode: 'building',
    patternMessages: [],
    strategyMessages: [],
    currentScript: '',
    patternMatches: [],
    strategyConfig: null,
    backtestResults: null,
    activeDataset: null,
    activeSkillIds: [],
    // Session isolation defaults
    chartData: [],
    datasets: [],
    datasetChartData: {},
    selectedTimeframe: null,
    currentDebate: null,
    drawings: [],
  };
}

/**
 * Rename-migration map for skill ids. Historical saved conversations
 * (+ any other legacy persisted state) may contain retired skill ids
 * that no longer resolve to a loaded skill. When these land in
 * `activeSkillIds`, the BottomPanel's `computeSkillTabs` finds no
 * matching skill and renders zero tabs for the affected conversation
 * — which looks to the user like "the feature is broken" even though
 * the backend processed everything correctly.
 *
 * Keep this map minimal. Only add entries for actual renames; don't
 * use it as a generic id-normalisation system.
 */
const _SKILL_ID_RENAMES: Record<string, string> = {
  swarm_intelligence: 'predict_analysis',
};

/** Apply rename migrations to any skill-id collection. */
function _normaliseSkillIds(ids: Iterable<string>): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const mapped = _SKILL_ID_RENAMES[id] ?? id;
    if (!out.includes(mapped)) out.push(mapped);
  }
  return out;
}

/**
 * Snapshot the current live store state into the active conversation entry.
 * Returns the updated conversations array, or null if there's no active id.
 * Side effect: persists the result to localStorage.
 *
 * Called from setters that change per-conversation state (addMessage,
 * setCurrentScript, setBacktestResults, setPatternMatches, setStrategyConfig,
 * setAppMode) so the conversations array always reflects the latest work.
 */

// Map skill-output component ids to short edge labels used by the Canvas
// wire renderer. Unknown components default to null (no label).
function _edgeLabelForComponent(componentId: string): string | undefined {
  const map: Record<string, string> = {
    PatternContent:     "pattern",
    HistoricNewsTab:    "historic news",
    DebateThreadTab:    "debate",
    PersonalitiesTab:   "personas",
    DAGGraphTab:        "dag",
    RunStatsTab:        "run stats",
    PineScriptPanel:    "pine script",
    PortfolioAnalysis:  "portfolio",
    TradeList:          "trades",
  };
  return map[componentId];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _snapshotLiveStateInto(state: any, activeId: string | null): Conversation[] | null {
  if (!activeId) return null;
  const idx = state.conversations.findIndex((c: Conversation) => c.id === activeId);
  if (idx === -1) return null;
  const prev = state.conversations[idx];
  // Auto-derive a title from the first user message if still "New chat"
  let title = prev.title;
  if ((title === 'New chat' || !title) && state.patternMessages.length > 0) {
    const firstUser = state.patternMessages.find((m: Message) => m.role === 'user');
    if (firstUser) title = firstUser.content.slice(0, 60);
  }
  if ((title === 'New chat' || !title) && state.strategyMessages.length > 0) {
    const firstUser = state.strategyMessages.find((m: Message) => m.role === 'user');
    if (firstUser) title = firstUser.content.slice(0, 60);
  }
  const updated: Conversation = {
    ...prev,
    title,
    updatedAt: Date.now(),
    appMode: state.appMode,
    patternMessages: state.patternMessages,
    strategyMessages: state.strategyMessages,
    currentScript: state.currentScript || '',
    patternMatches: state.patternMatches,
    strategyConfig: state.strategyConfig,
    backtestResults: state.backtestResults,
    activeDataset: state.activeDataset,
    activeSkillIds: Array.from(state.activeSkillIds || []),
    // Session isolation — capture chart, datasets, debate, drawings
    chartData: state.chartData || [],
    datasets: (state.datasets || []).map((d: { id: string; name: string; metadata: Record<string, unknown> }) => ({
      id: d.id, name: d.name, metadata: d.metadata,
    })),
    datasetChartData: state.datasetChartData || {},
    selectedTimeframe: state.selectedTimeframe ?? null,
    currentDebate: state.currentDebate ?? null,
    drawings: state.drawings || [],
    // Historic news (per-conversation; otherwise a thread that ran
    // historic_news for AAPL would leak its markers into every other
    // open thread).
    newsEventsBySymbol: state.newsEventsBySymbol || {},
    activeNewsSymbol: state.activeNewsSymbol ?? null,
    selectedNewsEventIdBySymbol: state.selectedNewsEventIdBySymbol || {},
    // Canvas — per-conversation workspace layout
    chartWindows: state.chartWindows || [],
    focusedWindowId: state.focusedWindowId ?? null,
  };
  const conversations = [...state.conversations];
  conversations[idx] = updated;
  // Re-sort by updatedAt desc so most recent floats to top
  conversations.sort((a, b) => b.updatedAt - a.updatedAt);
  savePersistedConversations(conversations, activeId);
  return conversations;
}

// Mode is the id of a skill (or one of the legacy non-skill modes). Kept
// as a loose string so the skill registry can introduce new ids without
// forcing a type update here.
export type Mode = string;

interface AnalysisResults {
  summary?: string;
  metrics?: Record<string, number | string>;
  signals?: { time: string; type: string; price: number }[];
}

interface AppState {
  // ─── Conversations (persisted) ────────────────────────────────────────
  // Stored conversation threads. The currently-loaded one's per-conversation
  // state (messages, currentScript, results, etc.) is mirrored into the live
  // store fields below. Switching/creating a conversation snapshots the
  // current live state into the previous conversation before swapping.
  conversations: Conversation[];
  activeConversationId: string | null;
  loadingConversationIds: Set<string>;
  setConversationLoading: (id: string, loading: boolean) => void;
  addMessageToConversation: (conversationId: string, message: Omit<Message, 'id' | 'timestamp'>) => string;
  hydrateConversations: () => void;
  createConversation: () => string;
  switchConversation: (id: string) => void;
  deleteConversation: (id: string) => void;
  renameConversation: (id: string, title: string) => void;

  // Mode (derived from activeSkillIds — kept for backward compat)
  activeMode: Mode;
  setMode: (mode: Mode) => void;

  // Skill system — dynamic registry fetched from the backend at startup
  skills: SkillMetadata[];
  activeSkillIds: Set<string>;
  skillsLoaded: boolean;
  loadSkills: () => Promise<void>;
  setActiveSkills: (ids: Set<string>) => void;

  // Datasets
  datasets: Dataset[];
  activeDataset: string | null;
  datasetChartData: Record<string, OHLCBar[]>;
  datasetRawData: Record<string, OHLCBar[]>;
  syncedDatasets: Set<string>;
  addDataset: (dataset: Dataset, chartData: OHLCBar[], rawData: OHLCBar[]) => void;

  /** Apply a dataset + chart window to a SPECIFIC conversation's
   *  persisted snapshot without touching live state. Used when a
   *  chat request completes after the user has switched conversations
   *  mid-flight — the chart needs to land in the originating session,
   *  not the currently-active one. Returns true if the conversation
   *  was found and updated; false if the id no longer exists (user
   *  deleted the conversation). */
  addDatasetToConversation: (
    conversationId: string,
    dataset: Dataset,
    chartData: OHLCBar[],
    rawData: OHLCBar[],
  ) => boolean;
  markSynced: (id: string) => void;
  setActiveDataset: (id: string | null) => void;

  // ===== Canvas (multi-chart freeform workspace) =====
  /** Chart windows floating on the Canvas. Each shows one dataset. */
  chartWindows: import('@/types').ChartWindow[];
  /** The window currently focused for chart interactions (drawings,
   *  skill outputs). `activeDataset` is kept in sync with the focused
   *  window's datasetId for backward compatibility with existing
   *  skill processors that still read `activeDataset`. */
  focusedWindowId: string | null;
  addChartWindow: (datasetId: string | null, opts?: { x?: number; y?: number; width?: number; height?: number }) => string;
  removeChartWindow: (id: string) => void;
  updateChartWindow: (id: string, patch: Partial<Omit<import('@/types').ChartWindow, 'id'>>) => void;
  focusChartWindow: (id: string) => void;
  setChartWindowDataset: (id: string, datasetId: string | null) => void;

  /** Spawn a news article as a floating Canvas window. Returns the new
   *  window id. Called from the News page's "Pin to Canvas" button. */
  addNewsWindow: (item: NonNullable<import('@/types').ChartWindow["newsItem"]>) => string;

  /** Spawn a skill-output Canvas window. Used by the tool registry when
   *  a skill completes — replaces the old bottom-panel-tab flow.
   *  Dedupes by componentId so re-running a skill reuses its window
   *  instead of stacking new ones. Returns the window id.
   *
   *  `sources` records which other Canvas windows this output was
   *  derived from (for provenance wires). When omitted, falls back
   *  to the currently-focused chart window — 90% of skill runs are
   *  against "the chart the user is looking at" so this auto-wiring
   *  gives correct results without any backend changes. */
  addSkillWindow: (opts: {
    componentId: string;
    title?: string;
    width?: number;
    height?: number;
    x?: number;
    y?: number;
    props?: Record<string, unknown>;
    sources?: string[];
    edgeLabel?: string;
  }) => string;

  /** Spawn a user-placed SkillLauncher node (kind="skill_launcher").
   *  This is the new canvas primitive that lets a user drag a skill
   *  onto the canvas, wire an input chart into it, and press Run.
   *  Returns the new window id. */
  addSkillLauncherWindow: (opts: {
    skillId: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    sources?: string[];
  }) => string;

  /** Add / remove / set a window's provenance sources — used by
   *  interactive port-to-port wiring. Deduplicates automatically so
   *  the same source can't be added twice to one window. */
  addWindowSource: (targetId: string, sourceId: string) => void;
  removeWindowSource: (targetId: string, sourceId: string) => void;

  /** The port-to-port wire currently being dragged (if any). Set by
   *  the output port's pointerdown, updated on pointermove with the
   *  current cursor world-coords, and cleared on pointerup. Rendered
   *  by CanvasEdges as a rubber-band preview line. */
  wireDraft: {
    fromWindowId: string;
    cursorX: number;
    cursorY: number;
  } | null;
  setWireDraft: (draft: { fromWindowId: string; cursorX: number; cursorY: number } | null) => void;

  /** Which window is currently expanded to Canvas-fill size. null = no
   *  window expanded. Only one can be expanded at a time; others stay
   *  mounted underneath but are visually hidden. */
  expandedWindowId: string | null;
  setExpandedWindowId: (id: string | null) => void;

  // Scripts
  scripts: Script[];
  addScript: (script: Script) => void;
  removeScript: (id: string) => void;

  // Messages (per-mode)
  patternMessages: Message[];
  strategyMessages: Message[];
  messages: Message[]; // derived from active mode
  addMessage: (message: Omit<Message, 'id' | 'timestamp'>) => string;
  updateMessage: (id: string, patch: Partial<Omit<Message, 'id'>>) => void;

  // Backtest
  backtestResults: BacktestResult | null;
  setBacktestResults: (results: BacktestResult | null) => void;

  // Current script being edited (lifted from RightSidebar so it can be
  // persisted as part of the conversation snapshot)
  currentScript: string;
  setCurrentScript: (script: string) => void;

  // Indicators
  indicators: IndicatorConfig[];
  toggleIndicator: (name: string) => void;
  updateIndicatorParams: (name: string, params: Record<string, number | string>) => void;
  removeIndicator: (name: string) => void;
  addCustomIndicator: (ind: IndicatorConfig) => void;

  // Chart data (derived from activeDataset)
  chartData: OHLCBar[];
  selectedTimeframe: string | null; // null = auto (fit to 6000 bars)
  setSelectedTimeframe: (tf: string | null) => void;

  // Pattern matches — kept for backward compat (= matches on the focused
  // chart's dataset). Canonical per-dataset storage lives in
  // `patternMatchesByDataset` so multi-chart pattern detection can show
  // distinct matches on each chart window.
  patternMatches: PatternMatch[];
  patternMatchesByDataset: Record<string, PatternMatch[]>;
  lastScriptResult: { ran: boolean; error?: string } | null;
  setPatternMatches: (matches: PatternMatch[]) => void;
  setPatternMatchesForDataset: (datasetId: string, matches: PatternMatch[]) => void;
  setLastScriptResult: (result: { ran: boolean; error?: string } | null) => void;

  // Historic News (produced by the historic_news skill)
  //   newsEventsBySymbol         — symbol → events[] (multiple assets coexist)
  //   activeNewsSymbol           — which sub-tab is currently shown
  //   selectedNewsEventIdBySymbol — per-symbol selected event row
  //
  // Earlier single-symbol shape replaced so fetching news for a second
  // asset doesn't wipe the first one. The HistoricNewsTab now renders
  // one sub-tab per symbol with that asset's timeline + article detail.
  // The special symbol "*" is the broadcast bucket (plotted on every chart).
  newsEventsBySymbol: Record<string, import('@/types').NewsEvent[]>;
  activeNewsSymbol: string | null;
  selectedNewsEventIdBySymbol: Record<string, string | null>;
  setNewsEvents: (events: import('@/types').NewsEvent[], symbol: string) => void;
  setActiveNewsSymbol: (symbol: string | null) => void;
  setSelectedNewsEventId: (symbol: string, id: string | null) => void;
  clearNewsEvents: (symbol?: string) => void;

  // Analysis
  analysisResults: AnalysisResults | null;
  setAnalysisResults: (results: AnalysisResults | null) => void;

  // Pattern Selector
  patternSelectorActive: boolean;
  setPatternSelectorActive: (active: boolean) => void;
  capturedPattern: CapturedPatternData | null;
  setCapturedPattern: (data: CapturedPatternData | null) => void;

  // Pine drawings
  pineDrawings: any | null;
  pineDrawingsPlotData: Record<string, (number | null)[]> | null;
  setPineDrawings: (drawings: any | null, plotData?: Record<string, (number | null)[]>) => void;

  // Theme
  darkMode: boolean;
  toggleDarkMode: () => void;

  // Chat input prefill
  chatInputDraft: string;
  setChatInputDraft: (text: string) => void;

  // Strategy config
  strategyConfig: import('@/types').StrategyConfig | null;
  setStrategyConfig: (config: import('@/types').StrategyConfig | null) => void;

  // Trade plotting on chart
  plottedTrades: import('@/types').Trade[];
  setPlottedTrades: (trades: import('@/types').Trade[]) => void;
  highlightedTradeId: string | null;
  setHighlightedTradeId: (id: string | null) => void;

  // Chart focus — zoom to a specific time range. Global `chartFocus` is
  // kept for backward compat (applies to every chart that reads it);
  // `chartFocusByDataset` is the per-chart form used by the multi-chart
  // pattern panel so clicking a match only zooms the chart that owns it.
  chartFocus: { startTime: number; endTime: number } | null;
  chartFocusByDataset: Record<string, { startTime: number; endTime: number } | null>;
  setChartFocus: (focus: { startTime: number; endTime: number } | null) => void;
  setChartFocusForDataset: (datasetId: string, focus: { startTime: number; endTime: number } | null) => void;

  // Drawing tools
  activeDrawingTool: DrawingType | null;
  setActiveDrawingTool: (tool: DrawingType | null) => void;
  drawings: Drawing[];
  setDrawings: (drawings: Drawing[]) => void;
  deleteSelectedDrawing: () => void;

  // ===== Playground Mode =====
  appMode: import('@/types').AppMode;
  setAppMode: (mode: import('@/types').AppMode) => void;

  playgroundReplay: import('@/types').PlaygroundReplay;
  setReplayPlaying: (playing: boolean) => void;
  setReplaySpeed: (speed: number) => void;
  setReplayBarIndex: (idx: number) => void;
  setReplayTotalBars: (total: number) => void;
  resetReplay: () => void;

  demoWallet: import('@/types').DemoWallet;
  resetWallet: (amount?: number) => void;
  adjustWalletBalance: (delta: number) => void;

  positions: import('@/types').Position[];
  setPositions: (positions: import('@/types').Position[]) => void;
  addPosition: (position: import('@/types').Position) => void;
  updatePosition: (id: string, patch: Partial<import('@/types').Position>) => void;
  removePosition: (id: string) => void;

  perpOrders: import('@/types').PerpOrder[];
  setPerpOrders: (orders: import('@/types').PerpOrder[]) => void;
  addPerpOrder: (order: import('@/types').PerpOrder) => void;
  cancelPerpOrder: (id: string) => void;
  removePerpOrder: (id: string) => void;

  closedTrades: import('@/types').PlaygroundTrade[];
  addClosedTrade: (trade: import('@/types').PlaygroundTrade) => void;
  clearClosedTrades: () => void;

  walletEquityHistory: { barIdx: number; equity: number }[];
  pushWalletEquity: (barIdx: number, equity: number) => void;
  clearWalletEquityHistory: () => void;

  // ===== Simulation Mode (Multi-Agent Debate) =====
  currentDebate: import('@/types').SimulationDebate | null;
  debateHistory: import('@/types').SimulationDebate[];
  simulationLoading: boolean;
  simulationReport: string;
  setSimulationReport: (text: string) => void;
  runDebate: () => Promise<void>;
  setCurrentDebate: (d: import('@/types').SimulationDebate | null) => void;
  resetSimulation: () => void;

  // ===== Agent Detail Panel — expand + interview =====
  expandedAgentId: string | null;
  setExpandedAgentId: (id: string | null) => void;

  // Per-agent interview history: agentId → array of { role, content, timestamp }
  agentInterviews: Record<string, Array<{ role: 'user' | 'agent'; content: string; timestamp: number }>>;
  addAgentInterviewMessage: (agentId: string, msg: { role: 'user' | 'agent'; content: string }) => void;
  clearAgentInterview: (agentId: string) => void;

  // Loading state for interview requests
  agentInterviewLoading: Set<string>;
  setAgentInterviewLoading: (agentId: string, loading: boolean) => void;
}

export const useStore = create<AppState>((set, get) => ({
  // ─── Conversations (persisted) ──────────────────────────────────────
  conversations: [],
  activeConversationId: null,
  loadingConversationIds: new Set(),

  setConversationLoading: (id, loading) => set((state) => {
    const next = new Set(state.loadingConversationIds);
    if (loading) next.add(id); else next.delete(id);
    return { loadingConversationIds: next };
  }),

  // Add a message to a specific conversation — even if the user has
  // switched away. If the conversation is currently active, the live
  // message arrays are updated normally. If it's a background conversation,
  // the message is written directly into the persisted snapshot.
  addMessageToConversation: (conversationId, msg) => {
    const state = get();
    const fullMsg: Message = {
      ...msg,
      id: typeof crypto !== 'undefined' ? crypto.randomUUID() : `m_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      timestamp: new Date().toISOString(),
    };

    if (conversationId === state.activeConversationId) {
      // Active conversation — update live state normally
      return state.addMessage(msg);
    }

    // Background conversation — write directly into the snapshot
    const idx = state.conversations.findIndex((c) => c.id === conversationId);
    if (idx === -1) return fullMsg.id;
    const conv = state.conversations[idx];
    const updatedConv = {
      ...conv,
      patternMessages: [...(conv.patternMessages || []), fullMsg],
      updatedAt: Date.now(),
    };
    // Auto-derive title from first user message
    if ((updatedConv.title === 'New chat' || !updatedConv.title) && fullMsg.role === 'user') {
      updatedConv.title = fullMsg.content.slice(0, 60);
    }
    const conversations = [...state.conversations];
    conversations[idx] = updatedConv;
    set({ conversations });
    savePersistedConversations(conversations, state.activeConversationId);
    return fullMsg.id;
  },

  hydrateConversations: () => {
    const { conversations, activeId } = loadPersistedConversations();
    if (conversations.length === 0) {
      // First run — create a fresh conversation so the UI has something to show
      const fresh = makeNewConversation();
      set({ conversations: [fresh], activeConversationId: fresh.id });
      savePersistedConversations([fresh], fresh.id);
      return;
    }
    // Find the active (or default to most recent) and load its snapshot
    const active = conversations.find((c) => c.id === activeId) ?? conversations[0];
    set({
      conversations,
      activeConversationId: active.id,
      patternMessages: active.patternMessages || [],
      strategyMessages: active.strategyMessages || [],
      messages: (active.appMode === 'building'
        ? (active.activeSkillIds.includes('strategy') && !active.activeSkillIds.includes('pattern')
            ? active.strategyMessages
            : active.patternMessages)
        : active.patternMessages) || [],
      appMode: active.appMode,
      strategyConfig: active.strategyConfig,
      backtestResults: active.backtestResults,
      patternMatches: active.patternMatches || [],
      activeDataset: active.activeDataset,
      activeSkillIds: new Set(_normaliseSkillIds(active.activeSkillIds || [])),
      activeMode: active.activeSkillIds?.[0] || 'general',
      // Canvas — restore the workspace the user left this conversation
      // with. Includes each window's dataset id, position, and size.
      chartWindows: active.chartWindows || [],
      focusedWindowId: active.focusedWindowId ?? null,
      // Plus the other session-scoped state that was missing here — the
      // snapshot on the conversation already tracks them, the hydration
      // path just wasn't reading them back. Fixes stale chart data
      // visible after an app reload.
      chartData: active.chartData || [],
      datasets: (active.datasets || []) as never,
      datasetChartData: (active.datasetChartData || {}) as never,
      selectedTimeframe: active.selectedTimeframe ?? null,
      currentDebate: (active.currentDebate ?? null) as never,
      drawings: (active.drawings || []) as never,
      // Historic news — same restore-or-default-to-empty pattern as drawings
      newsEventsBySymbol: (active.newsEventsBySymbol || {}) as never,
      activeNewsSymbol: active.activeNewsSymbol ?? null,
      selectedNewsEventIdBySymbol: (active.selectedNewsEventIdBySymbol || {}) as never,
    });
    savePersistedConversations(conversations, active.id);
  },

  createConversation: () => {
    const state = get();
    // Snapshot current live state into the active conversation first
    const snapped = _snapshotLiveStateInto(state, state.activeConversationId);
    const fresh = makeNewConversation();
    const next = snapped ? [fresh, ...snapped] : [fresh, ...state.conversations];
    set({
      conversations: next,
      activeConversationId: fresh.id,
      // Reset live state to fresh defaults — completely clean session
      patternMessages: [],
      strategyMessages: [],
      messages: [],
      currentScript: '',
      patternMatches: [],
      strategyConfig: null,
      backtestResults: null,
      activeSkillIds: new Set(),
      activeMode: 'general',
      // Session isolation — fresh chart, datasets, debate, drawings
      chartData: [],
      activeDataset: null,
      datasets: [] as never,
      datasetChartData: {} as never,
      datasetRawData: {} as never,
      syncedDatasets: new Set() as never,
      selectedTimeframe: null,
      currentDebate: null as never,
      drawings: [] as never,
      // Historic news — clean slate per new conversation
      newsEventsBySymbol: {} as never,
      activeNewsSymbol: null,
      selectedNewsEventIdBySymbol: {} as never,
      // Canvas — fresh empty workspace for the new conversation
      chartWindows: [],
      focusedWindowId: null,
    });
    savePersistedConversations(next, fresh.id);
    return fresh.id;
  },

  switchConversation: (id) => {
    const state = get();
    if (id === state.activeConversationId) return;
    const target = state.conversations.find((c) => c.id === id);
    if (!target) return;
    // Snapshot current live state into the active conversation first
    const snapped = _snapshotLiveStateInto(state, state.activeConversationId);
    const conversations = snapped ?? state.conversations;
    set({
      conversations,
      activeConversationId: id,
      patternMessages: target.patternMessages || [],
      strategyMessages: target.strategyMessages || [],
      messages: target.activeSkillIds?.[0] === 'strategy' ? (target.strategyMessages || []) : (target.patternMessages || []),
      currentScript: target.currentScript || '',
      patternMatches: target.patternMatches || [],
      strategyConfig: target.strategyConfig,
      backtestResults: target.backtestResults,
      activeDataset: target.activeDataset,
      activeSkillIds: new Set(_normaliseSkillIds(target.activeSkillIds || [])),
      activeMode: target.activeSkillIds?.[0] || 'general',
      appMode: target.appMode,
      // Session isolation — restore chart, datasets, debate, drawings
      chartData: target.chartData || [],
      datasets: (target.datasets || []) as never,
      datasetChartData: (target.datasetChartData || {}) as never,
      selectedTimeframe: target.selectedTimeframe ?? null,
      currentDebate: (target.currentDebate ?? null) as never,
      drawings: (target.drawings || []) as never,
      // Historic news — restore this conversation's own event set,
      // or empty if it never ran historic_news. Without this the news
      // from the prior conversation stays on the chart.
      newsEventsBySymbol: (target.newsEventsBySymbol || {}) as never,
      activeNewsSymbol: target.activeNewsSymbol ?? null,
      selectedNewsEventIdBySymbol: (target.selectedNewsEventIdBySymbol || {}) as never,
      // Canvas — restore this conversation's own chart windows layout.
      // Every conversation has its own workspace: N windows, their
      // sizes, positions, which dataset each one shows.
      chartWindows: target.chartWindows || [],
      focusedWindowId: target.focusedWindowId ?? null,
    });
    savePersistedConversations(conversations, id);
  },

  deleteConversation: (id) => {
    const state = get();
    const remaining = state.conversations.filter((c) => c.id !== id);
    if (remaining.length === 0) {
      // Always keep at least one — create a fresh empty conversation
      const fresh = makeNewConversation();
      set({
        conversations: [fresh],
        activeConversationId: fresh.id,
        patternMessages: [],
        strategyMessages: [],
        messages: [],
        currentScript: '',
        patternMatches: [],
        strategyConfig: null,
        backtestResults: null,
        activeSkillIds: new Set(['pattern']),
        activeMode: 'pattern',
        // Session isolation — fresh canvas too
        chartData: [],
        activeDataset: null,
        datasets: [] as never,
        datasetChartData: {} as never,
        datasetRawData: {} as never,
        syncedDatasets: new Set() as never,
        selectedTimeframe: null,
        currentDebate: null as never,
        drawings: [] as never,
        newsEventsBySymbol: {} as never,
        activeNewsSymbol: null,
        selectedNewsEventIdBySymbol: {} as never,
        chartWindows: [],
        focusedWindowId: null,
      });
      savePersistedConversations([fresh], fresh.id);
      return;
    }
    if (id === state.activeConversationId) {
      // Switch to the most recent remaining conversation — restore its
      // full workspace (messages + canvas + chart data + drawings etc),
      // not just a subset. Previously this path only restored messages
      // and activeDataset, which meant deleting the active conversation
      // left stale chart data / windows from the deleted thread visible.
      const next = remaining[0];
      set({
        conversations: remaining,
        activeConversationId: next.id,
        patternMessages: next.patternMessages || [],
        strategyMessages: next.strategyMessages || [],
        messages: next.patternMessages || [],
        currentScript: next.currentScript || '',
        patternMatches: next.patternMatches || [],
        strategyConfig: next.strategyConfig,
        backtestResults: next.backtestResults,
        activeDataset: next.activeDataset,
        activeSkillIds: new Set(_normaliseSkillIds(next.activeSkillIds || ['pattern'])),
        activeMode: next.activeSkillIds?.[0] || 'pattern',
        appMode: next.appMode,
        // Session isolation — same restore list as switchConversation
        chartData: next.chartData || [],
        datasets: (next.datasets || []) as never,
        datasetChartData: (next.datasetChartData || {}) as never,
        selectedTimeframe: next.selectedTimeframe ?? null,
        currentDebate: (next.currentDebate ?? null) as never,
        drawings: (next.drawings || []) as never,
        newsEventsBySymbol: (next.newsEventsBySymbol || {}) as never,
        activeNewsSymbol: next.activeNewsSymbol ?? null,
        selectedNewsEventIdBySymbol: (next.selectedNewsEventIdBySymbol || {}) as never,
        chartWindows: next.chartWindows || [],
        focusedWindowId: next.focusedWindowId ?? null,
      });
      savePersistedConversations(remaining, next.id);
    } else {
      set({ conversations: remaining });
      savePersistedConversations(remaining, state.activeConversationId);
    }
  },

  renameConversation: (id, title) => {
    const state = get();
    const conversations = state.conversations.map((c) =>
      c.id === id ? { ...c, title: title.trim() || c.title, updatedAt: Date.now() } : c
    );
    set({ conversations });
    savePersistedConversations(conversations, state.activeConversationId);
  },

  // Mode
  activeMode: 'pattern',
  setMode: (mode) => set((state) => {
    const next = new Set(state.activeSkillIds);
    next.clear();
    next.add(mode);
    return {
      activeMode: mode,
      activeSkillIds: next,
      messages: mode === 'strategy' ? state.strategyMessages : state.patternMessages,
    };
  }),

  // Skill system
  skills: [],
  activeSkillIds: new Set(['pattern']),
  skillsLoaded: false,
  loadSkills: async () => {
    try {
      const { listSkills } = await import('@/lib/api');
      const skills = await listSkills();
      // Client-side filter for temporarily-hidden output tabs. The skills
      // are served from the backend SkillRegistry which caches SKILL.md at
      // Python import time, so YAML edits there don't propagate until the
      // server restarts. This filter guarantees the UI is consistent with
      // the *current* product intent regardless of backend cache state.
      // To re-enable pine_script, remove it from HIDDEN_OUTPUT_TAB_IDS below.
      const HIDDEN_OUTPUT_TAB_IDS = new Set<string>(['pine_script']);
      const filtered = skills.map((s) => ({
        ...s,
        output_tabs: (s.output_tabs || []).filter((t) => !HIDDEN_OUTPUT_TAB_IDS.has(t.id)),
      }));
      set({ skills: filtered, skillsLoaded: true });
      // eslint-disable-next-line no-console
      console.log(`[store] loaded ${filtered.length} skills:`, filtered.map(s => s.id));
    } catch (err) {
      console.warn('[store] failed to load skills:', err);
      set({ skillsLoaded: true });
    }
  },
  setActiveSkills: (ids) => set((state) => {
    // Empty set is allowed: the chat falls through to the backend's general
    // handler (no skill dispatch, no tool_calls, just free-form LLM chat).
    // Normalise in case the caller passed a retired skill id (legacy
    // UI code, old saved state, external callers).
    const normalised = new Set(_normaliseSkillIds(ids));
    const primary = Array.from(normalised)[0] || 'general';
    return {
      activeSkillIds: normalised,
      activeMode: primary,
      messages: primary === 'strategy' ? state.strategyMessages : state.patternMessages,
    };
  }),

  // Datasets
  datasets: [],
  activeDataset: null,
  datasetChartData: {},
  datasetRawData: {},
  syncedDatasets: new Set(),
  addDataset: (dataset, chartData, rawData) => {
    set((state) => {
      // Every fetched dataset gets its OWN chart window. No reuse of the
      // focused one, no retargeting. This matches the UX where the chat
      // is the sole way to spawn charts: each "fetch TICKER" produces a
      // new window. If a window for this dataset somehow already exists
      // (e.g. the same dataset was fetched twice in a row), we just
      // refocus it instead of creating a duplicate.
      const existing = state.chartWindows.find((w) => w.datasetId === dataset.id);
      let nextWindows = state.chartWindows;
      let nextFocused = state.focusedWindowId;
      const zTop = state.chartWindows.reduce((m, w) => Math.max(m, w.zIndex), 0) + 1;

      if (existing) {
        nextFocused = existing.id;
        nextWindows = state.chartWindows.map((w) =>
          w.id === existing.id ? { ...w, zIndex: zTop } : w
        );
      } else {
        const wid = (typeof crypto !== "undefined" && crypto.randomUUID)
          ? crypto.randomUUID()
          : `w_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        // Default compact size — fits 2-3 charts side-by-side on a
        // typical laptop Canvas without immediate resizing. Subsequent
        // windows inherit the previous window's size (so if the user
        // resized it to be bigger/smaller, new ones match), cascaded by
        // a small offset so they don't stack perfectly on top of each
        // other.
        const DEFAULT_W = 560;
        const DEFAULT_H = 360;
        const last = state.chartWindows[state.chartWindows.length - 1];
        const isFirst = state.chartWindows.length === 0;
        const cascadeX = isFirst ? 20 : (last?.x ?? 0) + 32;
        const cascadeY = isFirst ? 20 : (last?.y ?? 0) + 32;
        const w = last?.width && last.width > 0 ? last.width : DEFAULT_W;
        const h = last?.height && last.height > 0 ? last.height : DEFAULT_H;
        nextWindows = [
          ...state.chartWindows,
          { id: wid, datasetId: dataset.id, x: cascadeX, y: cascadeY, width: w, height: h, zIndex: zTop },
        ];
        nextFocused = wid;
      }

      return {
        datasets: [...state.datasets, dataset],
        datasetChartData: { ...state.datasetChartData, [dataset.id]: chartData },
        datasetRawData: { ...state.datasetRawData, [dataset.id]: rawData },
        activeDataset: dataset.id,
        chartData,
        chartWindows: nextWindows,
        focusedWindowId: nextFocused,
      };
    });
    // Snapshot so chart data persists across conversation switches
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
  },

  addDatasetToConversation: (conversationId, dataset, chartData, rawData) => {
    let found = false;
    set((state) => {
      const idx = state.conversations.findIndex((c) => c.id === conversationId);
      if (idx === -1) return {} as Partial<typeof state>;
      found = true;

      const convo = state.conversations[idx];
      // Existing snapshot data — guard every field because older
      // conversations may have been created before these fields
      // existed.
      const prevDatasets = convo.datasets || [];
      const prevDatasetChartData = convo.datasetChartData || {};
      const prevChartWindows = convo.chartWindows || [];

      // Skip if this dataset was already added (guards against a
      // duplicate tool_call firing or the user re-sending the same
      // message).
      if (prevDatasets.some((d) => d.id === dataset.id)) {
        return {} as Partial<typeof state>;
      }

      // Cascade window placement same as live addDataset.
      const DEFAULT_W = 560;
      const DEFAULT_H = 360;
      const last = prevChartWindows[prevChartWindows.length - 1];
      const isFirst = prevChartWindows.length === 0;
      const cascadeX = isFirst ? 20 : (last?.x ?? 0) + 32;
      const cascadeY = isFirst ? 20 : (last?.y ?? 0) + 32;
      const w = last?.width && last.width > 0 ? last.width : DEFAULT_W;
      const h = last?.height && last.height > 0 ? last.height : DEFAULT_H;
      const zTop = prevChartWindows.reduce((m, cw) => Math.max(m, cw.zIndex), 0) + 1;
      const wid = (typeof crypto !== "undefined" && crypto.randomUUID)
        ? crypto.randomUUID()
        : `w_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const newChartWindow = {
        id: wid,
        datasetId: dataset.id,
        x: cascadeX, y: cascadeY,
        width: w, height: h,
        zIndex: zTop,
      };

      const updated: Conversation = {
        ...convo,
        // Snapshot the metadata shape (id/name/metadata) — matches
        // what _snapshotLiveStateInto writes.
        datasets: [...prevDatasets, { id: dataset.id, name: dataset.name, metadata: dataset.metadata }],
        datasetChartData: { ...prevDatasetChartData, [dataset.id]: chartData },
        chartWindows: [...prevChartWindows, newChartWindow],
        focusedWindowId: wid,
        activeDataset: dataset.id,
        chartData,
        updatedAt: Date.now(),
      };

      const nextConversations = [...state.conversations];
      nextConversations[idx] = updated;
      nextConversations.sort((a, b) => b.updatedAt - a.updatedAt);
      savePersistedConversations(nextConversations, state.activeConversationId);
      return { conversations: nextConversations };
    });
    // `rawData` is only used by the live addDataset path for the CSV
    // raw-bar cache; the persisted conversation snapshot doesn't
    // carry it. Callers who need raw bars later will re-fetch.
    void rawData;
    return found;
  },

  markSynced: (id) =>
    set((state) => ({
      syncedDatasets: new Set([...state.syncedDatasets, id]),
    })),
  setActiveDataset: (id) =>
    set((state) => {
      // Keep the focused window in sync with activeDataset so legacy
      // skill processors that read `activeDataset` still target the
      // right chart. If no window shows this dataset yet, retarget the
      // currently-focused window (or the first window) to it.
      let nextWindows = state.chartWindows;
      let nextFocused = state.focusedWindowId;
      if (id) {
        const existing = state.chartWindows.find((w) => w.datasetId === id);
        if (existing) {
          nextFocused = existing.id;
          const zTop = state.chartWindows.reduce((m, w) => Math.max(m, w.zIndex), 0);
          nextWindows = state.chartWindows.map((w) =>
            w.id === existing.id ? { ...w, zIndex: zTop + 1 } : w
          );
        } else if (state.focusedWindowId) {
          nextWindows = state.chartWindows.map((w) =>
            w.id === state.focusedWindowId ? { ...w, datasetId: id } : w
          );
        }
      }
      return {
        activeDataset: id,
        chartData: id ? state.datasetChartData[id] || [] : [],
        patternMatches: [],
        chartWindows: nextWindows,
        focusedWindowId: nextFocused,
      };
    }),

  // ===== Canvas / chart windows =====
  chartWindows: [],
  focusedWindowId: null,
  addChartWindow: (datasetId, opts) => {
    const wid = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID()
      : `w_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set((state) => {
      const zTop = state.chartWindows.reduce((m, w) => Math.max(m, w.zIndex), 0) + 1;
      // Compact defaults — matches addDataset's cascade sizing so
      // programmatic window-spawning looks identical to the chat-driven
      // path. Override via opts when callers want something specific.
      const width = opts?.width ?? 560;
      const height = opts?.height ?? 360;
      const lastW = state.chartWindows[state.chartWindows.length - 1];
      const x = opts?.x ?? (lastW ? Math.min(lastW.x + 32, 400) : 20);
      const y = opts?.y ?? (lastW ? Math.min(lastW.y + 32, 300) : 20);
      const newWindow = { id: wid, datasetId, x, y, width, height, zIndex: zTop };
      return {
        chartWindows: [...state.chartWindows, newWindow],
        focusedWindowId: wid,
        // Update activeDataset for legacy skill compat when we spawn
        // with a real dataset.
        activeDataset: datasetId ?? state.activeDataset,
        chartData: datasetId ? state.datasetChartData[datasetId] || state.chartData : state.chartData,
      };
    });
    // Persist so the canvas layout survives a conversation switch or
    // page reload. Every mutation snapshots — cheap because the snapshot
    // writes to localStorage (not a network round-trip).
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
    return wid;
  },
  removeChartWindow: (id) => {
    set((state) => {
      const remaining = state.chartWindows.filter((w) => w.id !== id);
      let nextFocused = state.focusedWindowId;
      let nextActive = state.activeDataset;
      let nextChartData = state.chartData;
      if (state.focusedWindowId === id) {
        // Focus the next-highest-z window (if any); otherwise clear.
        const top = remaining.length > 0
          ? remaining.reduce((best, w) => (w.zIndex > best.zIndex ? w : best), remaining[0])
          : null;
        nextFocused = top?.id ?? null;
        nextActive = top?.datasetId ?? null;
        nextChartData = top?.datasetId
          ? state.datasetChartData[top.datasetId] || []
          : [];
      }
      return {
        chartWindows: remaining,
        focusedWindowId: nextFocused,
        activeDataset: nextActive,
        chartData: nextChartData,
      };
    });
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
  },
  updateChartWindow: (id, patch) => {
    set((state) => ({
      chartWindows: state.chartWindows.map((w) => (w.id === id ? { ...w, ...patch } : w)),
    }));
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
  },
  focusChartWindow: (id) => {
    set((state) => {
      const target = state.chartWindows.find((w) => w.id === id);
      if (!target) return {} as Partial<typeof state>;
      const zTop = state.chartWindows.reduce((m, w) => Math.max(m, w.zIndex), 0);
      return {
        focusedWindowId: id,
        chartWindows: state.chartWindows.map((w) =>
          w.id === id ? { ...w, zIndex: zTop + 1 } : w
        ),
        activeDataset: target.datasetId ?? state.activeDataset,
        chartData: target.datasetId
          ? state.datasetChartData[target.datasetId] || state.chartData
          : state.chartData,
      };
    });
    // Focus changes z-index and activeDataset, both of which need to
    // persist so a conversation's last-focused window is restored.
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
  },
  setChartWindowDataset: (id, datasetId) => {
    set((state) => ({
      chartWindows: state.chartWindows.map((w) =>
        w.id === id ? { ...w, datasetId } : w
      ),
      // If we're retargeting the focused window, sync legacy state.
      activeDataset: state.focusedWindowId === id ? datasetId : state.activeDataset,
      chartData: state.focusedWindowId === id && datasetId
        ? state.datasetChartData[datasetId] || []
        : state.chartData,
    }));
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
  },

  addNewsWindow: (item) => {
    const wid = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID()
      : `w_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set((state) => {
      // Dedupe — if this news item is already pinned, focus it instead
      // of spawning a duplicate.
      const existing = state.chartWindows.find(
        (w) => w.kind === "news" && w.newsItem?.id === item.id
      );
      const zTop = state.chartWindows.reduce((m, w) => Math.max(m, w.zIndex), 0) + 1;
      if (existing) {
        return {
          chartWindows: state.chartWindows.map((w) =>
            w.id === existing.id ? { ...w, zIndex: zTop } : w
          ),
          focusedWindowId: existing.id,
        };
      }
      // Cascade placement so multiple pins don't stack on top of each
      // other. News windows are wider than charts (480x420) because
      // article copy reads better in a landscape-ish rectangle.
      const lastW = state.chartWindows[state.chartWindows.length - 1];
      const x = lastW ? Math.min(lastW.x + 32, 400) : 40;
      const y = lastW ? Math.min(lastW.y + 32, 300) : 40;
      const newWindow = {
        id: wid,
        kind: "news" as const,
        datasetId: null,
        newsItem: item,
        x, y,
        width: 480,
        height: 420,
        zIndex: zTop,
        title: item.headline,
      };
      return {
        chartWindows: [...state.chartWindows, newWindow],
        focusedWindowId: wid,
      };
    });
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
    return wid;
  },

  addSkillWindow: (opts) => {
    const wid = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID()
      : `w_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set((state) => {
      // Source resolution priority:
      //   1. Explicit opts.sources (caller-provided, from the planner)
      //   2. Module-level override (planExecutor sets it per step)
      //   3. Currently-focused chart window
      //   4. Most-recently focused chart (highest zIndex among charts)
      //
      // Only CHART-kind windows are used as sources — skill-to-skill
      // chains aren't rendered (yet) and would clutter the provenance
      // graph. Previously the logic only did step 3, which failed
      // after the first skill run because focus had moved to the
      // newly-spawned skill window. Steps 2 and 4 below catch that
      // case.
      let sources = opts.sources;
      if (!sources || sources.length === 0) {
        // 2. Planner override (set per-step by planExecutor). The
        //    override is a window id chosen by the multi-step
        //    planner or derived from "the chart this step's data
        //    came from".
        const override = getCanvasSourceOverride();
        if (override && state.chartWindows.some((w) => w.id === override)) {
          sources = [override];
        }
      }
      if (!sources || sources.length === 0) {
        // 3. Currently-focused chart window
        const focusedChart = state.chartWindows.find(
          (w) => w.id === state.focusedWindowId && (w.kind ?? "chart") === "chart"
        );
        if (focusedChart) sources = [focusedChart.id];
      }
      if (!sources || sources.length === 0) {
        // 4. Highest-zIndex chart (= most-recently focused chart)
        const chartWindows = state.chartWindows.filter((w) => (w.kind ?? "chart") === "chart");
        if (chartWindows.length > 0) {
          const top = chartWindows.reduce((best, w) => (w.zIndex > best.zIndex ? w : best), chartWindows[0]);
          sources = [top.id];
        } else {
          sources = [];
        }
      }
      const edgeLabel = opts.edgeLabel ?? _edgeLabelForComponent(opts.componentId);

      // Dedupe by componentId — re-running a skill should reuse its
      // window, not stack N copies. Most components read live state
      // from the store so they refresh automatically.
      const existing = state.chartWindows.find(
        (w) => w.kind === "skill" && w.skillContent?.componentId === opts.componentId
      );
      const zTop = state.chartWindows.reduce((m, w) => Math.max(m, w.zIndex), 0) + 1;
      if (existing) {
        return {
          chartWindows: state.chartWindows.map((w) =>
            w.id === existing.id
              ? {
                  ...w,
                  zIndex: zTop,
                  title: opts.title ?? w.title,
                  skillContent: { componentId: opts.componentId, props: opts.props ?? w.skillContent?.props },
                  // Update sources on re-run so the edges track the
                  // latest chart the user ran this skill against.
                  sources: sources.length > 0 ? sources : w.sources,
                  edgeLabel: edgeLabel ?? w.edgeLabel,
                }
              : w
          ),
          focusedWindowId: existing.id,
        };
      }
      // New window — use explicit position from caller (for laying
      // out multi-tab skill flows), else cascade from the last
      // window. Skill windows default to larger sizes than charts
      // because they're usually data-heavy (tables, lists, debate
      // threads).
      const lastW = state.chartWindows[state.chartWindows.length - 1];
      const x = opts.x ?? (lastW ? Math.min(lastW.x + 32, 400) : 40);
      const y = opts.y ?? (lastW ? Math.min(lastW.y + 32, 300) : 40);
      const newWindow = {
        id: wid,
        kind: "skill" as const,
        datasetId: null,
        skillContent: { componentId: opts.componentId, props: opts.props },
        x, y,
        width: opts.width ?? 640,
        height: opts.height ?? 480,
        zIndex: zTop,
        title: opts.title,
        sources,
        edgeLabel,
      };
      return {
        chartWindows: [...state.chartWindows, newWindow],
        focusedWindowId: wid,
      };
    });
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
    return wid;
  },

  addSkillLauncherWindow: (opts) => {
    const wid = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID()
      : `w_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    set((state) => {
      const zTop = state.chartWindows.reduce((m, w) => Math.max(m, w.zIndex), 0) + 1;
      const lastW = state.chartWindows[state.chartWindows.length - 1];
      const x = opts.x ?? (lastW ? Math.min(lastW.x + 32, 400) : 80);
      const y = opts.y ?? (lastW ? Math.min(lastW.y + 32, 300) : 80);
      const newWindow: import('@/types').ChartWindow = {
        id: wid,
        kind: "skill_launcher",
        datasetId: null,
        launcher: { skillId: opts.skillId, status: "idle" },
        x, y,
        width: opts.width ?? 300,
        height: opts.height ?? 180,
        zIndex: zTop,
        sources: opts.sources ?? [],
      };
      return {
        chartWindows: [...state.chartWindows, newWindow],
        focusedWindowId: wid,
      };
    });
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
    return wid;
  },

  addWindowSource: (targetId, sourceId) => {
    if (targetId === sourceId) return; // no self-loops
    set((state) => {
      const chartWindows = state.chartWindows.map((w) => {
        if (w.id !== targetId) return w;
        const existing = new Set(w.sources ?? []);
        if (existing.has(sourceId)) return w;
        existing.add(sourceId);
        return { ...w, sources: Array.from(existing) };
      });
      return { chartWindows };
    });
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
  },

  removeWindowSource: (targetId, sourceId) => {
    set((state) => ({
      chartWindows: state.chartWindows.map((w) =>
        w.id === targetId
          ? { ...w, sources: (w.sources ?? []).filter((s) => s !== sourceId) }
          : w,
      ),
    }));
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
  },

  wireDraft: null,
  setWireDraft: (draft) => set({ wireDraft: draft }),

  expandedWindowId: null,
  setExpandedWindowId: (id) => {
    set({ expandedWindowId: id });
    // Don't snapshot — expand/collapse is an ephemeral UI state, not
    // something worth persisting across conversation switches.
  },

  // Scripts
  scripts: [],
  addScript: (script) =>
    set((state) => ({ scripts: [...state.scripts, script] })),
  removeScript: (id) =>
    set((state) => ({ scripts: state.scripts.filter((s) => s.id !== id) })),

  // Messages
  patternMessages: [],
  strategyMessages: [],
  messages: [],
  addMessage: (message) => {
    const newId = crypto.randomUUID();
    set((state) => {
      const newMsg = { ...message, id: newId, timestamp: new Date().toISOString() };
      const isStrategy = state.activeMode === 'strategy';
      const patternMessages = isStrategy ? state.patternMessages : [...state.patternMessages, newMsg];
      const strategyMessages = isStrategy ? [...state.strategyMessages, newMsg] : state.strategyMessages;
      const messages = isStrategy ? strategyMessages : patternMessages;
      const next = { ...state, patternMessages, strategyMessages, messages };
      const conversations = _snapshotLiveStateInto(next, state.activeConversationId);
      return conversations
        ? { patternMessages, strategyMessages, messages, conversations }
        : { patternMessages, strategyMessages, messages };
    });
    return newId;
  },
  updateMessage: (id, patch) =>
    set((state) => {
      const apply = (msgs: Message[]) => msgs.map((m) => (m.id === id ? { ...m, ...patch } : m));
      const patternMessages = apply(state.patternMessages);
      const strategyMessages = apply(state.strategyMessages);
      const isStrategy = state.activeMode === 'strategy';
      const messages = isStrategy ? strategyMessages : patternMessages;
      const next = { ...state, patternMessages, strategyMessages, messages };
      const conversations = _snapshotLiveStateInto(next, state.activeConversationId);
      return conversations
        ? { patternMessages, strategyMessages, messages, conversations }
        : { patternMessages, strategyMessages, messages };
    }),

  // Backtest
  backtestResults: null,
  setBacktestResults: (results) => set((state) => {
    const next = { ...state, backtestResults: results };
    const conversations = _snapshotLiveStateInto(next, state.activeConversationId);
    return conversations ? { backtestResults: results, conversations } : { backtestResults: results };
  }),

  // Current script (lifted from RightSidebar for persistence)
  currentScript: '',
  setCurrentScript: (script) => set((state) => {
    const next = { ...state, currentScript: script };
    const conversations = _snapshotLiveStateInto(next, state.activeConversationId);
    return conversations ? { currentScript: script, conversations } : { currentScript: script };
  }),

  // Indicators — params must match backend __init__ signatures exactly
  indicators: [
    { name: 'SMA', backendName: 'sma', active: false, params: { period: '20' } },
    { name: 'EMA', backendName: 'ema', active: false, params: { period: '20' } },
    { name: 'RSI', backendName: 'rsi', active: false, params: { period: '14' } },
    { name: 'MACD', backendName: 'macd', active: false, params: { fast_period: '12', slow_period: '26', signal_period: '9' } },
    { name: 'Bollinger Bands', backendName: 'bollinger', active: false, params: { period: '20', num_std: '2' } },
    { name: 'ATR', backendName: 'atr', active: false, params: { period: '14' } },
    { name: 'VWAP', backendName: 'vwap', active: false, params: { reset_period: '1D' } },
  ] as IndicatorConfig[],
  toggleIndicator: (name) =>
    set((state) => {
      const target = state.indicators.find((i) => i.name === name);
      const isPine = target?.script?.startsWith("__PINE__") || (target as any)?._precomputed;
      const turningOff = target?.active;
      return {
        indicators: state.indicators.map((ind) =>
          ind.name === name ? { ...ind, active: !ind.active } : ind
        ),
        // Clear Pine drawings when a Pine indicator is toggled off
        ...(isPine && turningOff ? { pineDrawings: null, pineDrawingsPlotData: null } : {}),
      };
    }),
  updateIndicatorParams: (name, params) =>
    set((state) => ({
      indicators: state.indicators.map((ind) =>
        ind.name === name ? { ...ind, params, active: false } : ind
      ),
    })),
  removeIndicator: (name) =>
    set((state) => {
      const target = state.indicators.find((i) => i.name === name);
      const isPine = target?.script?.startsWith("__PINE__") || (target as any)?._precomputed;
      return {
        indicators: state.indicators.filter((ind) => ind.name !== name),
        // Clear Pine drawings when a Pine indicator is removed
        ...(isPine ? { pineDrawings: null, pineDrawingsPlotData: null } : {}),
      };
    }),
  addCustomIndicator: (ind) =>
    set((state) => {
      // Prevent duplicates — replace if same name exists
      const filtered = state.indicators.filter((i) => i.name !== ind.name);
      return { indicators: [...filtered, ind] };
    }),

  // Chart data
  chartData: [],
  selectedTimeframe: null,
  setSelectedTimeframe: (tf) =>
    set((state) => {
      const id = state.activeDataset;
      if (!id) return {};
      const raw = state.datasetRawData[id];
      if (!raw || raw.length === 0) return {};

      // Resolve the bars the focused window should display at this
      // timeframe.
      //   - Explicit tf  → resample raw → tf
      //   - Auto (null) → resampleOHLC re-derives the "fit to ~6000
      //                   bars" default from raw, same logic the
      //                   loader originally applied at addDataset
      //                   time. We can't just restore the old
      //                   datasetChartData here because we've been
      //                   overwriting that slot on each timeframe
      //                   change; re-deriving from raw is the
      //                   authoritative source of truth.
      const nextBars =
        tf === null
          ? resampleOHLC(raw).data
          : resampleToTimeframe(raw, tf);

      // Multi-chart safety: each ChartWindow reads
      // `datasetChartData[w.datasetId]` directly, NOT the global
      // chartData. Previously this action only updated chartData, so
      // clicking "2h" did nothing to the window on screen.
      // Now we update the per-dataset slot so the focused window picks
      // up the resampled bars; the legacy global chartData stays in
      // sync for backward compat with skill processors that still
      // read it.
      //
      // Unfocused windows with OTHER datasets keep their previous
      // chart data — timeframe is per-focused-chart, same behavior
      // the single-chart UI always had.
      return {
        selectedTimeframe: tf,
        chartData: nextBars,
        datasetChartData: { ...state.datasetChartData, [id]: nextBars },
      };
    }),

  // Pattern matches
  patternMatches: [],
  patternMatchesByDataset: {},
  lastScriptResult: null,
  setPatternMatches: (matches) => set((state) => {
    const next = { ...state, patternMatches: matches };
    const conversations = _snapshotLiveStateInto(next, state.activeConversationId);
    return conversations ? { patternMatches: matches, conversations } : { patternMatches: matches };
  }),
  setPatternMatchesForDataset: (datasetId, matches) => set((state) => {
    const nextByDataset = { ...state.patternMatchesByDataset, [datasetId]: matches };
    // Keep the legacy global patternMatches in sync with the focused
    // chart so existing consumers (PatternMatches tab, CLI, etc.) keep
    // working during the multi-chart transition.
    const focused = state.chartWindows.find((w) => w.id === state.focusedWindowId);
    const nextMatches = focused?.datasetId === datasetId ? matches : state.patternMatches;
    const next = { ...state, patternMatchesByDataset: nextByDataset, patternMatches: nextMatches };
    const conversations = _snapshotLiveStateInto(next, state.activeConversationId);
    return conversations
      ? { patternMatchesByDataset: nextByDataset, patternMatches: nextMatches, conversations }
      : { patternMatchesByDataset: nextByDataset, patternMatches: nextMatches };
  }),
  setLastScriptResult: (result) => set({ lastScriptResult: result }),

  // Historic News — produced by the historic_news skill
  newsEventsBySymbol: {},
  activeNewsSymbol: null,
  selectedNewsEventIdBySymbol: {},
  setNewsEvents: (events, symbol) => set((state) => {
    // APPEND semantics — a fresh fetch for a new symbol coexists with
    // previously-fetched symbols. Same symbol → overwrite that slot.
    const nextMap = { ...state.newsEventsBySymbol, [symbol]: events };
    const firstId = events.length > 0 ? events[0].id : null;
    const nextSelected = { ...state.selectedNewsEventIdBySymbol, [symbol]: firstId };
    const next = {
      ...state,
      newsEventsBySymbol: nextMap,
      activeNewsSymbol: symbol,              // focus the newly-added tab
      selectedNewsEventIdBySymbol: nextSelected,
    };
    const conversations = _snapshotLiveStateInto(next, state.activeConversationId);
    const base = {
      newsEventsBySymbol: nextMap,
      activeNewsSymbol: symbol,
      selectedNewsEventIdBySymbol: nextSelected,
    };
    return conversations ? { ...base, conversations } : base;
  }),
  setActiveNewsSymbol: (symbol) => set({ activeNewsSymbol: symbol }),
  setSelectedNewsEventId: (symbol, id) => set((state) => ({
    selectedNewsEventIdBySymbol: { ...state.selectedNewsEventIdBySymbol, [symbol]: id },
  })),
  clearNewsEvents: (symbol) => set((state) => {
    if (!symbol) {
      // Clear everything
      return {
        newsEventsBySymbol: {},
        activeNewsSymbol: null,
        selectedNewsEventIdBySymbol: {},
      };
    }
    // Clear just one symbol's bucket
    const nextMap = { ...state.newsEventsBySymbol };
    delete nextMap[symbol];
    const nextSelected = { ...state.selectedNewsEventIdBySymbol };
    delete nextSelected[symbol];
    // If we just removed the active tab, switch to another one (if any)
    let nextActive: string | null = state.activeNewsSymbol;
    if (state.activeNewsSymbol === symbol) {
      const remaining = Object.keys(nextMap);
      nextActive = remaining.length > 0 ? remaining[0] : null;
    }
    return {
      newsEventsBySymbol: nextMap,
      activeNewsSymbol: nextActive,
      selectedNewsEventIdBySymbol: nextSelected,
    };
  }),

  // Analysis
  analysisResults: null,
  setAnalysisResults: (results) => set({ analysisResults: results }),

  // Pattern Selector
  patternSelectorActive: false,
  setPatternSelectorActive: (active) => set({ patternSelectorActive: active }),
  capturedPattern: null,
  setCapturedPattern: (data) => set({ capturedPattern: data }),

  // Pine drawings
  pineDrawings: null,
  pineDrawingsPlotData: null,
  setPineDrawings: (drawings, plotData) => set({ pineDrawings: drawings, pineDrawingsPlotData: plotData || null }),

  // Theme
  darkMode: true,
  toggleDarkMode: () =>
    set((state) => {
      const next = !state.darkMode;
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('dark', next);
        // Force lightweight-charts to update with new theme (requires chart recreate)
      }
      return { darkMode: next };
    }),

  // Chat input prefill
  chatInputDraft: '',
  setChatInputDraft: (text) => set({ chatInputDraft: text }),

  // Strategy config
  strategyConfig: null,
  setStrategyConfig: (config) => set((state) => {
    const next = { ...state, strategyConfig: config };
    const conversations = _snapshotLiveStateInto(next, state.activeConversationId);
    return conversations ? { strategyConfig: config, conversations } : { strategyConfig: config };
  }),

  // Trade plotting
  plottedTrades: [],
  setPlottedTrades: (trades) => set({ plottedTrades: trades }),
  highlightedTradeId: null,
  setHighlightedTradeId: (id) => set({ highlightedTradeId: id }),

  // Chart focus
  chartFocus: null,
  chartFocusByDataset: {},
  setChartFocus: (focus) => set({ chartFocus: focus }),
  setChartFocusForDataset: (datasetId, focus) => set((state) => ({
    chartFocusByDataset: { ...state.chartFocusByDataset, [datasetId]: focus },
  })),

  // Drawing tools
  activeDrawingTool: null,
  setActiveDrawingTool: (tool) => set({ activeDrawingTool: tool }),
  drawings: [],
  setDrawings: (drawings) => set({ drawings }),
  deleteSelectedDrawing: () =>
    set((state) => ({
      drawings: state.drawings.filter((d) => !d.selected),
    })),

  // ===== Playground Mode =====
  appMode: 'building',
  setAppMode: (mode) =>
    set((s) => {
      const next: Partial<typeof s> = { appMode: mode };
      // When entering playground with no cursor set, start with some initial context
      if (mode === "playground" && s.playgroundReplay.currentBarIndex === 0) {
        const activeId = s.activeDataset;
        const data = activeId ? s.datasetChartData[activeId] : null;
        const len = data?.length ?? 0;
        if (len > 0) {
          const initialCursor = Math.min(Math.floor(len * 0.3), len - 1);
          next.playgroundReplay = { ...s.playgroundReplay, currentBarIndex: initialCursor, totalBars: len };
        }
      }
      // Snapshot the appMode change into the active conversation so it sticks
      const merged = { ...s, ...next };
      const conversations = _snapshotLiveStateInto(merged, s.activeConversationId);
      if (conversations) next.conversations = conversations;
      return next as any;
    }),

  playgroundReplay: { isPlaying: false, speed: 1, currentBarIndex: 0, totalBars: 0 },
  setReplayPlaying: (playing) =>
    set((s) => ({ playgroundReplay: { ...s.playgroundReplay, isPlaying: playing } })),
  setReplaySpeed: (speed) =>
    set((s) => ({ playgroundReplay: { ...s.playgroundReplay, speed } })),
  setReplayBarIndex: (idx) =>
    set((s) => ({ playgroundReplay: { ...s.playgroundReplay, currentBarIndex: idx } })),
  setReplayTotalBars: (total) =>
    set((s) => ({
      playgroundReplay: {
        ...s.playgroundReplay,
        totalBars: total,
        currentBarIndex: Math.min(s.playgroundReplay.currentBarIndex, Math.max(0, total - 1)),
      },
    })),
  resetReplay: () =>
    set((s) => ({
      playgroundReplay: { ...s.playgroundReplay, currentBarIndex: 0, isPlaying: false },
    })),

  demoWallet: { initialBalance: 10000, balance: 10000 },
  resetWallet: (amount) =>
    set({
      demoWallet: { initialBalance: amount ?? 10000, balance: amount ?? 10000 },
      positions: [],
      perpOrders: [],
      closedTrades: [],
      walletEquityHistory: [],
    }),
  adjustWalletBalance: (delta) =>
    set((s) => ({ demoWallet: { ...s.demoWallet, balance: s.demoWallet.balance + delta } })),

  positions: [],
  setPositions: (positions) => set({ positions }),
  addPosition: (position) => set((s) => ({ positions: [...s.positions, position] })),
  updatePosition: (id, patch) =>
    set((s) => ({ positions: s.positions.map((p) => (p.id === id ? { ...p, ...patch } : p)) })),
  removePosition: (id) => set((s) => ({ positions: s.positions.filter((p) => p.id !== id) })),

  perpOrders: [],
  setPerpOrders: (orders) => set({ perpOrders: orders }),
  addPerpOrder: (order) => set((s) => ({ perpOrders: [...s.perpOrders, order] })),
  cancelPerpOrder: (id) =>
    set((s) => ({
      perpOrders: s.perpOrders.map((o) => (o.id === id ? { ...o, status: 'cancelled' as const } : o)),
    })),
  removePerpOrder: (id) => set((s) => ({ perpOrders: s.perpOrders.filter((o) => o.id !== id) })),

  closedTrades: [],
  addClosedTrade: (trade) => set((s) => ({ closedTrades: [...s.closedTrades, trade] })),
  clearClosedTrades: () => set({ closedTrades: [] }),

  walletEquityHistory: [],
  pushWalletEquity: (barIdx, equity) =>
    set((s) => ({ walletEquityHistory: [...s.walletEquityHistory, { barIdx, equity }] })),
  clearWalletEquityHistory: () => set({ walletEquityHistory: [] }),

  // ===== Simulation Mode (Multi-Agent Debate) =====
  currentDebate: null,
  debateHistory: [],
  simulationLoading: false,
  simulationReport: "",
  setSimulationReport: (text) => set({ simulationReport: text }),

  runDebate: async () => {
    const state = useStore.getState();
    const activeId = state.activeDataset;
    if (!activeId || state.simulationLoading) return;

    const ds = state.datasets.find((d) => d.id === activeId);
    const symbol = ds?.metadata?.symbol || "Unknown";
    const debateId = crypto.randomUUID();

    // Auto-sync dataset to backend if not already synced
    if (!state.syncedDatasets.has(activeId)) {
      try {
        const rawData = state.datasetRawData[activeId] || state.datasetChartData[activeId];
        if (rawData && rawData.length > 0) {
          const { syncDatasetToBackend } = await import("@/lib/api");
          await syncDatasetToBackend(activeId, rawData, {
            rows: rawData.length,
            startDate: ds?.metadata?.startDate || "",
            endDate: ds?.metadata?.endDate || "",
            filename: ds?.name || "dataset",
          });
          state.markSynced(activeId);
        }
      } catch (syncErr) {
        console.warn("Dataset sync failed:", syncErr);
        // Continue anyway — the debate endpoint will return 404 if sync truly failed
      }
    }

    const initial: import("@/types").SimulationDebate = {
      id: debateId,
      datasetId: activeId,
      symbol,
      assetClass: "",
      assetName: symbol,
      entities: [],
      thread: [],
      currentRound: 0,
      totalRounds: 5,
      summary: null,
      status: "classifying",
    };

    set({ currentDebate: initial, simulationLoading: true });

    try {
      const { runSimulationDebate } = await import("@/lib/api");
      const report = useStore.getState().simulationReport;

      // The entire pipeline (classify → intelligence → entities → research →
      // debate → cross-exam → report) runs as one API call and takes 60-120s
      // on a normal preset, up to ~30min on the full 50×30 preset. Show
      // progress text while we wait.
      set((s) => ({ currentDebate: s.currentDebate ? { ...s.currentDebate, status: "discussing" as const } : null }));

      const resp = await runSimulationDebate(activeId, 500, report);

      // Route the response through the shared toolRegistry mapper so EVERY
      // field the backend returns (intel_briefing, cross_exam_results,
      // market_context, data_feeds, agent_research, convergence_timeline,
      // events) is mapped into the store — not just entities/thread/summary.
      // Previously this path hand-rolled a partial mapping that silently
      // dropped six of the most important response fields, leaving the
      // Run Stats / Personalities / Debate Thread tabs empty even after a
      // successful run.
      const { runToolCalls } = await import("@/lib/toolRegistry");
      // Preserve the dataset id we set on the initial placeholder so the
      // mapper doesn't zero it out.
      const fullPayload = { ...resp, dataset_id: activeId };
      runToolCalls(
        [{ tool: "simulation.set_debate", value: fullPayload }],
        "simulation",
        ["simulation.set_debate"],
      );
      set({ simulationLoading: false });
    } catch (err) {
      set((s) => ({
        currentDebate: s.currentDebate ? { ...s.currentDebate, status: "error", error: String(err) } : null,
        simulationLoading: false,
      }));
    }
  },

  setCurrentDebate: (d) => {
    set({ currentDebate: d });
    // Snapshot so debate data persists across conversation switches
    const s = get();
    const snapped = _snapshotLiveStateInto(s, s.activeConversationId);
    if (snapped) set({ conversations: snapped });
  },
  resetSimulation: () => set({ currentDebate: null, simulationLoading: false }),

  // ===== Agent Detail Panel =====
  expandedAgentId: null,
  setExpandedAgentId: (id) => set({ expandedAgentId: id }),

  agentInterviews: {},
  addAgentInterviewMessage: (agentId, msg) => set((s) => ({
    agentInterviews: {
      ...s.agentInterviews,
      [agentId]: [...(s.agentInterviews[agentId] || []), { ...msg, timestamp: Date.now() }],
    },
  })),
  clearAgentInterview: (agentId) => set((s) => {
    const { [agentId]: _removed, ...rest } = s.agentInterviews;
    return { agentInterviews: rest };
  }),

  agentInterviewLoading: new Set(),
  setAgentInterviewLoading: (agentId, loading) => set((s) => {
    const next = new Set(s.agentInterviewLoading);
    if (loading) next.add(agentId); else next.delete(agentId);
    return { agentInterviewLoading: next };
  }),
}));

