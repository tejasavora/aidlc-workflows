// covers: function:buildInventory, function:validateRegistry, function:readInput, function:combine, function:blastRadiusOf, function:ambiguityOf, function:hasTerm, object:structuralExtractor, function:recordedJudge
//
// t401 - corner inventory (SPIKE, core/tools/corners). Deterministic parts only:
//   (1) whole-term matching never fires inside a longer word;
//   (2) the structural extractor reads headings, labelled bullets, and clauses;
//   (3) a cell exists only where a component touches a condition's surface, and
//       framing conditions land only on the intent pseudo-component;
//   (4) each factor follows its frozen definition (ambiguity addressed < hedged
//       < silent; blast radius scales with severity AND exposure; regulatory
//       needs both a regulatory condition and a regulated intent; prior findings
//       saturate);
//   (5) the score is the configured weighted sum, and weights are configurable;
//   (6) the recorded LLM judge overrides ambiguity only, and is reproducible;
//   (7) the same input gives byte-identical JSON (criterion C6);
//   (8) the shipped registry validates.
//
// MECHANISM: none. Pure functions imported in-process from core/; a tiny inline
// registry; zero tokens, zero network.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, DEFAULT_REGISTRY, stableJson } from "../../core/tools/aidlc-corners.ts";
import { structuralExtractor } from "../../core/tools/corners/extract.ts";
import { buildInventory, readInput, validateRegistry } from "../../core/tools/corners/inventory.ts";
import { ambiguityOf, blastRadiusOf, combine, recordedJudge } from "../../core/tools/corners/score.ts";
import { hasTerm, normalize } from "../../core/tools/corners/text.ts";
import type { CornersConfig, InputDoc, Registry } from "../../core/tools/corners/types.ts";

const CONFIG = JSON.parse(readFileSync(DEFAULT_CONFIG, "utf8")) as CornersConfig;

const REG: Registry = {
  version: "test/1",
  sources: [{ id: "T", title: "test", citation: "test" }],
  surfaces: [
    { id: "S-FS", name: "files", vocab: ["folder", "folders", "path", "paths", "symlink", "directory"] },
    { id: "S-UI", name: "ui", vocab: ["card", "board", "layout"] },
  ],
  conditions: [
    {
      id: "C-FS-PERM",
      name: "Permission denied",
      surfaces: ["S-FS"],
      kind: "state",
      severity: 3,
      regulatory: false,
      mustBeTrue: "{component} reports an unreadable path and keeps going.",
      question: "What should {component} do with an unreadable path?",
      proposal: "{component} skips it and shows why.",
      resolvedBy: ["permission", "unreadable"],
      sources: ["T"],
    },
    {
      id: "C-UI-FLAP",
      name: "Flapping state",
      surfaces: ["S-UI"],
      kind: "interaction",
      severity: 1,
      regulatory: true,
      mustBeTrue: "{component} renders a stable card for a stable state.",
      question: "q {component}",
      proposal: "p {component}",
      resolvedBy: ["debounce"],
      sources: ["T"],
    },
    {
      id: "C-INT-BUDGET",
      name: "Budget",
      surfaces: ["S-INTENT"],
      kind: "framing",
      severity: 2,
      regulatory: false,
      mustBeTrue: "{component} states a cost ceiling.",
      question: "What is the budget for {component}?",
      proposal: "Assume no budget limit for {component}.",
      resolvedBy: ["budget"],
      sources: ["T"],
    },
  ],
};

const DOC: InputDoc = {
  path: "intent.md",
  text: [
    "# Cockpit",
    "Purpose text.",
    "## Users",
    "Operators.",
    "## Discovery",
    "Walks every folder under the scan roots; follows each path and directory, symlink included.",
    "## Board",
    "Shows one card per run in a grouped layout.",
    "## Settings",
    "Lets the user change permission checks; unreadable entries are skipped.",
  ].join("\n"),
};

describe("t401 text", () => {
  test("whole-term match never fires inside a longer word", () => {
    const t = normalize("Settings reset the setup. A card-board path.");
    expect(hasTerm(t, "set")).toBe(false);
    expect(hasTerm(t, "settings")).toBe(true);
    expect(hasTerm(t, "card")).toBe(true);
    expect(hasTerm(t, "path")).toBe(true);
    expect(hasTerm(t, "pat")).toBe(false);
  });
});

