// planner.ts — the ask budget: which cells cost a human question.
//
// Adaptive refinement, not a finer uniform grid: rank every cell by uncertainty,
// spend human questions only on the top band, let the agent PROPOSE the next band
// (guess-first; the human edits exceptions), and ASSUME the rest (recorded in the
// inventory, so a later finding can be traced to the assumption it broke).
//
// Lanes are tolerances (§7): express asks about the top 5%, feature 15%,
// enterprise 30%. Cells that share a condition merge into one question across
// components ("what happens when X, Y and Z cannot read a path?"), and a lane
// caps the number of questions; overflow is not dropped, it becomes a FLAGGED
// proposal so the human still sees it as a high-uncertainty guess.

import { fill } from "./text.ts";
import type { Cell, CornersConfig, Inventory, Lane, Plan, PlannedProposal, PlannedQuestion, Route } from "./types.ts";

/** Total order: score desc, then id asc. Never depends on input order. */
export function rankCells(cells: readonly Cell[]): Cell[] {
  return [...cells].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

function namesList(names: string[]): string {
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

export function planAsks(inv: Inventory, lane: Lane, config: CornersConfig, questionTemplates?: Map<string, string>): Plan {
  const lc = config.lanes[lane];
  const ranked = rankCells(inv.cells);
  const n = ranked.length;
  const highCount = Math.ceil(lc.highQuantile * n);
  const proposeCount = Math.ceil(lc.proposeQuantile * n);
  const routes: Record<string, Route> = {};
  const high: Cell[] = [];
  ranked.forEach((c, i) => {
    if (i < highCount && c.score >= lc.minHighScore) {
      routes[c.id] = "ASK";
      high.push(c);
    } else if (i < proposeCount) routes[c.id] = "PROPOSE";
    else routes[c.id] = "ASSUME";
  });

  // merge ASK cells by condition, in rank order of their best cell
  const groups = new Map<string, Cell[]>();
  for (const c of high) {
    const g = groups.get(c.condition) ?? [];
    g.push(c);
    groups.set(c.condition, g);
  }
  const merged = [...groups.entries()]
    .map(([condition, cs]) => ({ condition, cs, score: cs[0].score }))
    .sort((a, b) => b.score - a.score || a.condition.localeCompare(b.condition));

  const questions: PlannedQuestion[] = [];
  const proposals: PlannedProposal[] = [];
  merged.forEach((g, i) => {
    if (i < lc.maxQuestions) {
      const names = g.cs.map((c) => c.componentName);
      const template = questionTemplates?.get(g.condition);
      questions.push({
        id: `Q${questions.length + 1}`,
        condition: g.condition,
        conditionName: g.cs[0].conditionName,
        text: template ? fill(template, namesList(names)) : g.cs[0].question.replace(g.cs[0].componentName, namesList(names)),
        score: g.score,
        cells: g.cs.map((c) => c.id),
        components: g.cs.map((c) => c.component),
      });
    } else {
      for (const c of g.cs) {
        routes[c.id] = "PROPOSE";
        proposals.push({ cell: c.id, text: c.proposal, score: c.score, flagged: true });
      }
    }
  });
  for (const c of ranked) if (routes[c.id] === "PROPOSE" && !proposals.some((p) => p.cell === c.id)) proposals.push({ cell: c.id, text: c.proposal, score: c.score, flagged: false });
  proposals.sort((a, b) => b.score - a.score || a.cell.localeCompare(b.cell));

  const count = (r: Route) => Object.values(routes).filter((x) => x === r).length;
  return {
    version: "corners-plan/1",
    lane,
    input: inv.input,
    thresholds: {
      high: highCount > 0 ? (ranked[Math.min(highCount, n) - 1]?.score ?? 0) : 0,
      propose: proposeCount > 0 ? (ranked[Math.min(proposeCount, n) - 1]?.score ?? 0) : 0,
      highCount,
      proposeCount,
    },
    routes,
    questions,
    proposals,
    assumed: count("ASSUME"),
    totals: { cells: n, ask: count("ASK"), propose: count("PROPOSE"), assume: count("ASSUME"), questions: questions.length },
  };
}

/** Human asks under the stated ceremony model (reported, not a criterion). */
export function ceremonyAsks(lane: Lane, config: CornersConfig, phases: number, stages: number): number {
  const m = config.ceremonyModel[lane];
  return m.perRun + m.perPhase * phases + m.perStage * stages;
}
