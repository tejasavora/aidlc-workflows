// covers: function:planAsks, function:rankCells, function:ceremonyAsks, function:parseQuestionsFile, function:classifyAnswer, function:selectedKeys, function:readRunAsks
//
// t402 - ask-budget planner and real-run ask reader (SPIKE, core/tools/corners).
//   (1) ranking is a total order (score desc, id asc) independent of input order;
//   (2) a lane routes its top quantile to ASK only above its score floor, the
//       next band to PROPOSE, the rest to ASSUME;
//   (3) ASK cells sharing a condition merge into one question;
//   (4) the question cap demotes overflow to FLAGGED proposals - never drops it;
//   (5) wider lanes ask at least as much as narrower ones;
//   (6) the run reader parses questions files, de-duplicates guided-mode audit
//       decisions against them, counts ceremony separately, and classifies answers
//       by the pre-registered definitions (informative / divergent / default).
//
// MECHANISM: none. Pure functions over in-memory inventories and a temp intent dir.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, stableJson } from "../../core/tools/aidlc-corners.ts";
import { ceremonyAsks, planAsks, rankCells } from "../../core/tools/corners/planner.ts";
import { classifyAnswer, parseQuestionsFile, readRunAsks, selectedKeys } from "../../core/tools/corners/runs.ts";
import type { Cell, CornersConfig, Inventory } from "../../core/tools/corners/types.ts";

const CONFIG = JSON.parse(readFileSync(DEFAULT_CONFIG, "utf8")) as CornersConfig;

function cell(component: string, condition: string, score: number): Cell {
  return {
    id: `${component}::${condition}`,
    component,
    componentName: component.toUpperCase(),
    condition,
    conditionName: condition,
    kind: "state",
    surfaces: ["S-X"],
    mustBeTrue: `${component} ok`,
    question: `What about ${component.toUpperCase()}?`,
    proposal: `Propose for ${component}`,
    source: { component: "x", registry: [] },
    factors: { ambiguity: 1, novelty: 0.5, blastRadius: 0.5, regulatory: 0, priorFindings: 0 },
    score,
    evidence: { surfaceHits: [], resolvedHits: [], hedgeHits: [], priorFindings: [] },
  };
}

function inv(cells: Cell[]): Inventory {
  return {
    version: "corners-inventory/1",
    input: "t",
    registryVersion: "r",
    configVersion: "c",
    extractor: "e",
    judge: "none",
    components: [],
    cells,
    stats: { components: 0, conditions: 0, cells: cells.length, cellsByKind: {} },
  };
}

// 20 cells, scores 0.80 down to 0.42 in steps of 0.02
const CELLS: Cell[] = Array.from({ length: 20 }, (_, i) => cell(`c${String(i).padStart(2, "0")}`, i % 2 === 0 ? "C-A" : `C-${i}`, Math.round((0.8 - i * 0.02) * 100) / 100));

describe("t402 planner", () => {
  test("ranking is total and independent of input order", () => {
    const tie = [cell("b", "C-1", 0.5), cell("a", "C-1", 0.5), cell("c", "C-1", 0.9)];
    expect(rankCells(tie).map((c) => c.id)).toEqual(["c::C-1", "a::C-1", "b::C-1"]);
    expect(stableJson(planAsks(inv([...CELLS].reverse()), "feature", CONFIG))).toBe(stableJson(planAsks(inv(CELLS), "feature", CONFIG)));
  });

  test("feature: top 15% ASK, up to 45% PROPOSE, rest ASSUME", () => {
    const p = planAsks(inv(CELLS), "feature", CONFIG);
    expect(p.totals).toEqual({ cells: 20, ask: 3, propose: 6, assume: 11, questions: 2 });
    expect(p.routes["c00::C-A"]).toBe("ASK");
    expect(p.routes["c03::C-3"]).toBe("PROPOSE");
    expect(p.routes["c19::C-19"]).toBe("ASSUME");
  });

  test("ASK cells sharing a condition merge into one question naming every component", () => {
    const p = planAsks(inv(CELLS), "feature", CONFIG);
    const q = p.questions.find((x) => x.condition === "C-A");
    expect(q?.cells).toEqual(["c00::C-A", "c02::C-A"]);
    expect(q?.text).toBe("What about C00, C02?");
  });

  test("the score floor wins over the quantile", () => {
    const low = CELLS.map((c) => ({ ...c, score: 0.3 }));
    const p = planAsks(inv(low), "feature", CONFIG);
    expect(p.totals.ask).toBe(0);
    expect(p.questions).toEqual([]);
  });

  test("the question cap demotes overflow to flagged proposals, never drops it", () => {
    const many = Array.from({ length: 40 }, (_, i) => cell(`k${String(i).padStart(2, "0")}`, `C-${String(i).padStart(2, "0")}`, 0.9));
    const p = planAsks(inv(many), "express", { ...CONFIG, lanes: { ...CONFIG.lanes, express: { ...CONFIG.lanes.express, highQuantile: 0.5, maxQuestions: 5 } } });
    expect(p.questions.length).toBe(5);
    const flagged = p.proposals.filter((x) => x.flagged);
    expect(flagged.length).toBe(15);
    expect(p.totals.ask + flagged.length).toBe(20);
  });

  test("wider lanes ask at least as much as narrower ones", () => {
    const e = planAsks(inv(CELLS), "express", CONFIG).totals.ask;
    const f = planAsks(inv(CELLS), "feature", CONFIG).totals.ask;
    const n = planAsks(inv(CELLS), "enterprise", CONFIG).totals.ask;
    expect(e).toBeLessThanOrEqual(f);
    expect(f).toBeLessThanOrEqual(n);
  });

  test("ceremony model: per run + per phase + per stage", () => {
    expect(ceremonyAsks("feature", CONFIG, 3, 13)).toBe(CONFIG.ceremonyModel.feature.perRun + 3 * CONFIG.ceremonyModel.feature.perPhase);
    expect(ceremonyAsks("enterprise", CONFIG, 3, 13)).toBe(1 + 3 + 13);
  });
});

