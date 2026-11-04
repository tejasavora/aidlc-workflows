#!/usr/bin/env bun
// eval.ts — score the spike against its pre-registered criteria (README.md).
//
// Inputs: results/*.inventory.json, results/*.plan.<lane>.json, results/*.asks.json
// (written by core/tools/aidlc-corners.ts) and judges/*-verdicts.json (written by
// blind judges). Output: results/metrics.json and results/metrics.md.
// Usage: bun docs/spikes/corner-inventory/eval.ts [--variant v1]   (variant = results subdir suffix)

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ceremonyAsks } from "../../../core/tools/corners/planner.ts";
import type { RunAsks } from "../../../core/tools/corners/runs.ts";
import type { CornersConfig, Inventory, Lane, Plan, Route } from "../../../core/tools/corners/types.ts";

const HERE = import.meta.dir;
const variant = process.argv.includes("--variant") ? process.argv[process.argv.indexOf("--variant") + 1] : "";
const RES = join(HERE, variant ? `results-${variant}` : "results");
const JUD = join(HERE, variant ? `judges-${variant}` : "judges");
const CONFIG = JSON.parse(readFileSync(join(HERE, "../../../core/tools/corners/config.json"), "utf8")) as CornersConfig;
const LANES: Lane[] = ["express", "feature", "enterprise"];
const load = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;

/** Wilson 95% interval for x successes of n. */
function wilson(x: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96;
  const p = x / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - r) / d), Math.min(1, (c + r) / d)];
}
const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const ci = (x: number, n: number) => {
  const [a, b] = wilson(x, n);
  return `${x}/${n} (${pct(x / n)}, 95% CI ${pct(a)}–${pct(b)})`;
};

/** P(a random h-subset of N contains none of k marked items) */
function pNone(N: number, k: number, h: number): number {
  let lp = 0;
  for (let i = 0; i < k; i++) lp += Math.log((N - h - i) / (N - i));
  return k > N - h ? 0 : Math.exp(lp);
}

const PRIORITY: Record<Route, number> = { ASK: 3, PROPOSE: 2, ASSUME: 1 };
function bestRoute(plan: Plan, inv: Inventory, condition: string): Route | "no-cell" {
  let best: Route | "no-cell" = "no-cell";
  for (const c of inv.cells)
    if (c.condition === condition) {
      const r = plan.routes[c.id];
      if (best === "no-cell" || PRIORITY[r] > PRIORITY[best]) best = r;
    }
  return best;
}
function highSet(inv: Inventory, lane: Lane): Set<string> {
  const lc = CONFIG.lanes[lane];
  const ranked = [...inv.cells].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const h = Math.ceil(lc.highQuantile * ranked.length);
  return new Set(ranked.slice(0, h).filter((c) => c.score >= lc.minHighScore).map((c) => c.id));
}

const out: Record<string, unknown> = { variant: variant || "v1-preregistered" };
const md: string[] = [`# Spike 1 metrics (${variant || "v1, pre-registered"})`, ""];

