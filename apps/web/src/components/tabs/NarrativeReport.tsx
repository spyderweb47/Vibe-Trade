"use client";

import { useMemo } from "react";
import { useStore } from "@/store/useStore";
import { tokenizeBody, splitParagraphs } from "@/lib/narrativeCitations";
import type { SimulationDebate, EntityProfile } from "@/types";

/**
 * NarrativeReport — the primary Run Stats view. Renders the
 * NarrativeReporter agent's prose output as a news blog, research
 * note, macro brief, or policy brief (depending on asset class) with
 * inline citations to panelists and numbered footnotes to external
 * sources.
 *
 * Styles
 * ------
 *   news_blog     — large serif-like headline, article column width,
 *                   Bloomberg / Reuters feel (for crypto + retail)
 *   research_note — smaller headline, labeled "Research Note",
 *                   sell-side look (stocks, ETFs)
 *   macro_brief   — compact, "Macro Brief" label, monospace numbers
 *                   (commodities, indices)
 *   policy_brief  — same chrome as macro_brief but labeled "Policy
 *                   Brief" (forex)
 *
 * The same component handles every style; cosmetic differences are
 * driven by the `style` field in `narrativeReport`.
 */
interface Props {
  debate: SimulationDebate;
}

export function NarrativeReport({ debate }: Props) {
  const setExpandedAgentId = useStore((s) => s.setExpandedAgentId);
  const report = debate.narrativeReport;

  const entitiesById = useMemo(() => {
    const m = new Map<string, EntityProfile>();
    for (const e of debate.entities) m.set(e.id, e);
    return m;
  }, [debate.entities]);

  const sourcesById = useMemo(() => {
    const m = new Map<number, NonNullable<SimulationDebate["narrativeReport"]>["sources"][number]>();
    for (const s of report?.sources || []) m.set(s.id, s);
    return m;
  }, [report?.sources]);

  if (!report || !report.sections?.length) {
    return (
      <div
        className="rounded-lg p-4 text-center text-[11px]"
        style={{ background: "var(--surface-2)", border: "1px solid var(--border)", color: "var(--text-tertiary)" }}
      >
        Narrative report not available for this run.
      </div>
    );
  }

  const styleLabel: Record<string, string> = {
    news_blog: "News Analysis",
    research_note: "Research Note",
    macro_brief: "Macro Brief",
    policy_brief: "Policy Brief",
  };
  const label = styleLabel[report.style] || "Report";
  const isNewsBlog = report.style === "news_blog";

  return (
    <article
      className="rounded-lg overflow-hidden"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
    >
      {/* Masthead */}
      <header
        className="px-5 py-4"
        style={{
          borderBottom: "1px solid var(--border-subtle)",
          background: isNewsBlog ? "var(--surface-2)" : "transparent",
        }}
      >
        <div
          className="mb-2 inline-block rounded px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.15em]"
          style={{
            background: "rgba(255,107,0,0.15)",
            color: "var(--accent)",
            border: "1px solid rgba(255,107,0,0.35)",
          }}
        >
          {label}
        </div>
        <h1
          className="leading-tight"
          style={{
            fontFamily: isNewsBlog ? "'Chakra Petch', serif" : "'Chakra Petch', sans-serif",
            fontSize: isNewsBlog ? 24 : 18,
            fontWeight: 700,
            color: "var(--text-primary)",
            letterSpacing: "-0.01em",
          }}
        >
          {report.title}
        </h1>
        {report.subtitle && (
          <p
            className="mt-1.5"
            style={{
              fontSize: isNewsBlog ? 14 : 12,
              color: "var(--text-secondary)",
              lineHeight: 1.35,
            }}
          >
            {report.subtitle}
          </p>
        )}
        {report.byline && (
          <div
            className="mt-2 text-[10px] italic"
            style={{ color: "var(--text-muted)" }}
          >
            {report.byline}
          </div>
        )}
      </header>

      {/* Body sections */}
      <div className="px-5 py-4">
        {report.sections.map((section, i) => (
          <section key={i} className={i > 0 ? "mt-5" : ""}>
            <h2
              style={{
                fontFamily: "'Chakra Petch', sans-serif",
                fontSize: 13,
                fontWeight: 700,
                color: "var(--text-primary)",
                letterSpacing: "-0.005em",
                marginBottom: 6,
              }}
            >
              {section.heading}
            </h2>
            {splitParagraphs(section.body_md).map((para, pi) => (
              <Paragraph
                key={pi}
                body={para}
                entitiesById={entitiesById}
                sourcesById={sourcesById}
                onAgentClick={(eid) => setExpandedAgentId(eid)}
              />
            ))}
          </section>
        ))}
      </div>

      {/* Sources / bibliography */}
      {report.sources?.length > 0 && (
        <footer
          className="px-5 py-4"
          style={{
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--surface-2)",
          }}
        >
          <h3
            className="mb-2 text-[9px] font-bold uppercase tracking-[0.12em]"
            style={{ color: "var(--text-muted)" }}
          >
            Sources ({report.sources.length})
          </h3>
          <ol className="space-y-1.5">
            {report.sources.map((src) => (
              <li key={src.id} className="flex items-start gap-2 text-[10px]" style={{ color: "var(--text-secondary)" }}>
                <span
                  className="inline-flex h-4 min-w-[1.1rem] items-center justify-center rounded px-1 text-[9px] font-bold"
                  style={{ background: "rgba(255,107,0,0.15)", color: "var(--accent)" }}
                >
                  {src.id}
                </span>
                <div className="min-w-0 flex-1">
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline decoration-dotted underline-offset-2 hover:text-[var(--accent)]"
                    style={{ wordBreak: "break-word" }}
                  >
                    {src.title || src.url}
                  </a>
                  {(src.publisher || src.via) && (
                    <span className="ml-1.5 text-[9px]" style={{ color: "var(--text-muted)" }}>
                      {[src.publisher, src.via].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </footer>
      )}
    </article>
  );
}

function Paragraph({
  body,
  entitiesById,
  sourcesById,
  onAgentClick,
}: {
  body: string;
  entitiesById: Map<string, EntityProfile>;
  sourcesById: Map<number, NonNullable<SimulationDebate["narrativeReport"]>["sources"][number]>;
  onAgentClick: (entityId: string) => void;
}) {
  const tokens = useMemo(() => tokenizeBody(body), [body]);

  return (
    <p
      className="mb-2 last:mb-0"
      style={{
        fontSize: 12,
        lineHeight: 1.6,
        color: "var(--text-secondary)",
      }}
    >
      {tokens.map((t, i) => {
        if (t.kind === "text") {
          return <span key={i}>{t.value}</span>;
        }
        if (t.kind === "agent") {
          const e = entitiesById.get(t.entityId);
          if (!e) {
            // Unknown agent id — show it as plain text so the
            // paragraph still reads.
            return <span key={i}>[{t.entityId}]</span>;
          }
          return (
            <button
              key={i}
              onClick={() => onAgentClick(e.id)}
              className="inline rounded px-1 py-0.5 text-[11px] font-semibold transition-colors hover:bg-[rgba(255,107,0,0.15)]"
              style={{
                background: "rgba(255,107,0,0.08)",
                color: "var(--accent)",
                border: "1px solid rgba(255,107,0,0.25)",
                lineHeight: 1.2,
                verticalAlign: "baseline",
              }}
              title={`${e.name} — ${e.role}${e.specialization ? ` · ${e.specialization}` : ""}. Click to view full profile.`}
            >
              {e.name}
            </button>
          );
        }
        // source footnote
        const src = sourcesById.get(t.sourceId);
        if (!src) return <sup key={i} style={{ color: "var(--text-muted)" }}>[{t.sourceId}]</sup>;
        return (
          <a
            key={i}
            href={src.url}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-[var(--accent)]"
            style={{
              fontSize: "0.7em",
              verticalAlign: "super",
              lineHeight: 0,
              color: "var(--accent)",
              marginLeft: 1,
              marginRight: 1,
              fontWeight: 700,
              textDecoration: "none",
            }}
            title={`${src.title}${src.publisher ? ` (${src.publisher})` : ""}`}
          >
            [{src.id}]
          </a>
        );
      })}
    </p>
  );
}