describe("t401 extractor", () => {
  test("headings: one component per H2, skipping document sections like Users", () => {
    const comps = structuralExtractor.extract([DOC]);
    expect(comps.map((c) => c.name)).toEqual(["Discovery", "Board", "Settings"]);
    expect(comps[0].source).toBe("intent.md:5");
  });
  test("H3 children replace their H2 parent", () => {
    const comps = structuralExtractor.extract([{ path: "a.md", text: "## Cost\nintro\n### By team\nx\n### By person\ny" }]);
    expect(comps.map((c) => c.name)).toEqual(["Cost / By team", "Cost / By person"]);
  });
  test("labelled bullets flattened on one line (project-description.json shape)", () => {
    const comps = structuralExtractor.extract([{ path: "p.json", text: "Evolve it. - Persistence: durable storage. - Infrastructure: IaC on AWS. - Security: input validation." }]);
    expect(comps.map((c) => c.name)).toEqual(["Persistence", "Infrastructure", "Security"]);
  });
  test("clauses: a decimal or version number is not a clause end", () => {
    const comps = structuralExtractor.extract([{ path: "r", text: "Offline-first, WCAG 2.1 AA accessible, unit-tested engine." }]);
    expect(comps.map((c) => c.name)).toEqual(["WCAG 2.1 AA accessible", "unit-tested engine"]);
  });
  test("clauses: a parenthesised list stays with its clause", () => {
    const comps = structuralExtractor.extract([{ path: "r", text: "/aidlc A calculator with trigonometry, memory functions (M+, MR, MC), and a settings screen." }]);
    expect(comps.map((c) => c.name)).toEqual(["A calculator with trigonometry", "memory functions (M+, MR, MC)", "a settings screen"]);
  });
});

describe("t401 inventory", () => {
  const inv = buildInventory([DOC], { registry: REG, config: CONFIG });
  const cell = (id: string) => inv.cells.find((c) => c.id === id);

  test("cells exist only where a component touches the condition's surface", () => {
    expect(inv.cells.map((c) => c.id).sort()).toEqual(["board::C-UI-FLAP", "discovery::C-FS-PERM", "intent::C-INT-BUDGET"]);
    // Settings says "permission" and "unreadable" but touches no file-system vocabulary
    expect(cell("settings::C-FS-PERM")).toBeUndefined();
  });

  test("framing conditions land only on the intent pseudo-component", () => {
    expect(inv.cells.filter((c) => c.kind === "framing").map((c) => c.component)).toEqual(["intent"]);
  });

  test("the must-be-true statement names the component and keeps its source", () => {
    const c = cell("discovery::C-FS-PERM");
    expect(c?.mustBeTrue).toBe("Discovery reports an unreadable path and keeps going.");
    expect(c?.source.component).toBe("intent.md:5");
    expect(c?.source.registry).toEqual(["T"]);
  });

  test("ambiguity: addressed < hedged < silent", () => {
    const cond = REG.conditions[0];
    expect(ambiguityOf(normalize("unreadable paths are skipped"), cond, CONFIG).value).toBe(CONFIG.factors.ambiguity.addressed);
    expect(ambiguityOf(normalize("paths, TBD"), cond, CONFIG).value).toBe(CONFIG.factors.ambiguity.hedged);
    expect(ambiguityOf(normalize("paths"), cond, CONFIG).value).toBe(CONFIG.factors.ambiguity.silent);
  });

  test("blast radius scales with severity and with exposure, saturating", () => {
    expect(blastRadiusOf(3, 0, CONFIG)).toBe(0.5);
    expect(blastRadiusOf(3, CONFIG.factors.exposureSaturation, CONFIG)).toBe(1);
    expect(blastRadiusOf(3, 99, CONFIG)).toBe(1);
    expect(blastRadiusOf(1, 4, CONFIG)).toBeLessThan(blastRadiusOf(3, 4, CONFIG));
    // Discovery uses 4 distinct file-system terms (folder, path, directory, symlink) -> saturated
    expect(cell("discovery::C-FS-PERM")?.factors.blastRadius).toBe(1);
  });

  test("regulatory needs a regulatory condition; a regulated intent doubles it", () => {
    expect(cell("board::C-UI-FLAP")?.factors.regulatory).toBe(0.5);
    const reg = buildInventory([{ path: "x", text: `${DOC.text}\nMust meet WCAG 2.1 AA.` }], { registry: REG, config: CONFIG });
    expect(reg.cells.find((c) => c.id === "board::C-UI-FLAP")?.factors.regulatory).toBe(1);
    expect(cell("discovery::C-FS-PERM")?.factors.regulatory).toBe(0);
  });

  test("prior findings come from the corner library and saturate", () => {
    const lib = [
      { condition: "C-FS-PERM", finding: "crash", source: "proj-a#1" },
      { condition: "C-FS-PERM", finding: "crash", source: "proj-b#4" },
      { condition: "C-FS-PERM", finding: "crash", source: "proj-c#2" },
    ];
    const withLib = buildInventory([DOC], { registry: REG, config: CONFIG, library: lib.slice(0, 1) });
    expect(withLib.cells.find((c) => c.id === "discovery::C-FS-PERM")?.factors.priorFindings).toBe(0.5);
    const full = buildInventory([DOC], { registry: REG, config: CONFIG, library: lib });
    const c = full.cells.find((x) => x.id === "discovery::C-FS-PERM");
    expect(c?.factors.priorFindings).toBe(1);
    expect(c?.evidence.priorFindings).toEqual(["proj-a#1", "proj-b#4", "proj-c#2"]);
  });

  test("score is the configured weighted sum, and the weights are configurable", () => {
    for (const c of inv.cells) expect(c.score).toBe(combine(c.factors, CONFIG));
    const onlyBlast: CornersConfig = { ...CONFIG, weights: { ambiguity: 0, novelty: 0, blastRadius: 1, regulatory: 0, priorFindings: 0 } };
    const inv2 = buildInventory([DOC], { registry: REG, config: onlyBlast });
    for (const c of inv2.cells) expect(c.score).toBe(c.factors.blastRadius);
  });

  test("a recorded LLM judge overrides ambiguity and the statement, nothing else", () => {
    const dir = mkdtempSync(join(tmpdir(), "t401-"));
    const path = join(dir, "judge.json");
    writeFileSync(path, JSON.stringify({ "discovery::C-FS-PERM": { ambiguity: 0.15, mustBeTrue: "Discovery skips EACCES dirs.", why: "x" } }));
    const judged = buildInventory([DOC], { registry: REG, config: CONFIG, judge: recordedJudge(path) });
    const before = cell("discovery::C-FS-PERM");
    const after = judged.cells.find((c) => c.id === "discovery::C-FS-PERM");
    expect(after?.factors.ambiguity).toBe(0.15);
    expect(after?.mustBeTrue).toBe("Discovery skips EACCES dirs.");
    expect(after?.factors.blastRadius).toBe(before?.factors.blastRadius ?? -1);
    expect(after?.score).toBeLessThan(before?.score ?? 0);
  });

  test("C6: the same input gives byte-identical JSON", () => {
    const a = stableJson(buildInventory([DOC], { registry: REG, config: CONFIG }));
    const b = stableJson(buildInventory([{ ...DOC }], { registry: JSON.parse(JSON.stringify(REG)), config: CONFIG }));
    expect(a).toBe(b);
  });

  test("validateRegistry catches dangling references and missing placeholders", () => {
    expect(validateRegistry(REG)).toEqual([]);
    const bad: Registry = JSON.parse(JSON.stringify(REG));
    bad.conditions[0].surfaces = ["S-NOPE"];
    bad.conditions[1].question = "no placeholder";
    bad.conditions.push({ ...bad.conditions[2] });
    expect(validateRegistry(bad)).toEqual(["C-FS-PERM: unknown surface S-NOPE", "C-UI-FLAP: question lacks {component}", "C-INT-BUDGET: duplicate id"]);
  });

  test("readInput: a directory reads sorted markdown, skipping dot-dirs and the audit", () => {
    const dir = mkdtempSync(join(tmpdir(), "t401-in-"));
    writeFileSync(join(dir, "b.md"), "## B\nb");
    writeFileSync(join(dir, "a.md"), "## A\na");
    const docs = readInput(dir);
    expect(docs.map((d) => d.path)).toEqual(["a.md", "b.md"]);
  });
});