// ── C1 / C1b / C2: cockpit ───────────────────────────────────────────────────
const cockpit = load<Inventory>(join(RES, "cockpit.inventory.json"));
const covPath = join(JUD, "coverage-verdicts.json");
if (existsSync(covPath)) {
  const cov = load<{ verdicts: Record<string, { covering: { cell: string; strength: string }[]; registry_conditions: string[] }> }>(covPath);
  const ids = Object.keys(cov.verdicts).sort();
  const N = cockpit.cells.length;
  md.push("## C1 recall on the cockpit ground truth", "", "| Defect | covering cells (direct/indirect) | best covering rank | express | feature | enterprise | registry has a condition |", "|---|---|---|---|---|---|---|");
  const ranked = [...cockpit.cells].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const rankOf = new Map(ranked.map((c, i) => [c.id, i + 1]));
  const recall: Record<string, { any: number; direct: number; structural: number; registry: number; expectedRandom: number }> = {};
  for (const lane of LANES) recall[lane] = { any: 0, direct: 0, structural: 0, registry: 0, expectedRandom: 0 };
  const perDefect: Record<string, unknown> = {};
  for (const d of ids) {
    const v = cov.verdicts[d];
    const cells = v.covering.map((c) => c.cell);
    const direct = v.covering.filter((c) => c.strength === "direct").map((c) => c.cell);
    const row: string[] = [d, `${direct.length}/${cells.length - direct.length}`, cells.length ? String(Math.min(...cells.map((c) => rankOf.get(c) ?? 1e9))) : "–"];
    const lanes: Record<string, boolean> = {};
    for (const lane of LANES) {
      const hs = highSet(cockpit, lane);
      const hit = cells.some((c) => hs.has(c));
      lanes[lane] = hit;
      if (hit) recall[lane].any++;
      if (direct.some((c) => hs.has(c))) recall[lane].direct++;
      if (cells.length) recall[lane].structural++;
      if (v.registry_conditions.length) recall[lane].registry++;
      recall[lane].expectedRandom += cells.length ? 1 - pNone(N, cells.length, hs.size) : 0;
      row.push(hit ? "**high**" : cells.length ? "low" : "no cell");
    }
    row.push(v.registry_conditions.length ? v.registry_conditions.join(", ") : "none");
    md.push(`| ${row.join(" | ")} |`);
    perDefect[d] = { covering: v.covering, bestRank: row[2], lanes };
  }
  const n = ids.length;
  const fh = highSet(cockpit, "feature").size;
  // the stricter reading: was a covering cell inside one of the lane's actual QUESTIONS (route ASK)?
  const askRecall: Record<string, number> = {};
  for (const lane of LANES) {
    const plan = load<Plan>(join(RES, `cockpit.plan.${lane}.json`));
    askRecall[lane] = ids.filter((d) => cov.verdicts[d].covering.some((c) => plan.routes[c.cell] === "ASK")).length;
  }
  md.push("", `- recall counting only cells inside an asked question (route ASK, after the question cap): express ${askRecall.express}/${n}, feature ${askRecall.feature}/${n}, enterprise ${askRecall.enterprise}/${n}`);
  out.C1_askRecall = askRecall;
  md.push("", `cells: ${N}; high (feature): ${fh} = ${pct(fh / N)} of cells`, "");
  for (const lane of LANES) {
    const r = recall[lane];
    md.push(`- ${lane}: recall ${ci(r.any, n)}; direct-only ${r.direct}/${n}; structural (any covering cell, ignoring score) ${r.structural}/${n}; registry has a condition ${r.registry}/${n}; a random flagger of the same size expects ${r.expectedRandom.toFixed(2)}/${n}`);
  }
  out.C1 = { perDefect, recall, highFeature: fh, cells: N };
  out.C1_verdict = recall.feature.any >= 6 ? "HELD" : "BROKEN";
  out.C1b_verdict = fh / N <= 0.2 ? "HELD" : "BROKEN";
  md.push("", `**C1 (>= 6/8, feature): ${out.C1_verdict}.** **C1b (high <= 20% of cells): ${out.C1b_verdict}** (${pct(fh / N)}).`, "");
}

const fpPath = join(JUD, "fp-verdicts.json");
if (existsSync(fpPath)) {
  const fp = load<{ labels: Record<string, { label: string; why: string }> }>(fpPath);
  const labels = Object.values(fp.labels);
  const count = (l: string) => labels.filter((x) => x.label === l).length;
  const n = labels.length;
  const irr = count("irrelevant");
  out.C2 = { found: count("found"), relevant: count("relevant"), irrelevant: irr, n };
  out.C2_verdict = irr / n <= 0.5 ? "HELD" : "BROKEN";
  // irrelevant share by condition
  const byCond = new Map<string, [number, number]>();
  for (const [id, v] of Object.entries(fp.labels)) {
    const c = id.split("::")[1];
    const e = byCond.get(c) ?? [0, 0];
    e[1]++;
    if (v.label === "irrelevant") e[0]++;
    byCond.set(c, e);
  }
  const worst = [...byCond.entries()].sort((a, b) => b[1][0] - a[1][0]).slice(0, 10);
  md.push(
    "## C2 false positives (cockpit, feature high set)",
    "",
    `- irrelevant ${ci(irr, n)}; relevant ${count("relevant")}; found (a later real finding) ${count("found")} = strict precision ${pct(count("found") / n)}`,
    `- conditions contributing most irrelevant cells: ${worst.map(([c, [i, t]]) => `${c} ${i}/${t}`).join("; ")}`,
    "",
    `**C2 (irrelevant <= 50%): ${out.C2_verdict}.**`,
    "",
  );
}