describe("t402 real-run asks", () => {
  test("selectedKeys expands lists, ranges and 'all'", () => {
    const keys = ["A", "B", "C", "D", "E", "X"];
    expect([...selectedKeys("A, C", keys)]).toEqual(["A", "C"]);
    expect([...selectedKeys("X - all A to D", keys)].sort()).toEqual(["A", "B", "C", "D"]);
    expect([...selectedKeys("X -- A-C", keys)].sort()).toEqual(["A", "B", "C"]);
  });

  const OPTS = [
    { key: "A", text: "Use the existing one-person team." },
    { key: "B", text: "Set a financial ceiling." },
    { key: "C", text: "Add a specialist." },
    { key: "E", text: "Not yet decided." },
    { key: "X", text: "Other (please specify)" },
  ];
  test("classifyAnswer follows the pre-registered definitions", () => {
    expect(classifyAnswer("A", OPTS)).toBe("default");
    expect(classifyAnswer("A, B, C", OPTS)).toBe("default"); // every substantive option
    expect(classifyAnswer("X - all A to C", OPTS)).toBe("default");
    expect(classifyAnswer("B", OPTS)).toBe("divergent");
    expect(classifyAnswer("A, C", OPTS)).toBe("divergent");
    expect(classifyAnswer("X -- one-person human team plus AI and no upper limit on cost or budget", OPTS)).toBe("informative");
    expect(classifyAnswer("Looks correct", OPTS)).toBe("default");
    expect(classifyAnswer("", OPTS)).toBe("unanswered");
  });

  test("label answers to audit decisions compare against the option labels", () => {
    const opts = ["Build iOS before Android", "Build Android before iOS"].map((t, i) => ({ key: "AB"[i], text: t }));
    expect(classifyAnswer("Build iOS before Android", opts)).toBe("default");
    expect(classifyAnswer("Build Android before iOS", opts)).toBe("divergent");
  });

  test("parseQuestionsFile reads bulleted and bold option styles", () => {
    const qs = parseQuestionsFile(["## Q1. First?", "- A. one", "- B. two", "[Answer]: B", "## Q2. Second?", "A. **Bold one.** more", "B. **Bold two.**", "[Answer]: A"].join("\n"));
    expect(qs.map((q) => [q.number, q.options.map((o) => o.key).join(""), q.answer])).toEqual([
      [1, "AB", "B"],
      [2, "AB", "A"],
    ]);
  });

  test("readRunAsks de-duplicates guided decisions against the file and counts ceremony apart", () => {
    const dir = mkdtempSync(join(tmpdir(), "t402-run-"));
    mkdirSync(join(dir, "ideation", "feasibility"), { recursive: true });
    mkdirSync(join(dir, "audit"));
    writeFileSync(join(dir, "ideation", "feasibility", "feasibility-questions.md"), "## Q1. Budget?\n- A. none\n- B. capped\n[Answer]: B\n");
    const block = (ev: string, f: Record<string, string>) => `## E\n**Event**: ${ev}\n${Object.entries(f).map(([k, v]) => `**${k}**: ${v}`).join("\n")}\n`;
    writeFileSync(
      join(dir, "audit", "a.md"),
      [
        block("PHASE_STARTED", { Phase: "ideation" }),
        block("STAGE_STARTED", { Stage: "feasibility" }),
        block("DECISION_RECORDED", { Stage: "feasibility", Decision: "How would you like to answer the questions?", Options: "Guide me,Chat" }),
        block("DECISION_RECORDED", { Stage: "feasibility", Decision: "Q1: Budget?", Options: "none,capped" }),
        block("QUESTION_ANSWERED", { Stage: "feasibility", Details: "capped" }),
        block("DECISION_RECORDED", { Stage: "feasibility", Decision: "Which AWS role?", Options: "No AWS,Delivery only" }),
        block("QUESTION_ANSWERED", { Stage: "feasibility", Details: "Delivery only" }),
        block("DECISION_RECORDED", { Stage: "feasibility", Decision: "Learnings: anything to add?", Options: "Nothing to add,Add a note" }),
        block("STAGE_AWAITING_APPROVAL", { Stage: "feasibility" }),
      ].join("\n---\n"),
    );
    const r = readRunAsks(dir);
    expect(r.questions.map((q) => [q.id, q.value])).toEqual([
      ["feasibility#Q1", "divergent"],
      ["feasibility#D1", "divergent"],
    ]);
    expect(r.ceremony).toEqual({ answerMode: 1, summaryConfirmation: 0, learnings: 1, gate: 1, other: 0 });
    expect(r.totals).toEqual({ content: 2, ceremony: 3, all: 5, byValue: { informative: 0, divergent: 2, default: 0, unanswered: 0 } });
    expect(r.phases).toEqual(["ideation"]);
  });
});
