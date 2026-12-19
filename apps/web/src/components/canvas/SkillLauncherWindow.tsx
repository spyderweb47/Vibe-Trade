"use client";

import { useMemo } from "react";
import { useStore } from "@/store/useStore";
import { sendChat, getPlan } from "@/lib/api";
import { executePlanInBrowser } from "@/lib/planExecutor";
import type { ChartWindow } from "@/types";

/**
 * SkillLauncherWindow — the body rendered inside a canvas window of
 * kind `skill_launcher`. Represents "a skill the user dropped on the
 * canvas" with:
 *
 *   - An INPUT port (left edge, handled by WindowPorts overlay) that
 *     accepts a wire from a chart window or another skill node —
 *     becomes the data source for this run.
 *   - An OUTPUT port (right edge) that can feed downstream nodes.
 *   - A Run button that invokes the skill against the connected
 *     source. If no source is wired, the run is disabled.
 *
 * The actual skill invocation is a lightweight `sendChat` call with
 * the skill's id as the active skill so the backend dispatches to
 * the same processor used by the chat. Results land in the usual
 * store slots (patternMatches, backtestResults, etc.) via the skill's
 * tool_calls — no new plumbing needed on that side.
 */
export function SkillLauncherWindow({ window: w }: { window: ChartWindow }) {
  const skills = useStore((s) => s.skills);
  const chartWindows = useStore((s) => s.chartWindows);
  const datasets = useStore((s) => s.datasets);
  const focusedWindowId = useStore((s) => s.focusedWindowId);
  const updateChartWindow = useStore((s) => s.updateChartWindow);
  const addMessage = useStore((s) => s.addMessage);
  const setConversationLoading = useStore((s) => s.setConversationLoading);
  const activeConversationId = useStore((s) => s.activeConversationId);

  const skillId = w.launcher?.skillId ?? "";
  const status = w.launcher?.status ?? "idle";
  const summary = w.launcher?.summary;

  const skill = useMemo(
    () => skills.find((s) => s.id === skillId),
    [skills, skillId],
  );

  // Collect EVERY wired upstream node — not just the first. Predict-
  // analysis in particular is designed to accept a mix of inputs
  // (e.g. one chart + several news articles). Each upstream is
  // classified by kind downstream so we can pass the right shape
  // to sendChat.
  const upstreams = useMemo(() => {
    const ids = w.sources ?? [];
    return ids
      .map((id) => chartWindows.find((cw) => cw.id === id))
      .filter((x): x is NonNullable<typeof x> => !!x);
  }, [w.sources, chartWindows]);

  // Pick an implicit fallback chart when no wire is connected — the
  // currently-focused chart on the canvas. This makes predict_analysis
  // (and any other "works on an asset by default" skill) runnable
  // without forcing the user to wire every time. Wired inputs always
  // win over the fallback.
  const fallbackChart = useMemo(() => {
    if (upstreams.some((u) => (u.kind ?? "chart") === "chart")) return null;
    const focused = chartWindows.find(
      (cw) => cw.id === focusedWindowId && (cw.kind ?? "chart") === "chart",
    );
    if (focused) return focused;
    const anyChart = chartWindows.find((cw) => (cw.kind ?? "chart") === "chart");
    return anyChart ?? null;
  }, [upstreams, chartWindows, focusedWindowId]);

  // Pull shape-specific input descriptors for the context we'll send.
  const wiredChart = useMemo(
    () => upstreams.find((u) => (u.kind ?? "chart") === "chart") ?? fallbackChart,
    [upstreams, fallbackChart],
  );
  const wiredNews = useMemo(
    () => upstreams.filter((u) => u.kind === "news" && !!u.newsItem),
    [upstreams],
  );

  const wiredDataset = useMemo(() => {
    if (!wiredChart || !wiredChart.datasetId) return null;
    return datasets.find((d) => d.id === wiredChart.datasetId) ?? null;
  }, [wiredChart, datasets]);

  // Which skill ids are allowed to run with no data input at all
  // (they synthesize from news / fundamentals / web). predict_analysis
  // is the canonical example — asking it to reason about an asset
  // shouldn't be gated on having bars loaded, especially when the
  // user is feeding it a bundle of news articles.
  const ALLOW_NO_DATA_SKILLS = new Set(["predict_analysis"]);

  const hasUsableInput = !!wiredDataset || wiredNews.length > 0 || ALLOW_NO_DATA_SKILLS.has(skillId);
  const canRun = !!skill && hasUsableInput && status !== "running";

  const inputLabel = useMemo(() => {
    if (wiredDataset) {
      const sym = String(wiredDataset.metadata?.symbol || wiredDataset.name || "chart");
      const extra = wiredNews.length > 0 ? ` + ${wiredNews.length} article${wiredNews.length === 1 ? "" : "s"}` : "";
      return `${sym}${extra}`;
    }
    if (wiredNews.length > 0) {
      return `${wiredNews.length} article${wiredNews.length === 1 ? "" : "s"}`;
    }
    if (ALLOW_NO_DATA_SKILLS.has(skillId)) {
      return "No wire — will synthesize";
    }
    return null;
  }, [wiredDataset, wiredNews, skillId]);

  const updateMessage = useStore((s) => s.updateMessage);

  const handleRun = async () => {
    if (!skill || !canRun) return;
    updateChartWindow(w.id, { launcher: { skillId, status: "running" } });
    if (activeConversationId) setConversationLoading(activeConversationId, true);

    // Build the context from the wired inputs. Backend processors +
    // planner steps already accept `dataset_id` + optional
    // `news_articles`; unused fields are harmless to either side.
    const context: Record<string, unknown> = {};
    if (wiredDataset) {
      context.dataset_id = wiredDataset.id;
    }
    if (wiredNews.length > 0) {
      context.news_articles = wiredNews.map((n) => ({
        id: n.newsItem!.id,
        title: n.newsItem!.headline,
        url: n.newsItem!.url,
        source: n.newsItem!.source,
        summary: n.newsItem!.summary,
        published_at: n.newsItem!.published_at,
        tickers: n.newsItem!.tickers ?? [],
      }));
    }

    const symbol = wiredDataset
      ? String(wiredDataset.metadata?.symbol || wiredDataset.name || "")
      : "";
    const newsNote = wiredNews.length > 0
      ? ` with ${wiredNews.length} attached article${wiredNews.length === 1 ? "" : "s"}`
      : "";
    const prompt = symbol
      ? `Run ${skill.name} on ${symbol}${newsNote}.`
      : wiredNews.length > 0
        ? `Run ${skill.name} on the attached news bundle.`
        : `Run ${skill.name}.`;

    addMessage({ role: "user", content: prompt });

    // Route through the PLANNER — same path as the chat input bar.
    // The planner picks up the wired source from `canvas_source_id`
    // (when chart-kind sources are present) and stitches the
    // resulting tool_calls into the trace UI, including spawning
    // the skill's output windows on the canvas. Falls back to a
    // direct sendChat if the planner returns no steps (or fails).
    const traceId = addMessage({
      role: "trace",
      content: "",
      trace: {
        status: "planning",
        title: `Planning ${skill.name}...`,
        steps: [
          { skill: "planner", message: "Routing through planner", status: "running" },
        ],
      },
    });

    try {
      const state = useStore.getState();
      const canvasWindows = state.chartWindows.map((cw) => {
        const ds = state.datasets.find((d) => d.id === cw.datasetId);
        return {
          id: cw.id,
          kind: (cw.kind ?? "chart") as string,
          symbol: ds?.metadata?.symbol ? String(ds.metadata.symbol) : null,
          title: cw.title ?? null,
        };
      });

      const planResult = await getPlan(prompt, undefined, undefined, canvasWindows);
      if (planResult.steps && planResult.steps.length > 0) {
        await executePlanInBrowser({
          steps: planResult.steps,
          existingTraceId: traceId,
        });
        updateChartWindow(w.id, {
          launcher: { skillId, status: "done", summary: `Plan completed (${planResult.steps.length} step${planResult.steps.length === 1 ? "" : "s"}).` },
        });
        return;
      }
      // Planner returned no steps — fall back to a direct dispatch
      // so single-skill launchers still work even when the planner
      // decides nothing routable applies.
      updateMessage(traceId, {
        trace: {
          status: "done",
          title: "No plan needed — dispatching directly",
          steps: [{ skill: "planner", message: "Direct skill dispatch", status: "done" }],
        },
      });
      const res = await sendChat(prompt, skillId as never, context);
      const reply = res.reply || "Done.";
      addMessage({ role: "agent", content: reply });
      updateChartWindow(w.id, {
        launcher: { skillId, status: "done", summary: reply.slice(0, 140) },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Run failed";
      updateMessage(traceId, {
        trace: {
          status: "failed",
          title: "Planner failed",
          steps: [{ skill: "planner", message: msg.slice(0, 160), status: "failed" }],
        },
      });
      addMessage({ role: "agent", content: `Error: ${msg}` });
      updateChartWindow(w.id, {
        launcher: { skillId, status: "error", summary: msg.slice(0, 140) },
      });
    } finally {
      if (activeConversationId) setConversationLoading(activeConversationId, false);
    }
  };

  if (!skill) {
    return (
      <div
        className="flex h-full w-full items-center justify-center p-4 text-center text-xs"
        style={{ color: "var(--text-tertiary)" }}
      >
        Unknown skill: <span className="ml-1 font-mono">{skillId}</span>
      </div>
    );
  }

  // Status pill color
  const statusColor =
    status === "running" ? "#f59e0b"
    : status === "done"  ? "#10b981"
    : status === "error" ? "#ef4444"
    : "var(--text-muted)";

  return (
    <div className="flex h-full w-full flex-col" style={{ background: "var(--surface)" }}>
      {/* Skill header */}
      <div className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
        <span
          className="inline-flex h-6 w-6 items-center justify-center rounded text-[11px] font-bold"
          style={{ background: skill.color + "22", color: skill.color }}
        >
          {skill.name.charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11px] font-semibold" style={{ color: "var(--text-primary)" }}>
            {skill.name}
          </div>
          <div className="truncate text-[9px]" style={{ color: "var(--text-muted)" }}>
            {skill.tagline || skill.id}
          </div>
        </div>
        <span
          className="rounded px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-wider"
          style={{ background: "var(--surface-2)", color: statusColor }}
        >
          {status}
        </span>
      </div>

      {/* Input status */}
      <div className="px-3 py-2 text-[10px]" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
        <div className="mb-1 text-[9px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
          Input
        </div>
        {inputLabel ? (
          <div className="flex items-center gap-1.5">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: hasUsableInput ? "#10b981" : "var(--text-muted)" }}
            />
            <span style={{ color: "var(--text-secondary)" }}>{inputLabel}</span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--text-muted)" }} />
            <span style={{ color: "var(--text-muted)" }}>
              Wire a chart or news article into the left port
            </span>
          </div>
        )}
      </div>

      {/* Summary (after run) */}
      {summary && (
        <div className="flex-1 overflow-auto px-3 py-2 text-[10px]" style={{ color: "var(--text-tertiary)" }}>
          {summary}
        </div>
      )}
      {!summary && <div className="flex-1" />}

      {/* Run */}
      <div className="px-3 py-2" style={{ borderTop: "1px solid var(--border-subtle)" }}>
        <button
          onClick={handleRun}
          disabled={!canRun}
          className="w-full rounded px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider transition-colors disabled:opacity-40"
          style={{
            background: canRun ? "var(--accent)" : "var(--surface-2)",
            color: canRun ? "#000" : "var(--text-muted)",
            border: "1px solid var(--border)",
          }}
        >
          {status === "running" ? "Running..." : "Run skill"}
        </button>
      </div>
    </div>
  );
}
