/**
 * narrativeCitations — parses the citation tokens the NarrativeReporter
 * agent emits inside `body_md` strings.
 *
 * Two token shapes:
 *   [[agent:<entity_id>]]   → panelist pill
 *   [[src:<number>]]        → numbered footnote superscript
 *
 * Unrecognised tokens are rendered verbatim — never errors out.
 */

export type NarrativeToken =
  | { kind: "text"; value: string }
  | { kind: "agent"; entityId: string }
  | { kind: "source"; sourceId: number };

const TOKEN_RE = /\[\[(agent|src):([^\]]+)\]\]/g;

/**
 * Tokenize a body_md paragraph into a flat list of text / agent /
 * source segments. Callers can then map each to the appropriate
 * React element without needing a full Markdown parser (the bodies
 * use only paragraphs, blank-line separators, and these tokens).
 */
export function tokenizeBody(body: string): NarrativeToken[] {
  const out: NarrativeToken[] = [];
  let lastIdx = 0;
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(body)) !== null) {
    if (m.index > lastIdx) {
      out.push({ kind: "text", value: body.slice(lastIdx, m.index) });
    }
    const kind = m[1];
    const ref = m[2].trim();
    if (kind === "agent") {
      out.push({ kind: "agent", entityId: ref });
    } else if (kind === "src") {
      const n = Number(ref);
      if (Number.isFinite(n)) {
        out.push({ kind: "source", sourceId: Math.trunc(n) });
      } else {
        // Preserve original text so the reader sees SOMETHING instead
        // of a silent hole where the citation should have been.
        out.push({ kind: "text", value: m[0] });
      }
    }
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < body.length) {
    out.push({ kind: "text", value: body.slice(lastIdx) });
  }
  return out;
}

/**
 * Split a body_md string into paragraphs. Paragraphs are separated by
 * one or more blank lines. Returns an array of non-empty paragraph
 * strings (each still containing inline citation tokens).
 */
export function splitParagraphs(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}
