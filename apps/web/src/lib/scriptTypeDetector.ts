/**
 * scriptTypeDetector
 *
 * Infer what kind of user-supplied JavaScript we're looking at —
 * a pattern detector, a strategy, a pure indicator, or something
 * unrecognised — by scanning the source for characteristic tokens.
 *
 * We keep this as a static/lexical inspection on purpose: actually
 * executing the script to probe its return shape would require
 * already knowing whether it's a strategy (which needs a config) or
 * a pattern (which doesn't). The regexes favour signals that show up
 * in the *body* of a script (e.g. `trades.push`, `matches.push`) as
 * well as the return shape (`return { trades, equity }`, `return
 * matches`).
 *
 * When detection is uncertain we return "unknown" and let the caller
 * fall back to the user's current mode — never auto-dispatch on a
 * guess.
 */

export type DetectedScriptType = "pattern" | "strategy" | "indicator" | "unknown";

// Signals that a script is a STRATEGY — i.e. takes OHLC data +
// config and returns { trades, equity }. We match against both
// building-up-a-trades-array patterns and the return-shape pattern.
const STRATEGY_SIGNALS: RegExp[] = [
  /\btrades\s*\.\s*push\s*\(/,
  /\bequity\s*\.\s*push\s*\(/,
  /\bentryPrice\b/,
  /\bexitPrice\b/,
  /\btakeProfit\b/,
  /\bstopLoss\b/,
  /\bmaxDrawdown\b/i,
  /\bseedAmount\b/i,
  /\bmaxAdverseExcursion\b/,
  /\bmaxFavorableExcursion\b/,
  /return\s*\{\s*[^}]*\btrades\b/,
  /return\s*\{\s*[^}]*\bequity\b/,
  /direction\s*:\s*["'](long|short)["']/i,
];

// Signals that a script is a PATTERN DETECTOR — iterates bars,
// emits match regions with start_idx/end_idx/confidence/pattern_type.
const PATTERN_SIGNALS: RegExp[] = [
  /\bstart_idx\b/,
  /\bend_idx\b/,
  /\bpattern_type\b/,
  /\bmatches\s*\.\s*push\s*\(/,
  /return\s+matches\b/,
  /confidence\s*:/i,
  /\bpearson\s*\(/,         // pearson correlation helper is pattern-only
  /\bresampleTo\s*\(/,      // shape-matching helper
  /\bnormalizeMinMax\s*\(/, // shape-matching helper
];

// Signals that a script is a PURE INDICATOR — takes a price series,
// returns an array of numbers (or null for insufficient-data bars).
// These overlap with pattern signals so we treat indicator as a
// *weaker* fallback: only recognised if the script has indicator
// hallmarks AND lacks both strategy and pattern signals.
const INDICATOR_SIGNALS: RegExp[] = [
  /return\s+values\b/,
  /\bvalues\s*\.\s*push\s*\(\s*(null|NaN)/,
  /function\s+(indicator|calc|compute)\s*\(/i,
];

/** Count how many patterns in `list` appear in `source`. */
function countHits(source: string, list: RegExp[]): number {
  let n = 0;
  for (const re of list) if (re.test(source)) n++;
  return n;
}

/**
 * Classify a script. Returns "unknown" when the signals are weak or
 * conflicting — callers should then fall back to the user's explicit
 * mode rather than guessing.
 */
export function detectScriptType(source: string): DetectedScriptType {
  if (!source || !source.trim()) return "unknown";

  // Strip block + line comments so doc-strings describing the OTHER
  // script type don't fool us (e.g. "// converted from Pine strategy").
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

  const strat = countHits(stripped, STRATEGY_SIGNALS);
  const patt = countHits(stripped, PATTERN_SIGNALS);
  const ind = countHits(stripped, INDICATOR_SIGNALS);

  // Strong signal: one side has ≥2 hits and dominates the other.
  if (strat >= 2 && strat > patt) return "strategy";
  if (patt >= 2 && patt > strat) return "pattern";

  // Softer signal: one side has hits and the other has none.
  if (strat > 0 && patt === 0) return "strategy";
  if (patt > 0 && strat === 0) return "pattern";

  // Indicator fallback — only when neither strategy nor pattern
  // signals fired.
  if (ind > 0 && strat === 0 && patt === 0) return "indicator";

  return "unknown";
}