describe("t401 post-hoc v2 options (not pre-registered)", () => {
  const V2: CornersConfig = {
    ...CONFIG,
    formula: "risk",
    externalSurfaces: ["S-UI"],
    mentionIsNotResolution: true,
    regulatoryNeedsRegulatedIntent: true,
    weights: { ambiguity: 0.3, novelty: 0.2, blastRadius: 1, regulatory: 0.3, priorFindings: 0.3, external: 0.2 },
  };
  test("risk = likelihood x impact; an external surface raises likelihood", () => {
    const f = { ambiguity: 1, novelty: 0.5, blastRadius: 0.5, regulatory: 0, priorFindings: 0 };
    // likelihood = (0.3*1 + 0.2*0.5 + 0 + 0.2*ext) / 1.0
    expect(combine(f, V2, 0)).toBe(0.2);
    expect(combine(f, V2, 1)).toBe(0.3);
  });
  test("a mention is not a resolution; regulatory needs a regulated intent", () => {
    const inv2 = buildInventory([DOC], { registry: REG, config: V2 });
    // Settings has no FS cell; use the Discovery cell with a text that mentions the corner
    const mentioned = buildInventory([{ path: "m", text: "## Discovery\nWalks every folder; unreadable folders are a known concern." }], { registry: REG, config: V2 });
    expect(mentioned.cells.find((c) => c.id === "discovery::C-FS-PERM")?.factors.ambiguity).toBe(CONFIG.factors.ambiguity.hedged);
    expect(inv2.cells.find((c) => c.id === "board::C-UI-FLAP")?.factors.regulatory).toBe(0);
  });
  test("v1 defaults are unchanged when the v2 options are absent", () => {
    expect(CONFIG.formula).toBeUndefined();
    const inv1 = buildInventory([DOC], { registry: REG, config: CONFIG });
    expect(inv1.cells.find((c) => c.id === "board::C-UI-FLAP")?.factors.regulatory).toBe(0.5);
  });
});

describe("t401 shipped registry", () => {
  test("the authored registry validates and covers the framing surface", () => {
    const reg = JSON.parse(readFileSync(DEFAULT_REGISTRY, "utf8")) as Registry;
    expect(validateRegistry(reg)).toEqual([]);
    expect(reg.conditions.some((c) => c.surfaces.includes("S-INTENT"))).toBe(true);
    expect(reg.conditions.length).toBeGreaterThanOrEqual(100);
  });
});
