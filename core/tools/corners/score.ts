// score.ts — the uncertainty score of one cell. Pure and deterministic.
//
//   score = Σ weight_f × factor_f      (weights from config.json, sum to 1)
//
//   ambiguity     — does the COMPONENT'S OWN TEXT already settle this corner?
//                   addressed (a resolvedBy term is present) < hedged < silent.
//   novelty       — has the team shipped this kind of thing before? Needs a team
//                   profile; without one every cell gets the same default, which
//                   is honest (we do not know) and makes the factor inert.
//   blastRadius   — condition severity (1..3) scaled by EXPOSURE: how much of the
//                   component's text is about the surface the corner lives on.
//                   A component that mentions paths five times is more exposed to
//                   a path corner than one that mentions a path once.
//   regulatory    — a regulatory condition on an intent that names a regulated domain.
//   priorFindings — the org/team corner library has seen this condition go wrong.
//
// The LLM seam is `CellJudge`: it may override ambiguity (a model can tell that
// "folders are compared by inode" resolves the alias corner even though no
// resolvedBy word appears) and sharpen the must-be-true statement. It never
// touches the other factors, so the deterministic part stays testable.

import { readFileSync } from "node:fs";
import type { Cell, Component, Condition, CornerLibraryEntry, CornersConfig, Factors, TeamProfile } from "./types.ts";
import { HEDGE_TERMS, normalize, termsIn } from "./text.ts";

export interface ScoreContext {
  config: CornersConfig;
  intentRegulated: boolean;
  library: CornerLibraryEntry[];
  profile?: TeamProfile;
}

export function ambiguityOf(componentNorm: string, cond: Condition, cfg: CornersConfig): { value: number; resolved: string[]; hedges: string[] } {
  const resolved = termsIn(componentNorm, cond.resolvedBy);
  const hedges = termsIn(componentNorm, HEDGE_TERMS);
  const a = cfg.factors.ambiguity;
  if (resolved.length > 0) return { value: cfg.mentionIsNotResolution ? a.hedged : a.addressed, resolved, hedges };
  if (hedges.length > 0) return { value: a.hedged, resolved, hedges };
  return { value: a.silent, resolved, hedges };
}

export function noveltyOf(componentNorm: string, cfg: CornersConfig, profile?: TeamProfile): number {
  const n = cfg.factors.novelty;
  if (!profile || profile.known.length === 0) return n.default;
  return termsIn(componentNorm, profile.known).length > 0 ? n.known : n.unknown;
}

export function blastRadiusOf(severity: number, exposureHits: number, cfg: CornersConfig): number {
  const exposure = Math.min(1, exposureHits / cfg.factors.exposureSaturation);
  return round((severity / 3) * (0.5 + 0.5 * exposure));
}

export function regulatoryOf(cond: Condition, intentRegulated: boolean, cfg?: CornersConfig): number {
  if (!cond.regulatory) return 0;
  if (intentRegulated) return 1;
  return cfg?.regulatoryNeedsRegulatedIntent ? 0 : 0.5;
}

/** v2 only: is this cell on a surface the team does not own? 1 or 0. */
export function externalOf(surfaces: string[], cfg: CornersConfig): number {
  return surfaces.some((s) => cfg.externalSurfaces?.includes(s)) ? 1 : 0;
}

export function priorFindingsOf(cond: Condition, surfaces: string[], library: CornerLibraryEntry[], cfg: CornersConfig): { value: number; hits: string[] } {
  const hits = library.filter((e) => e.condition === cond.id && (!e.surface || surfaces.includes(e.surface))).map((e) => e.source);
  return { value: Math.min(1, hits.length / cfg.factors.priorFindingsSaturation), hits };
}

export function combine(f: Factors, cfg: CornersConfig, external = 0): number {
  const w = cfg.weights;
  if (cfg.formula === "risk") {
    // likelihood: how likely the obvious build is WRONG here; impact: what it costs
    const lw = w.ambiguity + w.novelty + w.priorFindings + (w.external ?? 0);
    const likelihood = (w.ambiguity * f.ambiguity + w.novelty * f.novelty + w.priorFindings * f.priorFindings + (w.external ?? 0) * external) / lw;
    const impact = Math.min(1, f.blastRadius + w.regulatory * f.regulatory);
    return round(likelihood * impact);
  }
  return round(
    w.ambiguity * f.ambiguity + w.novelty * f.novelty + w.blastRadius * f.blastRadius + w.regulatory * f.regulatory + w.priorFindings * f.priorFindings,
  );
}

/** 4 decimals — enough to rank, few enough that float noise never reorders cells. */
export function round(x: number): number {
  return Math.round(x * 10000) / 10000;
}

export function intentIsRegulated(intentText: string, regulatedTerms: readonly string[]): boolean {
  return termsIn(normalize(intentText), regulatedTerms).length > 0;
}

// ---------------------------------------------------------------------------
// LLM seam
// ---------------------------------------------------------------------------

export interface JudgeVerdict {
  ambiguity?: number; // 0..1, replaces the deterministic value
  mustBeTrue?: string;
  why?: string;
}

export interface CellJudge {
  name: string;
  judge(cell: Cell, component: Component): JudgeVerdict | null;
}

/** The default: no model, the deterministic score stands. */
export const nullJudge: CellJudge = { name: "none", judge: () => null };

/** Replays verdicts a model produced earlier: `{ "<cellId>": {ambiguity, mustBeTrue, why} }`.
 *  This is how an LLM pass is made reproducible and reviewable. */
export function recordedJudge(path: string): CellJudge {
  const verdicts = JSON.parse(readFileSync(path, "utf8")) as Record<string, JudgeVerdict>;
  return { name: `recorded:${path}`, judge: (cell) => verdicts[cell.id] ?? null };
}
