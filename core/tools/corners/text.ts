// text.ts — deterministic text helpers for the corner inventory. Pure.

const termCache = new Map<string, RegExp>();

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Lowercase, fold curly quotes/dashes, collapse whitespace. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ");
}

/** Whole-term match: a term never matches inside a longer word ("set" ≠ "settings").
 *  Terms with internal spaces or punctuation match literally between word boundaries. */
export function hasTerm(normText: string, term: string): boolean {
  const t = normalize(term).trim();
  if (!t) return false;
  let re = termCache.get(t);
  if (!re) {
    re = new RegExp(`(?<![a-z0-9])${escapeRe(t)}(?![a-z0-9])`);
    termCache.set(t, re);
  }
  return re.test(normText);
}

/** Every term from `terms` present in the (already normalized) text, deduped, input order. */
export function termsIn(normText: string, terms: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const term of terms) {
    const t = normalize(term).trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    if (hasTerm(normText, t)) out.push(t);
  }
  return out;
}

export function slug(s: string): string {
  const out = normalize(s)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return out || "x";
}

/** Words a description uses to say "not decided yet". Kept short and specific. */
export const HEDGE_TERMS: readonly string[] = [
  "tbd",
  "todo",
  "to be determined",
  "to be decided",
  "maybe",
  "perhaps",
  "possibly",
  "etc",
  "and so on",
  "unclear",
  "not sure",
  "undecided",
  "if needed",
  "as needed",
  "roughly",
  "approximately",
  "open question",
];

/** Domains whose obligations are set by law or contract. */
export const REGULATED_TERMS: readonly string[] = [
  "pii",
  "personal data",
  "gdpr",
  "ccpa",
  "hipaa",
  "phi",
  "patient",
  "pci",
  "cardholder",
  "payment",
  "payments",
  "bank",
  "banking",
  "loan",
  "financial",
  "sox",
  "wcag",
  "section 508",
  "ada",
  "compliance",
  "regulated",
  "regulatory",
  "audit trail",
  "data residency",
];

const STOP = new Set(
  "a an and are as at be by can do does for from has have how if in into is it its of on or should so that the their them then there these this to was what when where which who why will with would you your our we i me my any all each every other than not no yes per via".split(
    " ",
  ),
);

/** Content words, lightly stemmed. Used only for evaluation-side matching. */
export function contentWords(text: string): string[] {
  return normalize(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => w.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, ""))
    .filter((w) => w.length > 2);
}

export function fill(template: string, component: string): string {
  return template.split("{component}").join(component);
}