// ── C3 / C4 / C5: real runs ─────────────────────────────────────────────────
const mapPath = join(JUD, "mapping-verdicts.json");
const map = existsSync(mapPath) ? load<{ map: Record<string, { primary: string; fit: string | null; secondary: string[] }> }>(mapPath).map : null;
const pooled = { divergent: 0, divergentAsk: 0 };
const runsOut: Record<string, unknown> = {};
for (const run of ["calc-test", "tinyurl"]) {
  const asks = load<RunAsks>(join(RES, `${run}.asks.json`));
  const inv = load<Inventory>(join(RES, `${run}.inventory.json`));
  const plan = load<Plan>(join(RES, `${run}.plan.feature.json`));
  const answered = asks.questions.filter((q) => q.value !== "unanswered");
  const realContent = answered.length;
  const plannerQ = plan.totals.questions;
  const ceremonyPlan = ceremonyAsks("feature", CONFIG, asks.phases.length, asks.stages.length);
  const r: Record<string, unknown> = {
    realContent,
    realCeremony: asks.totals.ceremony,
    realAll: asks.totals.all,
    stages: asks.stages.length,
    phases: asks.phases.length,
    byValue: asks.totals.byValue,
    plannerQuestions: plannerQ,
    plannerCeremonyModel: ceremonyPlan,
    reduction: 1 - plannerQ / realContent,
    reductionAll: 1 - (plannerQ + ceremonyPlan) / asks.totals.all,
  };
  r.C3_verdict = plannerQ <= 0.6 * realContent ? "HELD" : "BROKEN";
  md.push(
    `## ${run}`,
    "",
    `- real: ${realContent} answered content questions + ${asks.totals.ceremony} ceremony asks = ${asks.totals.all} over ${asks.stages.length} stages / ${asks.phases.length} phases; answer value ${JSON.stringify(asks.totals.byValue)}`,
    `- planner (feature): ${plannerQ} questions (${pct(1 - plannerQ / realContent)} fewer content questions); with the stated ceremony model ${plannerQ + ceremonyPlan} asks in all (${pct(1 - (plannerQ + ceremonyPlan) / asks.totals.all)} fewer)`,
    `- **C3: ${r.C3_verdict}**`,
  );
  if (map) {
    const routed = answered.map((q) => {
      const m = map[`${run}:${q.id}`];
      const conds = m && m.primary !== "none" ? [m.primary, ...(m.secondary ?? [])] : [];
      const routes = conds.map((c) => bestRoute(plan, inv, c));
      const best: Route | "no-cell" | "unmapped" =
        conds.length === 0 ? "unmapped" : routes.includes("ASK") ? "ASK" : routes.includes("PROPOSE") ? "PROPOSE" : routes.includes("ASSUME") ? "ASSUME" : "no-cell";
      return { id: q.id, title: q.title, value: q.value, answer: q.answer, conds, fit: m?.fit ?? null, route: best };
    });
    const tab = (value: string) => {
      const rs = routed.filter((x) => x.value === value);
      const c: Record<string, number> = {};
      for (const x of rs) c[x.route] = (c[x.route] ?? 0) + 1;
      return { n: rs.length, ...c };
    };
    const informative = routed.filter((x) => x.value === "informative");
    const lost = informative.filter((x) => x.route !== "ASK");
    const divergent = routed.filter((x) => x.value === "divergent");
    pooled.divergent += divergent.length;
    pooled.divergentAsk += divergent.filter((x) => x.route === "ASK").length;
    const askConds = new Set(plan.questions.map((q) => q.condition));
    const touched = new Set(routed.flatMap((x) => x.conds));
    const added = plan.questions.filter((q) => !touched.has(q.condition));
    const avoidedDefault = routed.filter((x) => x.value === "default" && x.route !== "ASK").length;
    const wastedAsk = routed.filter((x) => x.value === "default" && x.route === "ASK").length;
    r.routing = { informative: tab("informative"), divergent: tab("divergent"), default: tab("default") };
    r.lost = lost;
    r.C4_verdict = lost.length === 0 ? "HELD" : "BROKEN";
    r.added = added.map((q) => ({ id: q.id, condition: q.condition, text: q.text }));
    r.avoidedDefault = avoidedDefault;
    r.askedButDefault = wastedAsk;
    r.plannerQuestionsMatchingARealQuestion = plan.questions.filter((q) => touched.has(q.condition)).length;
    r.realQuestionsWithNoRegistryCondition = routed.filter((x) => x.route === "unmapped").length;
    md.push(
      `- routing of the real questions by the plan (route of the best cell of the mapped condition): informative ${JSON.stringify(tab("informative"))}; divergent ${JSON.stringify(tab("divergent"))}; default ${JSON.stringify(tab("default"))}`,
      `- real questions the registry has no condition for: ${r.realQuestionsWithNoRegistryCondition}/${realContent}`,
      `- default-answered real questions the plan would NOT ask (avoided): ${avoidedDefault}; default-answered ones it WOULD ask: ${wastedAsk}`,
      `- planner questions that match a real question: ${r.plannerQuestionsMatchingARealQuestion}/${plannerQ}; added (no real question touched that condition): ${added.length}`,
      `- lost informative questions: ${lost.length}${lost.map((x) => `\n  - ${x.id} (${x.route}; ${x.conds.join(",") || "no condition"}): "${x.title.slice(0, 100)}" -> "${x.answer.slice(0, 100)}"`).join("")}`,
      `- **C4: ${r.C4_verdict}**`,
      "",
    );
    runsOut[run] = { ...r, routed };
  } else runsOut[run] = r;
}
if (map) {
  out.C5 = pooled;
  out.C5_verdict = pooled.divergent > 0 && pooled.divergentAsk / pooled.divergent >= 0.5 ? "HELD" : "BROKEN";
  md.push(`## C5`, "", `divergent real questions routed to ASK, pooled: ${ci(pooled.divergentAsk, pooled.divergent)}. **C5 (>= 50%): ${out.C5_verdict}.**`, "");
}
out.runs = runsOut;
writeFileSync(join(RES, "metrics.json"), `${JSON.stringify(out, null, 2)}\n`);
writeFileSync(join(RES, "metrics.md"), `${md.join("\n")}\n`);
process.stdout.write(`${md.join("\n")}\n`);
