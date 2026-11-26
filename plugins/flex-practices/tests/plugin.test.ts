// The flex-practices plugin's own tests: the acceptance cases, rule
// identity, atomic writes, the audit note, lint, and the composed install.
//
// This repository's shape: it imports tests/harness and core/ by relative path,
// so it runs only inside this checkout.
//
// Run: bun test plugins/flex-practices/tests/plugin.test.ts

import { NATIVE_FIXTURE_SETUP_TIMEOUT_MS, NATIVE_STARTUP_TIMEOUT_MS, remainingOperationTimeoutMs } from "../../../tests/harness/test-budget.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupTestProject, setupIntegrationProject } from "../../../tests/harness/fixtures.ts";
import { validatePluginContent, walkMarkdownFiles } from "../../../tests/harness/plugin-kit.ts";
import { practicesRulesToAdd } from "../../../core/tools/aidlc-state.ts";
import { ruleId, ruleKey } from "../tools/flex-practices-lib.ts";

setDefaultTimeout(NATIVE_FIXTURE_SETUP_TIMEOUT_MS);

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, "..");
const REPO_ROOT = join(PLUGIN_ROOT, "..", "..");
const TOOL = join(PLUGIN_ROOT, "tools", "flex-practices.ts");
/** Injects the clock, engine and failure steps through runCli; the shipped tool reads none of them from the environment. */
const RUNNER = join(PLUGIN_ROOT, "tests", "run-cli.ts");
const DOCTOR = join(PLUGIN_ROOT, "tools", "flex-practices-doctor.ts");
const CLAUDE_DIST = join(REPO_ROOT, "dist", "claude", ".claude");
const MEMORY_DIST = join(REPO_ROOT, "dist", "claude", "aidlc");
const PLUGIN_DIST = join(REPO_ROOT, "dist", "plugins", "flex-practices", "claude");

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(proj: string, args: string[], env: Record<string, string> = {}, script = RUNNER): Run {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: proj,
    encoding: "utf-8",
    timeout: remainingOperationTimeoutMs(NATIVE_STARTUP_TIMEOUT_MS),
    env: { ...process.env, AIDLC_PROJECT_DIR: proj, AIDLC_HARNESS_DIR: ".claude", CLAUDE_CONFIG_DIR: claudeConfig(proj), ...env },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const claudeConfig = (proj: string): string => join(proj, ".test-claude-config");
const memoryFile = (proj: string, name: string): string => join(proj, "aidlc", "spaces", "default", "memory", name);
const projectPath = (proj: string): string => memoryFile(proj, "project.md");
const historyPath = (proj: string): string => join(proj, "aidlc", "spaces", "default", "rule-history", "project-rules-superseded.md");
const readProject = (proj: string): string => readFileSync(projectPath(proj), "utf-8");
const settingsPath = (proj: string): string => join(proj, "aidlc", "spaces", "default", "flex-practices.json");

interface TurnOptions {
  event?: "HUMAN_TURN" | "HOST_TURN";
  origin?: string;
  source?: string;
  /** Write the audit row (default true). */
  row?: boolean;
  /** Write the message record (default true). */
  record?: boolean;
  recordSource?: string;
  id?: string;
  at?: Date;
  /** The transcript row for the turn: false writes none; an object is merged over a typed human row. Default: a typed human row. */
  transcript?: false | Record<string, unknown>;
}

/** What the human-turn hook leaves: an audit row and a message record holding the text. Returns the Message Id. */
function typedTurn(proj: string, text: string, o: TurnOptions = {}): string {
  const id = o.id ?? randomBytes(4).toString("hex");
  const at = (o.at ?? new Date(Date.now() - 130_000)).toISOString().replace(/\.\d+Z$/, "Z");
  if (o.record !== false) {
    const dir = join(proj, "aidlc", ".aidlc-sessions", "messages");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.json`), `${JSON.stringify({ id, session: "s1", at, source: o.recordSource ?? "prompt", text, picker: null, words: text, settings: [], route: { scope: null, newIntent: false, skip: [], add: [], projectType: null } })}\n`);
  }
  if (o.transcript !== false && o.event !== "HOST_TURN" && o.record !== false) {
    const file = join(claudeConfig(proj), "projects", "x", "s1.jsonl");
    mkdirSync(dirname(file), { recursive: true });
    const row = { type: "user", promptId: id, timestamp: new Date(at).toISOString(), promptSource: "typed", origin: { kind: "human" }, message: { role: "user", content: text }, ...(o.transcript ?? {}) };
    appendFileSync(file, `${JSON.stringify(row)}\n`);
    mkdirSync(join(proj, "aidlc", ".aidlc-sessions"), { recursive: true });
    writeFileSync(join(proj, "aidlc", ".aidlc-sessions", "s1.transcript"), `${file}\n`);
  }
  if (o.row !== false) {
    const host = o.event === "HOST_TURN";
    const row = host
      ? `\n## Host Turn\n**Timestamp**: ${at}\n**Event**: HOST_TURN\n**Origin**: host\n**Reason**: background task\n**Source**: record\n**Message Id**: ${id}\n\n---\n`
      : `\n## Human Turn\n**Timestamp**: ${at}\n**Event**: HUMAN_TURN\n**Session**: s1\n**Origin**: ${o.origin ?? "person"}\n${o.source === "" ? "" : `**Source**: ${o.source ?? "typed"}\n`}**Message Id**: ${id}\n\n---\n`;
    const dir = join(proj, "aidlc", "spaces", "default", "audit");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "turns-test.md"), row);
  }
  return id;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** Issue the challenge for a line, five minutes ago, so a turn typed two minutes ago comes after it. */
function arm(proj: string, line: string): void {
  const sup = /^supersede (\S+) with (\S+) in space default$/.exec(line);
  const ret = /^retire (\S+) in space default$/.exec(line);
  const args = sup !== null ? ["challenge", "--old", sup[1], "--new", sup[2]] : ret !== null ? ["challenge", "--rule", ret[1]] : null;
  if (args === null) throw new Error(`not a challenge line: ${line}`);
  const r = run(proj, args, { FLEX_PRACTICES_NOW: iso(Date.now() - 300_000) });
  if (r.status !== 0) throw new Error(`challenge failed: ${r.stderr}`);
}

/** The challenge, then the person's typed turn (the text may differ from the challenge line). */
function armed(proj: string, line: string, o: TurnOptions & { text?: string } = {}): string {
  arm(proj, line);
  return typedTurn(proj, o.text ?? line, o);
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(path, out);
    else out.push(path);
  }
  return out;
}

function auditText(proj: string): string {
  return walkFiles(join(proj, "aidlc", "spaces", "default"))
    .filter((p) => p.split("/").includes("audit"))
    .map((p) => readFileSync(p, "utf-8"))
    .join("\n");
}

function memoryEditCount(proj: string): number {
  return (auditText(proj).match(/^## MEMORY_EDIT /gm) ?? []).length;
}

/** Everything the tool may write, as one comparable string. */
function treeState(proj: string): string {
  const files = [projectPath(proj), historyPath(proj)].map((p) => (existsSync(p) ? readFileSync(p, "utf-8") : "<absent>"));
  return `${files.join("\n=====\n")}\n=====\n${memoryEditCount(proj)}`;
}

interface Seed {
  M?: string[];
  F?: string[];
  C?: string[];
}

/** Rewrite project.md with exactly these rule lines under the three sections. */
function seed(proj: string, { M = [], F = [], C = [] }: Seed): void {
  const section = (heading: string, lines: string[]): string => `## ${heading}\n\n${lines.map((l) => `${l}\n`).join("")}${lines.length > 0 ? "\n" : ""}`;
  writeFileSync(projectPath(proj), `# Project-Level Rules\n\n${section("Forbidden", F)}${section("Mandated", M)}${section("Corrections", C)}`, "utf-8");
}

const RULES_M = [
  "ALWAYS run the linter before commit",
  "ALWAYS write a failing test first",
  "ALWAYS tag releases with the date",
  "ALWAYS log the request id",
];
const RULES_F = ["NEVER commit secrets", "NEVER force-push to main", "NEVER skip code review"];
const stamped = (rules: string[], date: string): string[] => rules.map((r) => `- ${r} (affirmed ${date})`);

let proj = "";
beforeEach(() => {
  proj = setupIntegrationProject({ withAudit: false });
});
afterEach(() => {
  cleanupTestProject(proj);
});

// --- Rule identity ---

describe("ruleKey and rule ids", () => {
  const table: [string, string, string][] = [
    ["list marker dash", "- ALWAYS lint", "always lint"],
    ["list marker star", "* ALWAYS lint", "always lint"],
    ["list marker number", "1. ALWAYS lint", "always lint"],
    ["list marker paren number", "2) ALWAYS lint", "always lint"],
    ["affirmed stamp", "- ALWAYS lint (affirmed 2026-10-27)", "always lint"],
    ["two stamps", "- ALWAYS lint (affirmed 2026-10-27) (affirmed 2026-11-24)", "always lint"],
    ["inner whitespace", "ALWAYS   lint \t before   commit", "always lint before commit"],
    ["outer whitespace", "   ALWAYS lint   ", "always lint"],
    ["one final full stop", "ALWAYS lint.", "always lint"],
    ["only one full stop dropped", "ALWAYS lint..", "always lint."],
    ["full stop then stamp", "- ALWAYS lint. (affirmed 2026-10-27)", "always lint"],
    ["case", "Always LINT", "always lint"],
    ["inner full stop kept", "ALWAYS use v1.2 of the API", "always use v1.2 of the api"],
  ];
  for (const [name, input, expected] of table) {
    test(`normalises ${name}`, () => {
      expect(ruleKey(input)).toBe(expected);
    });
  }

  test("every variant of one rule gets the same id, shaped M-xxxxxx", () => {
    const variants = ["- ALWAYS lint (affirmed 2026-10-27)", "ALWAYS  lint.", "* always LINT", "1. ALWAYS lint (affirmed 2026-11-24)"];
    const ids = new Set(variants.map((v) => ruleId("M", v)));
    expect(ids.size).toBe(1);
    expect([...ids][0]).toMatch(/^M-[0-9a-f]{6}$/);
  });

  test("id is the first 6 hex of sha256 of the key", () => {
    const expected = createHash("sha256").update("always lint").digest("hex").slice(0, 6);
    expect(ruleId("M", "ALWAYS lint.")).toBe(`M-${expected}`);
    expect(ruleId("F", "ALWAYS lint.")).toBe(`F-${expected}`);
  });

  test("different rules get different ids", () => {
    expect(ruleId("M", "ALWAYS lint")).not.toBe(ruleId("M", "ALWAYS test"));
  });

  test("ids stay stable when a rule is restamped or moved", () => {
    seed(proj, { M: ["- ALWAYS lint (affirmed 2026-10-27)"] });
    const before = run(proj, ["ids", "--json"]);
    seed(proj, { M: ["- ALWAYS write tests", "ALWAYS  lint. (affirmed 2026-11-24)"] });
    const after = run(proj, ["ids", "--json"]);
    const idOf = (r: Run): string => (JSON.parse(r.stdout) as { id: string; text: string }[]).find((x) => ruleKey(x.text) === "always lint")?.id ?? "";
    expect(idOf(before)).toBe(ruleId("M", "ALWAYS lint"));
    expect(idOf(after)).toBe(idOf(before));
  });
});

describe("ids", () => {
  test("lists rules under both headings with ids and affirmed dates", () => {
    seed(proj, { M: ["- ALWAYS lint (affirmed 2026-10-27)", "- ALWAYS hand-typed rule"], F: ["- NEVER leak (affirmed 2026-11-01)"] });
    const r = run(proj, ["ids"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`${ruleId("M", "ALWAYS lint")}  Mandated   2026-10-27  ALWAYS lint`);
    expect(r.stdout).toContain(`${ruleId("M", "ALWAYS hand-typed rule")}  Mandated   unaffirmed  ALWAYS hand-typed rule`);
    expect(r.stdout).toContain(`${ruleId("F", "NEVER leak")}  Forbidden  2026-11-01  NEVER leak`);
  });

  test("ignores template comments and headings", () => {
    const r = run(proj, ["ids"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("No rules");
  });
});

// --- Acceptance 1: exact duplicates ---

describe("acceptance 1: exact duplicate", () => {
  test("promoting a draft whose rules are all held writes 0 rules (engine, replayed)", () => {
    const held = `## Mandated\n\n${stamped(RULES_M, "2026-10-27").join("\n")}\n\n## Forbidden\n\n${stamped(RULES_F, "2026-10-27").join("\n")}\n`;
    const draft = `## Mandated\n\n${RULES_M.map((r) => `- ${r}`).join("\n")}\n\n## Forbidden\n\n${RULES_F.map((r) => `- ${r}`).join("\n")}\n`;
    expect(practicesRulesToAdd(draft, held)).toEqual({ mandated: [], forbidden: [] });
  });

  test("the plugin check reports every drafted rule as held, naming the held rule and its date", () => {
    seed(proj, { M: stamped(RULES_M, "2026-10-27"), F: stamped(RULES_F, "2026-10-27") });
    const draftPath = join(proj, "discovered-rules.md");
    writeFileSync(draftPath, `## Mandated\n\n${RULES_M.map((r) => `- ${r}`).join("\n")}\n\n## Forbidden\n\n${RULES_F.map((r) => `- ${r}`).join("\n")}\n`);
    const r = run(proj, ["check", "--draft", draftPath]);
    expect(r.status).toBe(0);
    expect((r.stdout.match(/HELD \(exact\)/g) ?? []).length).toBe(7);
    expect(r.stdout).not.toContain("NEW ");
    expect(r.stdout).toContain(`matches held rule ${ruleId("M", RULES_M[0])} affirmed 2026-10-27`);
  });

  test("dedupe collapses 4 ALWAYS and 3 NEVER copies and keeps the earliest dates", () => {
    seed(proj, {
      M: [...stamped(RULES_M, "2026-11-24"), ...stamped(RULES_M, "2026-10-27")],
      F: [...stamped(RULES_F, "2026-11-24"), ...stamped(RULES_F, "2026-10-27")],
    });
    const r = run(proj, ["dedupe"]);
    expect(r.status, r.stderr).toBe(0);
    const ids = JSON.parse(run(proj, ["ids", "--json"]).stdout) as { id: string; affirmed: string }[];
    expect(ids.length).toBe(7);
    expect(ids.every((x) => x.affirmed === "2026-10-27")).toBe(true);
    expect(memoryEditCount(proj)).toBe(7);
    expect(readFileSync(historyPath(proj), "utf-8").match(/^## S\d+$/gm)?.length).toBe(7);
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("dedupe on a clean file writes nothing", () => {
    seed(proj, { M: stamped(RULES_M, "2026-10-27") });
    const before = treeState(proj);
    const r = run(proj, ["dedupe"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("No duplicate rules");
    expect(treeState(proj)).toBe(before);
  });
});

// --- Acceptance 2 and 7: near duplicates and the setting ---

describe("acceptance 2: near-duplicate", () => {
  const variants = ["- ALWAYS run the linter before commit. (affirmed 2026-11-24)", "- always  run the LINTER before commit (affirmed 2026-11-20)"];
  const original = "- ALWAYS run the linter before commit (affirmed 2026-10-27)";

  test("a drafted rule differing by case, spacing or a full stop is held, and the check names the held rule", () => {
    seed(proj, { M: [original] });
    const draftPath = join(proj, "discovered-rules.md");
    writeFileSync(draftPath, "## Mandated\n\n- always  run the LINTER before commit.\n");
    const r = run(proj, ["check", "--draft", draftPath]);
    expect(r.stdout).toContain("HELD (near-duplicate)");
    expect(r.stdout).toContain(`matches held rule ${ruleId("M", "ALWAYS run the linter before commit")} affirmed 2026-10-27: ALWAYS run the linter before commit`);
  });

  test("dedupe removes near-duplicates under the default and keeps the earliest wording and date", () => {
    seed(proj, { M: [...variants, original] });
    const r = run(proj, ["dedupe"]);
    expect(r.status, r.stderr).toBe(0);
    const md = readProject(proj);
    expect(md).toContain(original);
    expect(md).not.toContain("LINTER");
    expect(md).not.toContain("linter before commit. (affirmed");
  });
});

describe("acceptance 7: practices.near_duplicate", () => {
  const lines = ["- ALWAYS run the linter before commit (affirmed 2026-11-24)", "- always run the Linter before commit. (affirmed 2026-10-27)"];
  const id = ruleId("M", "ALWAYS run the linter before commit");

  test("absent setting behaves as keep_earliest", () => {
    seed(proj, { M: lines });
    expect(run(proj, ["dedupe"]).status).toBe(0);
    expect(readProject(proj)).toContain("- always run the Linter before commit. (affirmed 2026-10-27)");
    expect(readProject(proj)).not.toContain("2026-11-24");
  });

  test("explicit keep_earliest skips the near-duplicate and keeps the earliest date", () => {
    writeFileSync(settingsPath(proj), JSON.stringify({ practices: { near_duplicate: "keep_earliest" } }));
    seed(proj, { M: lines });
    expect(run(proj, ["dedupe"]).status).toBe(0);
    expect(readProject(proj)).toContain("2026-10-27");
    expect(readProject(proj)).not.toContain("2026-11-24");
  });

  test("an unknown value falls back to keep_earliest with a note", () => {
    writeFileSync(settingsPath(proj), JSON.stringify({ practices: { near_duplicate: "whatever" } }));
    seed(proj, { M: lines });
    const r = run(proj, ["dedupe"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("using keep_earliest");
  });

  test("a broken settings file falls back to keep_earliest", () => {
    writeFileSync(settingsPath(proj), "{ not json");
    seed(proj, { M: lines });
    const r = run(proj, ["dedupe"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("not valid JSON");
  });

  test("ask_at_gate offers both wordings, exits non-zero and writes nothing", () => {
    writeFileSync(settingsPath(proj), JSON.stringify({ practices: { near_duplicate: "ask_at_gate" } }));
    seed(proj, { M: lines });
    const before = treeState(proj);
    const r = run(proj, ["dedupe"]);
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("1. ALWAYS run the linter before commit");
    expect(r.stdout).toContain("2. always run the Linter before commit.");
    expect(r.stdout).toContain(`--choose ${id}=<n>`);
    expect(treeState(proj)).toBe(before);
  });

  test("ask_at_gate with a choice writes the chosen wording with the earliest date", () => {
    writeFileSync(settingsPath(proj), JSON.stringify({ practices: { near_duplicate: "ask_at_gate" } }));
    seed(proj, { M: lines });
    const r = run(proj, ["dedupe", "--choose", `${id}=1`]);
    expect(r.status, r.stderr).toBe(0);
    const md = readProject(proj);
    expect(md).toContain("- ALWAYS run the linter before commit (affirmed 2026-10-27)");
    expect(md).not.toContain("2026-11-24");
    expect(md).not.toContain("Linter");
  });

  test("ask_at_gate resolves an exact-only group without asking", () => {
    writeFileSync(settingsPath(proj), JSON.stringify({ practices: { near_duplicate: "ask_at_gate" } }));
    seed(proj, { M: ["- ALWAYS lint (affirmed 2026-11-24)", "- ALWAYS lint (affirmed 2026-10-27)"] });
    expect(run(proj, ["dedupe"]).status).toBe(0);
    expect(readProject(proj)).toContain("2026-10-27");
  });

  test("a choice outside the offered wordings is refused with nothing written", () => {
    writeFileSync(settingsPath(proj), JSON.stringify({ practices: { near_duplicate: "ask_at_gate" } }));
    seed(proj, { M: lines });
    const before = treeState(proj);
    const r = run(proj, ["dedupe", "--choose", `${id}=5`]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("pick 1 to 2");
    expect(treeState(proj)).toBe(before);
  });
});

// --- Acceptance 3: supersede, and atomicity ---

describe("acceptance 3: supersede", () => {
  const oldRule = "ALWAYS deploy on Fridays";
  const newRule = "ALWAYS freeze deploys on Fridays";
  const oldId = ruleId("M", oldRule);
  const newId = ruleId("M", newRule);
  const typed = `supersede ${oldId} with ${newId} in space default`;
  beforeEach(() => {
  });

  function seedPair(): void {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    armed(proj, typed);
  }

  test("moves the rule to the history with replacement and reason, adds the pointer and one MEMORY_EDIT note", () => {
    seedPair();
    const r = run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "Friday freeze policy", "--typed-line", typed, "--approved-by", "the owner"]);
    expect(r.status, r.stderr).toBe(0);
    const md = readProject(proj);
    expect(md).not.toContain(oldRule);
    expect(md).toContain(newRule);
    expect(md).toMatch(new RegExp(`- ${oldId} superseded by ${newId} on \\d{4}-\\d{2}-\\d{2} \\(S1\\), see rule-history/project-rules-superseded.md`));
    const history = readFileSync(historyPath(proj), "utf-8");
    expect(history).toContain("## S1");
    expect(history).toContain(`- Old rule: ${oldId}`);
    expect(history).toContain(`- Text: ${oldRule}`);
    expect(history).toContain("- Affirmed: 2026-10-27");
    expect(history).toContain("- Outcome: superseded");
    expect(history).toContain(`- Replaced by: ${newId}`);
    expect(history).toContain("- Reason: Friday freeze policy");
    expect(history).toMatch(/- Decision ref: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/);
    const audit = auditText(proj);
    expect(memoryEditCount(proj)).toBe(1);
    expect(audit).toContain(`## MEMORY_EDIT project.md supersede ${oldId}`);
    for (const field of [`**Action**: supersede`, `**Rule**: ${oldRule}`, `**Replaced By**: ${newId}`, "**Reason**: Friday freeze policy", "**History Entry**: S1"]) {
      expect(audit).toContain(field);
    }
    expect(audit).toContain(`**Approved By**: the owner (typed line sha256:${createHash("sha256").update(typed).digest("hex")}; matched HUMAN_TURN `);
    expect(audit).toMatch(/matched HUMAN_TURN \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z Message Id [0-9a-f]{8}\)/);
    expect(r.stdout).toContain("audit note:");
    expect(r.stdout).toContain("engine audit append-raw");
    expect(run(proj, ["lint"]).status, run(proj, ["lint"]).stdout).toBe(0);
  });

  test("a second retirement takes the next S number", () => {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule}`, "- ALWAYS other"] });
    armed(proj, typed);
    expect(run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "r", "--typed-line", typed]).status).toBe(0);
    expect(run(proj, ["remove", "--rule", ruleId("M", "ALWAYS other"), "--reason", "gone"]).status).toBe(0);
    expect(readFileSync(historyPath(proj), "utf-8")).toContain("## S2");
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("an affirmed rule without a typed line is refused and nothing changes", () => {
    seedPair();
    const before = treeState(proj);
    const r = run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--typed-line");
    expect(treeState(proj)).toBe(before);
  });

  test("a bare approval is not a typed line", () => {
    seedPair();
    const before = treeState(proj);
    const r = run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "x", "--typed-line", "Approve"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("bare approval");
    expect(treeState(proj)).toBe(before);
  });

  test("an unknown replacing id is refused", () => {
    seedPair();
    const before = treeState(proj);
    const r = run(proj, ["supersede", "--old", oldId, "--new", "M-000000", "--reason", "x", "--typed-line", typed]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("unknown replacing rule id");
    expect(treeState(proj)).toBe(before);
  });

  describe("atomicity", () => {
    test("a failure writing the history leaves project.md and the audit unchanged", () => {
      seedPair();
      // rule-history is a file, so project.md is written and then the history cannot be.
      writeFileSync(join(proj, "aidlc", "spaces", "default", "rule-history"), "in the way");
      const before = readProject(proj);
      const r = run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "x", "--typed-line", typed]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("No file was changed.");
      expect(r.stderr).toContain("No audit note was recorded.");
      expect(readProject(proj)).toBe(before);
      expect(memoryEditCount(proj)).toBe(0);
    });

    test("a failing audit engine puts project.md and the history back", () => {
      seedPair();
      const before = treeState(proj);
      const fake = join(proj, "fake-engine.sh");
      writeFileSync(fake, "#!/bin/sh\n[ \"$3\" = turns ] && exit 0\necho engine down >&2\nexit 7\n", { mode: 0o755 });
      const r = run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "x", "--typed-line", typed], { FLEX_PRACTICES_ENGINE: fake });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("audit note refused");
      expect(r.stderr).toContain("engine down");
      expect(r.stderr).toContain("project.md and the rule history were put back as they were.");
      expect(r.stderr).toContain("No audit note was recorded.");
      expect(treeState(proj)).toBe(before);
      expect(existsSync(join(proj, "aidlc", "spaces", "default", "rule-history"))).toBe(false);
    });

    test("a missing engine puts the files back too", () => {
      seedPair();
      const before = treeState(proj);
      const r = run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "x", "--typed-line", typed], { FLEX_PRACTICES_ENGINE: "/nonexistent/engine" });
      expect(r.status).toBe(1);
      expect(treeState(proj)).toBe(before);
    });

  });
});

// --- Acceptance 4: remove ---

describe("acceptance 4: remove", () => {
  const affirmed = "ALWAYS use tabs";
  const unaffirmed = "NEVER use semicolons";
  const affirmedId = ruleId("M", affirmed);
  const unaffirmedId = ruleId("M", unaffirmed);

  beforeEach(() => {
    seed(proj, { M: [`- ${affirmed} (affirmed 2026-10-27)`, `- ${unaffirmed}`] });
    armed(proj, `retire ${affirmedId} in space default`);
  });

  test("works with a reason and a typed line for an affirmed rule", () => {
    const r = run(proj, ["remove", "--rule", affirmedId, "--reason", "tabs were dropped", "--typed-line", `retire ${affirmedId} in space default`, "--approved-by", "the owner"]);
    expect(r.status, r.stderr).toBe(0);
    expect(readProject(proj)).not.toContain(affirmed);
    expect(readProject(proj)).toMatch(new RegExp(`- ${affirmedId} removed on \\d{4}-\\d{2}-\\d{2} \\(S1\\), see rule-history/`));
    const history = readFileSync(historyPath(proj), "utf-8");
    expect(history).toContain("- Outcome: removed");
    expect(history).toContain("- Replaced by: none");
    expect(auditText(proj)).toContain(`## MEMORY_EDIT project.md remove ${affirmedId}`);
    expect(auditText(proj)).toContain("**Replaced By**: none");
  });

  test("refuses without a reason", () => {
    const before = treeState(proj);
    const r = run(proj, ["remove", "--rule", unaffirmedId]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--reason");
    expect(treeState(proj)).toBe(before);
  });

  test("refuses a blank reason", () => {
    const before = treeState(proj);
    expect(run(proj, ["remove", "--rule", unaffirmedId, "--reason", "   "]).status).toBe(1);
    expect(treeState(proj)).toBe(before);
  });

  test("refuses an affirmed rule with no typed line, and with a bare Approve", () => {
    const before = treeState(proj);
    const none = run(proj, ["remove", "--rule", affirmedId, "--reason", "x"]);
    const bare = run(proj, ["remove", "--rule", affirmedId, "--reason", "x", "--typed-line", "approve"]);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain(`retire ${affirmedId} in space default`);
    expect(bare.status).toBe(1);
    expect(treeState(proj)).toBe(before);
  });

  test("an unaffirmed rule needs no typed line but still writes history and the note", () => {
    const r = run(proj, ["remove", "--rule", unaffirmedId, "--reason", "hand-typed by mistake"]);
    expect(r.status, r.stderr).toBe(0);
    expect(readProject(proj)).not.toContain(unaffirmed);
    expect(readFileSync(historyPath(proj), "utf-8")).toContain("- Affirmed: none");
    expect(auditText(proj)).toContain(`## MEMORY_EDIT project.md remove ${unaffirmedId}`);
    expect(auditText(proj)).toContain("rule never affirmed, no typed line needed");
    expect(memoryEditCount(proj)).toBe(1);
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("refuses an unknown id", () => {
    const before = treeState(proj);
    const r = run(proj, ["remove", "--rule", "M-ffffff", "--reason", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("unknown rule id M-ffffff");
    expect(treeState(proj)).toBe(before);
  });

  test("refuses an id that is in the history and no longer in project.md", () => {
    expect(run(proj, ["remove", "--rule", unaffirmedId, "--reason", "first"]).status).toBe(0);
    const before = treeState(proj);
    const r = run(proj, ["remove", "--rule", unaffirmedId, "--reason", "again"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("already retired");
    expect(r.stderr).toContain("S1 (removed)");
    expect(treeState(proj)).toBe(before);
  });

  test("a rule that was retired and then added again can be retired again, as the next S number", () => {
    expect(run(proj, ["remove", "--rule", unaffirmedId, "--reason", "first"]).status).toBe(0);
    seed(proj, { M: [`- ${unaffirmed}`] }); // the rule comes back
    const r = run(proj, ["remove", "--rule", unaffirmedId, "--reason", "again"]);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(historyPath(proj), "utf-8")).toContain("## S2");
    expect(memoryEditCount(proj)).toBe(2);
  });

  test("refuses an id held twice and points at dedupe", () => {
    seed(proj, { M: [`- ${unaffirmed}`, `- ${unaffirmed}.`] });
    const r = run(proj, ["remove", "--rule", unaffirmedId, "--reason", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("flex-practices dedupe");
  });

  test("a reason spanning lines is refused", () => {
    const before = treeState(proj);
    expect(run(proj, ["remove", "--rule", unaffirmedId, "--reason", "a\nb"]).status).toBe(1);
    expect(treeState(proj)).toBe(before);
  });
});

// --- Acceptance 6: restore ---

describe("acceptance 6: a draft rule matching a rule-history entry", () => {
  test("is flagged at the gate and never reported as new", () => {
    seed(proj, { M: ["- ALWAYS use tabs (affirmed 2026-10-27)"] });
    const id = ruleId("M", "ALWAYS use tabs");
    armed(proj, `retire ${id} in space default`);
    expect(run(proj, ["remove", "--rule", id, "--reason", "dropped", "--typed-line", `retire ${id} in space default`]).status).toBe(0);
    const draftPath = join(proj, "discovered-rules.md");
    writeFileSync(draftPath, "## Mandated\n\n- always  use TABS.\n- ALWAYS something new\n");
    const r = run(proj, ["check", "--draft", draftPath]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`RESTORES RETIRED  ${id}`);
    expect(r.stdout).toContain("retired as S1 (removed)");
    expect(r.stdout).toMatch(/NEW {2}M-[0-9a-f]{6} {2}ALWAYS something new/);
  });

  test("shows each supersedes target with its date and the typed-line requirement", () => {
    seed(proj, { M: ["- ALWAYS old way (affirmed 2026-10-27)", "- ALWAYS hand rule"] });
    const oldId = ruleId("M", "ALWAYS old way");
    const handId = ruleId("M", "ALWAYS hand rule");
    const draftPath = join(proj, "discovered-rules.md");
    writeFileSync(draftPath, `## Mandated\n\n- ALWAYS new way\n  supersedes: ${oldId}, ${handId}, M-ffffff\n`);
    const r = run(proj, ["check", "--draft", draftPath]);
    expect(r.stdout).toContain(`supersedes ${oldId} (affirmed 2026-10-27; needs a typed line): ALWAYS old way`);
    expect(r.stdout).toContain(`supersedes ${handId} (unaffirmed): ALWAYS hand rule`);
    expect(r.stdout).toContain("supersedes M-ffffff: NOT FOUND");
  });
});

// --- Acceptance 5: lint ---

describe("acceptance 5: lint", () => {
  const rules = (r: Run): string[] => r.stdout.split("\n").filter((l) => l.startsWith("FAIL")).map((l) => l.split(/\s+/)[1]);

  test("a clean shipped space passes all four rules", () => {
    const r = run(proj, ["lint"]);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout.split("\n").filter((l) => l.startsWith("PASS")).length).toBe(4);
  });

  test("a clean space with retired rules passes", () => {
    seed(proj, { M: ["- ALWAYS a (affirmed 2026-10-27)", "- ALWAYS b"] });
    const a = ruleId("M", "ALWAYS a");
    const line = `supersede ${a} with ${ruleId("M", "ALWAYS b")} in space default`;
    armed(proj, line);
    expect(run(proj, ["supersede", "--old", a, "--new", ruleId("M", "ALWAYS b"), "--reason", "r", "--typed-line", line]).status).toBe(0);
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("1. duplicate keys under one heading fail", () => {
    seed(proj, { M: ["- ALWAYS lint (affirmed 2026-10-27)", "- always  lint."] });
    const r = run(proj, ["lint"]);
    expect(r.status).toBe(1);
    expect(rules(r)).toEqual(["duplicate-keys"]);
  });

  test("1. the same text under two headings is not a duplicate", () => {
    seed(proj, { M: ["- lint"], F: ["- lint"] });
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("2. an inline SUPERSEDED marker in memory fails", () => {
    seed(proj, { M: ["- ALWAYS new way", "- ALWAYS old way SUPERSEDED by the new way"] });
    const r = run(proj, ["lint"]);
    expect(rules(r)).toEqual(["inline-supersede-markers"]);
  });

  test("2. '(replaced by' on a rule line in another memory file fails", () => {
    writeFileSync(memoryFile(proj, "team.md"), "# Team\n\n## Mandated\n\n- ALWAYS use trunk (replaced by the release branch)\n");
    expect(rules(run(proj, ["lint"]))).toEqual(["inline-supersede-markers"]);
  });

  test("2. SUPERSEDED in Corrections prose, a sub-bullet or a code fence is not an inline marker", () => {
    writeFileSync(
      projectPath(proj),
      "# P\n\n## Mandated\n\n- ALWAYS ship\n  - the old way was SUPERSEDED\n\n```\n- SUPERSEDED in code\n```\n\n<!--\n- SUPERSEDED in a comment\n-->\n\n## Corrections\n\n- the old rule was SUPERSEDED and replaced by the new one\n",
    );
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("3. a Corrections pointer to a missing S entry fails", () => {
    seed(proj, { C: ["- M-aaaaaa superseded by M-bbbbbb on 2026-11-26 (S9), see rule-history/project-rules-superseded.md"] });
    const r = run(proj, ["lint"]);
    expect(rules(r)).toEqual(["history-pointers"]);
    expect(r.stdout).toContain("S9");
  });

  test("3. a pointer with no S reference is a legacy warning, not a failure", () => {
    seed(proj, { C: ["- M-aaaaaa was retired, see rule-history/project-rules-superseded.md"] });
    const r = run(proj, ["lint"]);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain("legacy: project.md:");
    expect(r.stdout).toContain("PASS  history-pointers (1 legacy)");
  });

  test("3. an S entry with no MEMORY_EDIT note fails", () => {
    seed(proj, { M: ["- ALWAYS a"] });
    const a = ruleId("M", "ALWAYS a");
    expect(run(proj, ["remove", "--rule", a, "--reason", "r"]).status).toBe(0);
    // Take the note away: rewrite every audit file without the MEMORY_EDIT block.
    for (const file of walkFiles(join(proj, "aidlc", "spaces", "default")).filter((p) => p.split("/").includes("audit"))) {
      writeFileSync(file, readFileSync(file, "utf-8").split(/\n(?=## )/).filter((b) => !b.startsWith("## MEMORY_EDIT")).join("\n"));
    }
    const r = run(proj, ["lint"]);
    expect(rules(r)).toEqual(["history-pointers"]);
    expect(r.stdout).toContain("S1 in rule-history/project-rules-superseded.md has no MEMORY_EDIT note");
  });

  test("4. a markdown link to rule-history from memory fails", () => {
    writeFileSync(memoryFile(proj, "team.md"), `${readFileSync(memoryFile(proj, "team.md"), "utf-8")}\nSee [old rules](../rule-history/project-rules-superseded.md)\n`);
    expect(rules(run(proj, ["lint"]))).toEqual(["rule-history-not-imported"]);
  });

  test("4. an @ import of rule-history from a memory file fails", () => {
    writeFileSync(memoryFile(proj, "team.md"), `${readFileSync(memoryFile(proj, "team.md"), "utf-8")}\n@../rule-history/project-rules-superseded.md\n`);
    expect(rules(run(proj, ["lint"]))).toEqual(["rule-history-not-imported"]);
  });

  test("4. a rule block that imports rule-history fails", () => {
    seed(proj, { M: ["- ALWAYS follow rule-history/project-rules-superseded.md"] });
    const r = run(proj, ["lint"]);
    expect(rules(r)).toEqual(["rule-history-not-imported"]);
    expect(r.stdout).toContain("rule block");
  });

  test("4. rule-history placed under memory fails", () => {
    mkdirSync(join(proj, "aidlc", "spaces", "default", "memory", "rule-history"), { recursive: true });
    writeFileSync(join(proj, "aidlc", "spaces", "default", "memory", "rule-history", "x.md"), "# x\n");
    expect(rules(run(proj, ["lint"]))).toEqual(["rule-history-not-imported"]);
  });

  test("4. loader data naming rule-history fails", () => {
    writeFileSync(join(proj, ".claude", "tools", "data", "loader-test.json"), JSON.stringify({ memory: ["rule-history/x.md"] }));
    expect(rules(run(proj, ["lint"]))).toEqual(["rule-history-not-imported"]);
  });

  test("4. a plain-text Corrections mention is allowed", () => {
    seed(proj, { C: ["- M-aaaaaa removed on 2026-11-26, see rule-history/project-rules-superseded.md is never loaded as rules"] });
    const r = run(proj, ["lint"]);
    expect(r.status, r.stdout).toBe(0); // legacy warnings only, not an import
    expect(r.stdout).toContain("legacy: project.md:");
  });
});

// --- Doctor check ---

describe("doctor check", () => {
  test("prints the doctor JSON contract with one row per lint rule", () => {
    const r = run(proj, [], {}, DOCTOR);
    expect(r.status, r.stderr).toBe(0);
    const parsed = JSON.parse(r.stdout) as { checks: { pass: boolean; label: string; severity: string }[] };
    expect(parsed.checks.length).toBe(5);
    expect(parsed.checks.every((c) => c.pass && c.severity === "error")).toBe(true);
  });

  test("fails the rows whose rule is broken", () => {
    seed(proj, { M: ["- ALWAYS lint", "- always lint."] });
    const parsed = JSON.parse(run(proj, [], {}, DOCTOR).stdout) as { checks: { pass: boolean; label: string }[] };
    expect(parsed.checks.filter((c) => !c.pass).map((c) => c.label)).toEqual([expect.stringContaining("duplicate-keys")]);
  });
});

// --- Usage ---

describe("usage", () => {
  test("an unknown subcommand prints usage and exits 64", () => {
    const r = run(proj, ["frobnicate"]);
    expect(r.status).toBe(64);
    expect(r.stderr).toContain("Usage: flex-practices");
  });

  test("a flag with no value exits 64", () => {
    expect(run(proj, ["remove", "--rule"]).status).toBe(64);
  });
});

// --- Review fixes ---

const failedRules = (r: Run): string[] => r.stdout.split("\n").filter((l) => l.startsWith("FAIL")).map((l) => l.split(/\s+/)[1]);
const spaceRoot = (proj: string): string => join(proj, "aidlc", "spaces", "default");
const journalFile = (proj: string): string => join(proj, "aidlc", ".aidlc-sessions", "flex-practices", "default.journal.json");
const lockFile = (proj: string): string => join(proj, "aidlc", ".aidlc-sessions", "flex-practices", "default.lock");

function auditFiles(proj: string): string[] {
  return walkFiles(spaceRoot(proj)).filter((p) => p.split("/").includes("audit") && p.endsWith(".md"));
}

async function runAsync(proj: string, args: string[], env: Record<string, string> = {}): Promise<Run> {
  const child = Bun.spawn([process.execPath, TOOL, ...args], {
    cwd: proj,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, AIDLC_PROJECT_DIR: proj, AIDLC_HARNESS_DIR: ".claude", CLAUDE_CONFIG_DIR: claudeConfig(proj), ...env },
  });
  const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { status, stdout, stderr };
}

describe("T3: a retire line must name what it approves, and a person must have typed it", () => {
  const oldRule = "ALWAYS deploy on Fridays";
  const newRule = "ALWAYS freeze deploys on Fridays";
  const oldId = ruleId("M", oldRule);
  const newId = ruleId("M", newRule);
  const supersede = (line: string, extra: string[] = [], env: Record<string, string> = {}): Run => run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "policy", "--typed-line", line, ...extra], env);
  const remove = (line: string): Run => run(proj, ["remove", "--rule", oldId, "--reason", "policy", "--typed-line", line]);
  const good = `supersede ${oldId} with ${newId} in space default`;

  beforeEach(() => {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
  });

  test("a vague line is refused and names the line to type", () => {
    typedTurn(proj, "yes retire it");
    const before = treeState(proj);
    const r = supersede("yes retire it");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`the person must type exactly: ${good}`);
    expect(treeState(proj)).toBe(before);
  });

  test("a line with the wrong id is refused", () => {
    typedTurn(proj, `supersede M-000000 with ${newId} in space default`);
    const r = supersede(`supersede M-000000 with ${newId} in space default`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`does not name ${oldId}`);
  });

  test("a line with an extra id is refused", () => {
    const line = `supersede ${oldId} with ${newId} and M-abcdef in space default`;
    typedTurn(proj, line);
    const r = supersede(line);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("names M-abcdef, which this command does not act on");
  });

  test("a line missing the replacing id is refused for supersede", () => {
    typedTurn(proj, `retire ${oldId} in space default`);
    expect(supersede(`retire ${oldId} in space default`).stderr).toContain(`does not name ${newId}`);
  });

  test("a line with no retire verb is refused", () => {
    typedTurn(proj, `${oldId} ${newId}`);
    expect(supersede(`${oldId} ${newId}`).stderr).toContain("does not say retire, supersede or remove");
  });

  test("a line present only in a HOST_TURN is refused", () => {
    const id = armed(proj, good, { event: "HOST_TURN" });
    const before = treeState(proj);
    const r = supersede(good);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no person typed it");
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(treeState(proj)).toBe(before);
  });

  test("a HUMAN_TURN that a later HOST_TURN took back is refused", () => {
    const id = armed(proj, good);
    typedTurn(proj, "", { event: "HOST_TURN", id, record: false });
    expect(supersede(good).stderr).toContain("no person typed it");
  });

  test("a line the agent wrote (a message record with no HUMAN_TURN row) is refused", () => {
    armed(proj, good, { row: false });
    expect(supersede(good).stderr).toContain("no person typed it");
  });

  test("a HUMAN_TURN row whose record is not a typed prompt (an agent-written picker option) is refused", () => {
    armed(proj, good, { source: "picker" });
    expect(supersede(good).stderr).toContain("no person typed it");
    typedTurn(proj, good, { recordSource: "picker" });
    expect(supersede(good).stderr).toContain("no person typed it");
  });

  test("a turn whose origin is not person is refused", () => {
    armed(proj, good, { origin: "host" });
    expect(supersede(good).stderr).toContain("no person typed it");
  });

  test("--draft and --since only narrow the window: a turn older than the draft is refused, an early --since changes nothing", () => {
    armed(proj, good);
    const draft = join(proj, "discovered-rules.md");
    writeFileSync(draft, "## Mandated\n\n- x\n");
    expect(supersede(good, ["--draft", draft]).stderr).toContain("no person typed it");
    expect(supersede(good, ["--since", iso(Date.now() - 7200_000)]).status).toBe(0);
  });

  test("a turn typed before the challenge was issued is refused, whatever --since says (replay)", () => {
    typedTurn(proj, good, { at: new Date(Date.now() - 600_000) });
    arm(proj, good); // issued five minutes ago: the turn is older than it
    const r = supersede(good, ["--since", iso(Date.now() - 86_400_000)]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no person typed it");
  });

  test("a challenge is single use: after a success the same turn cannot retire the rule again", () => {
    armed(proj, good);
    expect(supersede(good).status).toBe(0);
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    const r = supersede(good);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no challenge was issued");
    // issued again now, the old turn predates it
    expect(run(proj, ["challenge", "--old", oldId, "--new", newId]).status).toBe(0);
    expect(supersede(good).stderr).toContain("no person typed it");
  });

  test("a challenge older than 24 h has expired", () => {
    typedTurn(proj, good);
    expect(run(proj, ["challenge", "--old", oldId, "--new", newId], { FLEX_PRACTICES_NOW: iso(Date.now() - 25 * 3600_000) }).status).toBe(0);
    expect(supersede(good).stderr).toContain("expired");
  });

  test("a line with no challenge issued is refused", () => {
    typedTurn(proj, good);
    expect(supersede(good).stderr).toContain("no challenge was issued");
  });

  test("a negated line is refused: the line must be exactly the challenge", () => {
    const negated = `do not ${good}`;
    arm(proj, good);
    typedTurn(proj, negated);
    const r = supersede(negated);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("not the exact line");
    expect(supersede(`${good} please`).stderr).toContain("not the exact line");
  });

  test("the message must be exactly the line: other lines or words around it are refused", () => {
    armed(proj, good, { text: `Thanks for the summary.\n${good}\nGo ahead.` });
    const r = supersede(good);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("exactly that line");
  });

  test("case and spacing around the exact line are free", () => {
    armed(proj, good, { text: `  ${good.toUpperCase().replace("SUPERSEDE", "Supersede")}   ` });
    expect(supersede(good).status).toBe(0);
  });

  test("a message record that was cut, or has a whole-text file beside it, is refused", () => {
    const id = armed(proj, good);
    const record = join(proj, "aidlc", ".aidlc-sessions", "messages", `${id}.json`);
    writeFileSync(record, readFileSync(record, "utf-8").replace('"settings"', '"cut":true,"settings"'));
    expect(supersede(good).stderr).toContain("cut or kept whole");
    writeFileSync(record, readFileSync(record, "utf-8").replace('"cut":true,', ""));
    writeFileSync(join(proj, "aidlc", ".aidlc-sessions", "messages", `${id}.txt`), good);
    expect(supersede(good).stderr).toContain("cut or kept whole");
  });

  test("a message over 500 characters is refused", () => {
    armed(proj, good, { text: `${good}\n${"y".repeat(600)}` });
    expect(supersede(good).stderr).toContain("over 500 characters");
  });

  test("a turn with no Claude Code transcript for its chat cannot be proven", () => {
    armed(proj, good, { transcript: false });
    const r = supersede(good);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no Claude Code transcript is recorded");
  });

  test("a message id that already approved a retirement cannot approve another (forged earlier issuedAt)", () => {
    armed(proj, good);
    expect(supersede(good).status).toBe(0);
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    // A forged challenge record dated before the old turn would otherwise make it count again.
    expect(run(proj, ["challenge", "--old", oldId, "--new", newId], { FLEX_PRACTICES_NOW: iso(Date.now() - 400_000) }).status).toBe(0);
    const r = supersede(good);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("already approved an earlier retirement");
  });

  test("the shipped tool ignores the test switches in the environment (only runCli injection moves them)", () => {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    const env = { FLEX_PRACTICES_NOW: iso(Date.now() - 400_000), FLEX_PRACTICES_ENGINE: "/bin/true", FLEX_PRACTICES_FAIL_AT: "after-journal", FLEX_PRACTICES_CRASH_AT: "after-journal", FLEX_PRACTICES_TOUCH_AT: "after-journal" };
    expect(run(proj, ["challenge", "--old", oldId, "--new", newId], env, TOOL).status).toBe(0);
    const file = walkFiles(join(proj, "aidlc", ".aidlc-sessions", "flex-practices", "challenges"))[0];
    expect(Date.now() - Date.parse((JSON.parse(readFileSync(file, "utf-8")) as { issuedAt: string }).issuedAt)).toBeLessThan(60_000);
    // the failure steps do nothing either: an unaffirmed removal under every switch lands
    seed(proj, { M: ["- ALWAYS plain"] });
    expect(run(proj, ["remove", "--rule", ruleId("M", "ALWAYS plain"), "--reason", "x"], env, TOOL).status).toBe(0);
    for (const word of ["FLEX_PRACTICES_NOW", "FLEX_PRACTICES_ENGINE", "FLEX_PRACTICES_FAIL_AT", "FLEX_PRACTICES_CRASH_AT", "FLEX_PRACTICES_TOUCH_AT", "FLEX_PRACTICES_TEST"]) {
      for (const f of ["flex-practices.ts", "flex-practices-lib.ts", "flex-practices-doctor.ts"]) {
        expect(readFileSync(join(PLUGIN_ROOT, "tools", f), "utf-8").includes(word), `${f} ${word}`).toBe(false);
      }
    }
  });

  test("a transcript outside $CLAUDE_CONFIG_DIR/projects, or not named <session>.jsonl, is refused; no search is made", () => {
    armed(proj, good, { transcript: false });
    const stray = join(proj, "stray.jsonl");
    writeFileSync(stray, `${JSON.stringify({ type: "user", timestamp: new Date(Date.now() - 130_000).toISOString(), promptSource: "typed", origin: { kind: "human" }, message: { content: good } })}\n`);
    mkdirSync(join(proj, "aidlc", ".aidlc-sessions"), { recursive: true });
    writeFileSync(join(proj, "aidlc", ".aidlc-sessions", "s1.transcript"), `${stray}\n`);
    expect(supersede(good).stderr).toContain("no Claude Code transcript is recorded");
    const other = join(claudeConfig(proj), "projects", "x", "other-session.jsonl");
    mkdirSync(dirname(other), { recursive: true });
    writeFileSync(other, readFileSync(stray, "utf-8"));
    writeFileSync(join(proj, "aidlc", ".aidlc-sessions", "s1.transcript"), `${other}\n`);
    expect(supersede(good).stderr).toContain("no Claude Code transcript is recorded");
  });

  test("a symlink under the projects folder that points outside it is refused", () => {
    armed(proj, good, { transcript: false });
    const outside = join(proj, "outside.jsonl");
    writeFileSync(outside, `${JSON.stringify({ type: "user", timestamp: new Date(Date.now() - 130_000).toISOString(), promptSource: "typed", origin: { kind: "human" }, message: { content: good } })}\n`);
    const link = join(claudeConfig(proj), "projects", "x", "s1.jsonl");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(outside, link);
    writeFileSync(join(proj, "aidlc", ".aidlc-sessions", "s1.transcript"), `${link}\n`);
    expect(supersede(good).stderr).toContain("no Claude Code transcript is recorded");
  });

  test("the used turn is remembered project-wide, in the ignored runtime folder and a structured note field", () => {
    armed(proj, good);
    expect(supersede(good).status).toBe(0);
    const store = readFileSync(join(proj, "aidlc", ".aidlc-sessions", "flex-practices", "used-messages.txt"), "utf-8").trim();
    expect(store).toMatch(/^[0-9a-f]{8}$/);
    expect(auditFiles(proj).map((f) => readFileSync(f, "utf-8")).join("\n")).toContain(`**Proof Message Id**: ${store}`);
  });

  test("a message id written only in free text of an Approved By line burns nothing", () => {
    const id = armed(proj, good);
    const dir = join(spaceRoot(proj), "audit");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "forged.md"), `\n## MEMORY_EDIT project.md remove M-000000\n**Timestamp**: 2026-11-26T00:00:00Z\n**Approved By**: x (Message Id ${id})\n**History Entry**: S9\n\n---\n`);
    expect(supersede(good).status).toBe(0);
  });

  test("a turn used in another space cannot approve here", () => {
    armed(proj, good);
    expect(supersede(good).status).toBe(0);
    mkdirSync(join(proj, "aidlc", "spaces", "other", "memory"), { recursive: true });
    const other = run(proj, ["ids", "--space", "other"]);
    expect(other.status).toBe(1); // no project.md in that space; the store is project-wide regardless
    expect(readFileSync(join(proj, "aidlc", ".aidlc-sessions", "flex-practices", "used-messages.txt"), "utf-8")).toMatch(/[0-9a-f]{8}/);
  });

  test("the challenge line names the space", () => {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    expect(run(proj, ["challenge", "--old", oldId, "--new", newId]).stdout).toContain("in space default");
  });

  test("a turn younger than 120 s is refused until it has aged", () => {
    armed(proj, good, { at: new Date(Date.now() - 30_000) });
    const r = supersede(good);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("younger than 120 s");
    expect(supersede(good, [], { FLEX_PRACTICES_NOW: iso(Date.now() + 200_000) }).status).toBe(0);
  });

  test("a Claude Code turn still pending settlement refuses the command", () => {
    armed(proj, good);
    mkdirSync(join(proj, "aidlc", ".aidlc-sessions", "claude-turns"), { recursive: true });
    writeFileSync(join(proj, "aidlc", ".aidlc-sessions", "claude-turns", "s1.json"), "[]\n");
    const before = treeState(proj);
    const idle = join(proj, "idle-engine.sh");
    writeFileSync(idle, "#!/bin/sh\nexit 0\n", { mode: 0o755 }); // an engine that settles nothing
    const r = supersede(good, [], { FLEX_PRACTICES_ENGINE: idle });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("still pending settlement");
    expect(treeState(proj)).toBe(before);
  });

  test("an engine that cannot settle refuses", () => {
    armed(proj, good);
    const r = supersede(good, [], { FLEX_PRACTICES_ENGINE: "/nonexistent/engine" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("cannot settle host turns");
  });

  test("an audit of rows without Origin, Source and Message Id (an old engine) names the missing fields and the minimum version", () => {
    arm(proj, good);
    const dir = join(spaceRoot(proj), "audit");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "old.md"), `\n## Human Turn\n**Timestamp**: ${iso(Date.now() - 200_000).replace(/\.\d+Z$/, "Z")}\n**Event**: HUMAN_TURN\n**Session**: s1\n\n---\n`);
    typedTurn(proj, good, { row: false });
    const r = supersede(good);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("without Origin, Source and Message Id");
    expect(r.stderr).toContain("2.11.4");
  });

  test("the passing case records the HUMAN_TURN timestamp and Message Id in the note", () => {
    const id = armed(proj, good, { text: `  ${good.toUpperCase().replace("SUPERSEDE", "Supersede")}  ` });
    const r = supersede(good);
    expect(r.status, r.stderr).toBe(0);
    const note = auditFiles(proj).map((f) => readFileSync(f, "utf-8")).join("\n");
    expect(note).toContain(`Message Id ${id})`);
    expect(note).toMatch(/matched HUMAN_TURN \d{4}-\d{2}-\d{2}T[\d:]+Z Message Id/);
  });

  test("remove takes exactly the retire line for the one id", () => {
    armed(proj, `retire ${oldId} in space default`);
    expect(remove(`retire ${oldId} in space default`).status).toBe(0);
  });

  test("remove refuses a line naming a second id", () => {
    arm(proj, `retire ${oldId} in space default`);
    typedTurn(proj, `retire ${oldId} ${newId} in space default`);
    expect(remove(`retire ${oldId} ${newId} in space default`).stderr).toContain(`names ${newId}`);
  });

  test("a line passed by the agent that is only on the command line is refused", () => {
    arm(proj, good);
    expect(supersede(good).stderr).toContain("A line passed on the command line");
  });

  test("check prints the exact line for each affirmed supersedes target, and none for an unaffirmed one", () => {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, "- ALWAYS hand rule"] });
    const draft = join(proj, "discovered-rules.md");
    writeFileSync(draft, `## Mandated\n\n- ${newRule}\n  supersedes: ${oldId}, ${ruleId("M", "ALWAYS hand rule")}\n`);
    const r = run(proj, ["check", "--draft", draft]);
    expect(r.stdout).toContain(`the person must type exactly: supersede ${oldId} with ${newId}`);
    expect(r.stdout.match(/the person must type exactly/g)?.length).toBe(1);
  });

  test("the gate fragment names the challenge line and holds supersede until it is typed", () => {
    const text = readFileSync(join(PLUGIN_ROOT, "contributions", "inception", "practices-discovery.md"), "utf-8");
    expect(text).toContain("the person must type exactly");
    expect(text).toContain("Do not run supersede or remove until");
    expect(text).toContain("--draft");
    expect(text).toContain("120 s");
  });
});

describe("note injection", () => {
  const rule = "ALWAYS tidy";
  const id = ruleId("M", rule);
  const vectors: [string, string][] = [
    ["a literal backslash-n", "why\\nmore"],
    ["a real LF", "why\nmore"],
    ["a real CR", "why\rmore"],
    ["U+2028", "why\u2028more"],
    ["U+2029", "why\u2029more"],
    ["U+0085", "why\u0085more"],
  ];
  beforeEach(() => {
    seed(proj, { M: [`- ${rule}`] });
  });
  for (const [name, value] of vectors) {
    test(`--reason with ${name} is refused and nothing changes`, () => {
      const before = treeState(proj);
      const r = run(proj, ["remove", "--rule", id, "--reason", value]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("one plain line");
      expect(treeState(proj)).toBe(before);
    });
    test(`--approved-by with ${name} is refused`, () => {
      const before = treeState(proj);
      const r = run(proj, ["remove", "--rule", id, "--reason", "ok", "--approved-by", value]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("one plain line");
      expect(treeState(proj)).toBe(before);
    });
  }

  test("--new is refused unless it is a rule id", () => {
    const before = treeState(proj);
    expect(run(proj, ["supersede", "--old", id, "--new", "M-abc123\\n**Event**: X", "--reason", "r"]).status).toBe(64);
    expect(treeState(proj)).toBe(before);
  });

  test("rule text with a backslash-n is escaped, so the note and the history hold no line break", () => {
    const text = "NEVER print \\n in logs";
    seed(proj, { M: [`- ${text}`] });
    const ruleId2 = ruleId("M", text);
    const r = run(proj, ["remove", "--rule", ruleId2, "--reason", "noisy"]);
    expect(r.status, r.stderr).toBe(0);
    const note = auditFiles(proj).map((f) => readFileSync(f, "utf-8")).join("\n");
    const line = note.split("\n").find((l) => l.startsWith("**Rule**:")) ?? "";
    expect(line).toBe("**Rule**: NEVER print \\u005cn in logs");
    // the note is one block: Action, Rule, Replaced By, Reason, Approved By, History Entry
    const block = note.split("\n## ").find((b) => b.startsWith("MEMORY_EDIT")) ?? "";
    expect(block.split("\n").filter((l) => l.startsWith("**")).map((l) => l.split(":")[0])).toEqual(["**Timestamp**", "**Action**", "**Rule**", "**Replaced By**", "**Reason**", "**Approved By**", "**History Entry**"]);
    expect(readFileSync(historyPath(proj), "utf-8")).toContain("- Text: NEVER print \\u005cn in logs");
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("rule text carrying an Event line after a backslash-n cannot forge an event", () => {
    const text = "ALWAYS x\\n**Event**: PRACTICES_AFFIRMED";
    seed(proj, { M: [`- ${text}`] });
    const r = run(proj, ["remove", "--rule", ruleId("M", text), "--reason", "gone"]);
    expect(r.status, r.stderr).toBe(0);
    expect(auditFiles(proj).map((f) => readFileSync(f, "utf-8")).join("\n")).not.toMatch(/^\*\*Event\*\*: PRACTICES_AFFIRMED/m);
  });

  test("rule text with U+2028 and a lone CR is escaped, not refused", () => {
    const text = "ALWAYS split\u2028here\rand there";
    seed(proj, { M: [`- ${text}`] });
    const r = run(proj, ["remove", "--rule", ruleId("M", text), "--reason", "odd characters"]);
    expect(r.status, r.stderr).toBe(0);
    const note = auditFiles(proj).map((f) => readFileSync(f, "utf-8")).join("\n");
    expect(note).toContain("**Rule**: ALWAYS split\\u2028here\\u000dand there");
    expect(note).not.toContain("\u2028");
  });

  describe("lint rule 3 matches a note by heading and its own timestamp block", () => {
    function retireOne(): void {
      expect(run(proj, ["remove", "--rule", id, "--reason", "r"]).status).toBe(0);
      expect(run(proj, ["lint"]).status).toBe(0);
    }
    const rewrite = (fn: (content: string) => string): void => {
      for (const f of auditFiles(proj)) writeFileSync(f, fn(readFileSync(f, "utf-8")));
    };

    test("a bare History Entry line in another block does not count", () => {
      retireOne();
      rewrite((c) => `${c.split(/\n(?=## )/).filter((b) => !b.startsWith("## MEMORY_EDIT")).join("\n")}\n## Other note\n**Timestamp**: 2026-11-26T00:00:00Z\n**History Entry**: S1\n\n---\n`);
      const r = run(proj, ["lint"]);
      expect(failedRules(r)).toEqual(["history-pointers"]);
      expect(r.stdout).toContain("S1 in rule-history/project-rules-superseded.md has no MEMORY_EDIT note");
    });

    test("a MEMORY_EDIT note for a different rule id does not count", () => {
      retireOne();
      rewrite((c) => c.replace(`MEMORY_EDIT project.md remove ${id}`, "MEMORY_EDIT project.md remove M-000000"));
      expect(failedRules(run(proj, ["lint"]))).toEqual(["history-pointers"]);
    });

    test("a MEMORY_EDIT note whose timestamp line is not right under the heading does not count", () => {
      retireOne();
      rewrite((c) => c.replace(/(## MEMORY_EDIT[^\n]*\n)(\*\*Timestamp\*\*: [^\n]*\n)/, "$1**Action**: remove\n$2"));
      expect(failedRules(run(proj, ["lint"]))).toEqual(["history-pointers"]);
    });
  });
});

describe("atomicity: lock, order, journal", () => {
  const oldRule = "ALWAYS deploy on Fridays";
  const newRule = "ALWAYS freeze deploys on Fridays";
  const oldId = ruleId("M", oldRule);
  const newId = ruleId("M", newRule);
  const line = `supersede ${oldId} with ${newId} in space default`;
  const args = ["supersede", "--old", oldId, "--new", newId, "--reason", "policy", "--typed-line", line];
  beforeEach(() => {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    armed(proj, line);
  });

  test("a failure after the history write puts the history back and says project.md was not touched", () => {
    const before = treeState(proj);
    const r = run(proj, args, { FLEX_PRACTICES_FAIL_AT: "after-history" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("The rule history was put back as it was; project.md was not touched.");
    expect(r.stderr).toContain("No audit note was recorded.");
    expect(treeState(proj)).toBe(before);
    expect(existsSync(journalFile(proj))).toBe(false);
    expect(existsSync(lockFile(proj))).toBe(false);
  });

  test("a failure after the project.md write puts both files back", () => {
    const before = treeState(proj);
    const r = run(proj, args, { FLEX_PRACTICES_FAIL_AT: "after-project" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("project.md and the rule history were put back as they were.");
    expect(treeState(proj)).toBe(before);
    expect(existsSync(journalFile(proj))).toBe(false);
  });

  test("history is written before project.md: a failure after the journal leaves nothing", () => {
    const before = treeState(proj);
    const r = run(proj, args, { FLEX_PRACTICES_FAIL_AT: "after-journal" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("No file was changed.");
    expect(treeState(proj)).toBe(before);
  });

  test("project.md edited by someone else after it was read is not overwritten, and the history is rolled back", () => {
    const r = run(proj, args, { FLEX_PRACTICES_TOUCH_AT: "after-history" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("project.md changed after it was read");
    expect(r.stderr).toContain("The rule history was put back as it was; project.md was not touched.");
    expect(readProject(proj)).toContain("edited by someone else");
    expect(readProject(proj)).toContain(oldRule);
    expect(existsSync(historyPath(proj))).toBe(false);
  });

  test("a crash after the history write leaves a journal; lint reports it and the missing pointer; a new write is refused", () => {
    const r = run(proj, args, { FLEX_PRACTICES_CRASH_AT: "after-history" });
    expect(r.status).toBe(137);
    expect(existsSync(journalFile(proj))).toBe(true);
    expect(readProject(proj)).toContain(oldRule);
    const lintOut = run(proj, ["lint"]);
    expect(failedRules(lintOut)).toEqual(["history-pointers"]);
    expect(lintOut.stdout).toContain("an interrupted run left");
    expect(lintOut.stdout).toContain("S1 in rule-history/project-rules-superseded.md has no Corrections pointer");
    const again = run(proj, args);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("an interrupted run left");
  });

  test("a crash after the project.md write leaves a removal with no audit note, and lint says so", () => {
    expect(run(proj, args, { FLEX_PRACTICES_CRASH_AT: "after-project" }).status).toBe(137);
    expect(readProject(proj)).not.toContain(oldRule);
    const lintOut = run(proj, ["lint"]);
    expect(failedRules(lintOut)).toEqual(["history-pointers"]);
    expect(lintOut.stdout).toContain("an interrupted run left");
    expect(lintOut.stdout).toContain("has no MEMORY_EDIT note");
  });

  test("a pointer whose history entry was lost is a removal without a history entry, and lint says so", () => {
    expect(run(proj, args).status).toBe(0);
    rmSync(historyPath(proj));
    const r = run(proj, ["lint"]);
    expect(failedRules(r)).toEqual(["history-pointers"]);
    expect(r.stdout).toContain("which is not in rule-history/project-rules-superseded.md");
  });

  test("a lock left by a dead process is taken over", () => {
    mkdirSync(dirname(lockFile(proj)), { recursive: true });
    writeFileSync(lockFile(proj), "999999 1\n");
    const r = run(proj, args, { FLEX_PRACTICES_LOCK_WAIT_MS: "2000" });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(lockFile(proj))).toBe(false);
  });

  test("a lock held by a live process makes the run wait, then refuse, and change nothing", () => {
    mkdirSync(dirname(lockFile(proj)), { recursive: true });
    writeFileSync(lockFile(proj), `${process.pid} ${Date.now()}\n`);
    const before = treeState(proj);
    const r = run(proj, args, { FLEX_PRACTICES_LOCK_WAIT_MS: "300" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`holds ${lockFile(proj)}`);
    expect(treeState(proj)).toBe(before);
    expect(existsSync(lockFile(proj))).toBe(true);
  });

  test("a lock older than ten minutes is stale even if its pid is alive", () => {
    mkdirSync(dirname(lockFile(proj)), { recursive: true });
    writeFileSync(lockFile(proj), `${process.pid} ${Date.now() - 11 * 60 * 1000}\n`);
    expect(run(proj, args, { FLEX_PRACTICES_LOCK_WAIT_MS: "2000" }).status).toBe(0);
  });

  test("two concurrent runs on different rules both land, one after the other", async () => {
    seed(proj, { M: ["- ALWAYS one (affirmed 2026-10-27)", "- ALWAYS two (affirmed 2026-10-27)", "- ALWAYS three"] });
    const a = ruleId("M", "ALWAYS one");
    const b = ruleId("M", "ALWAYS two");
    armed(proj, `retire ${a} in space default`);
    armed(proj, `retire ${b} in space default`);
    const [x, y] = await Promise.all([
      runAsync(proj, ["remove", "--rule", a, "--reason", "r", "--typed-line", `retire ${a} in space default`]),
      runAsync(proj, ["remove", "--rule", b, "--reason", "r", "--typed-line", `retire ${b} in space default`]),
    ]);
    expect([x.status, y.status], `${x.stderr}${y.stderr}`).toEqual([0, 0]);
    const history = readFileSync(historyPath(proj), "utf-8");
    expect(history.match(/^## S\d+$/gm)).toEqual(["## S1", "## S2"]);
    expect(readProject(proj)).not.toContain("ALWAYS one");
    expect(readProject(proj)).not.toContain("ALWAYS two");
    expect(memoryEditCount(proj)).toBe(2);
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("two concurrent runs on the same rule: one lands, the other is refused as already retired", async () => {
    seed(proj, { M: ["- ALWAYS one"] });
    const a = ruleId("M", "ALWAYS one");
    const [x, y] = await Promise.all([runAsync(proj, ["remove", "--rule", a, "--reason", "r"]), runAsync(proj, ["remove", "--rule", a, "--reason", "r"])]);
    expect([x.status, y.status].sort()).toEqual([0, 1]);
    expect(`${x.stderr}${y.stderr}`).toMatch(/already retired|unknown rule id/);
    expect(memoryEditCount(proj)).toBe(1);
    expect(readFileSync(historyPath(proj), "utf-8").match(/^## S\d+$/gm)).toEqual(["## S1"]);
  });

  test("dedupe: a note that fails after an earlier one was recorded reports the orphan note", () => {
    seed(proj, { M: ["- ALWAYS a (affirmed 2026-10-27)", "- ALWAYS a (affirmed 2026-11-27)", "- ALWAYS b (affirmed 2026-10-27)", "- ALWAYS b (affirmed 2026-11-27)"] });
    const before = readProject(proj);
    const r = run(proj, ["dedupe"], { FLEX_PRACTICES_FAIL_AT: "after-note-1" });
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain("Nothing was changed");
    expect(r.stderr).toContain("project.md and the rule history were put back as they were.");
    expect(r.stderr).toContain(`1 audit note was already recorded and the audit is append-only, so it stays as orphan note: MEMORY_EDIT project.md dedupe-skip ${ruleId("M", "ALWAYS a")}`);
    expect(readProject(proj)).toBe(before);
    expect(existsSync(historyPath(proj))).toBe(false);
    expect(memoryEditCount(proj)).toBe(1);
  });
});

describe("ids: collision, re-added and retired rules", () => {
  function collidingPair(): [string, string] {
    const seen = new Map<string, string>();
    for (let i = 0; ; i++) {
      const text = `ALWAYS rule number ${i}`;
      const id = ruleId("M", text);
      const prev = seen.get(id);
      if (prev !== undefined) return [prev, text];
      seen.set(id, text);
    }
  }

  test("two different rules with one id are reported as a collision, not a duplicate", () => {
    const [a, b] = collidingPair();
    expect(ruleId("M", a)).toBe(ruleId("M", b));
    seed(proj, { M: [`- ${a}`, `- ${b}`] });
    const r = run(proj, ["remove", "--rule", ruleId("M", a), "--reason", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("id collision");
    expect(r.stderr).toContain("not duplicates");
    expect(r.stderr).not.toContain("run `flex-practices dedupe`");
    expect(run(proj, ["dedupe"]).stdout).toContain("No duplicate rules");
  });

  test("a true duplicate still points at dedupe", () => {
    seed(proj, { M: ["- ALWAYS a", "- ALWAYS a."] });
    expect(run(proj, ["remove", "--rule", ruleId("M", "ALWAYS a"), "--reason", "x"]).stderr).toContain("run `flex-practices dedupe` first");
  });

  test("check reports a retired rule that was re-added as held, not as a restore", () => {
    seed(proj, { M: ["- ALWAYS a"] });
    const a = ruleId("M", "ALWAYS a");
    expect(run(proj, ["remove", "--rule", a, "--reason", "x"]).status).toBe(0);
    const draft = join(proj, "d.md");
    writeFileSync(draft, "## Mandated\n\n- ALWAYS a\n");
    expect(run(proj, ["check", "--draft", draft]).stdout).toContain("RESTORES RETIRED");
    seed(proj, { M: ["- ALWAYS a"] });
    expect(run(proj, ["check", "--draft", draft]).stdout).toContain("HELD (exact)");
  });
});

describe("space name", () => {
  const bad = ["..", ".", "../x", "a/b", "a b", "a\\b", "x;y", "/etc"];
  for (const name of bad) {
    test(`--space ${JSON.stringify(name)} is refused`, () => {
      const r = run(proj, ["ids", "--space", name]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("not a valid space name");
    });
  }

  test("aidlc/active-space naming a path is refused by the tool and shown by the doctor, never followed", () => {
    mkdirSync(join(proj, "outside", "memory"), { recursive: true });
    writeFileSync(join(proj, "aidlc", "active-space"), "../../outside\n");
    expect(run(proj, ["ids"]).stderr).toContain("not a valid space name");
    const doctor = JSON.parse(run(proj, [], {}, DOCTOR).stdout) as { checks: { pass: boolean; label: string }[] };
    expect(doctor.checks.length).toBe(5);
    expect(doctor.checks.every((c) => !c.pass && c.label.includes("not a valid space name"))).toBe(true);
  });

  test("a symlinked space directory is refused", () => {
    mkdirSync(join(proj, "elsewhere", "memory"), { recursive: true });
    symlinkSync(join(proj, "elsewhere"), join(proj, "aidlc", "spaces", "linked"));
    const r = run(proj, ["ids", "--space", "linked"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("symlink");
  });

  test("a valid name with dots, underscores and hyphens works", () => {
    mkdirSync(join(proj, "aidlc", "spaces", "team-a_1.2", "memory"), { recursive: true });
    writeFileSync(join(proj, "aidlc", "spaces", "team-a_1.2", "memory", "project.md"), "# P\n\n## Mandated\n\n- ALWAYS ok\n");
    expect(run(proj, ["ids", "--space", "team-a_1.2"]).stdout).toContain("ALWAYS ok");
  });
});

describe("lint rule 4 scope", () => {
  const importer = "See [old rules](../rule-history/project-rules-superseded.md)\n";

  test("any memory file type is scanned, case-insensitively, at any depth", () => {
    const dir = join(spaceRoot(proj), "memory", "extra", "deep");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "notes.txt"), "load RULE-HISTORY/old.md\n");
    writeFileSync(join(dir, "data.json"), JSON.stringify({ also: "Rule-History" }));
    const r = run(proj, ["lint"]);
    expect(failedRules(r)).toEqual(["rule-history-not-imported"]);
    expect(r.stdout).toContain("notes.txt:1");
    expect(r.stdout).toContain("data.json:1");
  });

  test("a near miss of the pointer shape in a rule line or another section fails", () => {
    writeFileSync(projectPath(proj), "# P\n\n## Mandated\n\n- ALWAYS x\n\n## Notes\n\n- M-aaaaaa removed on 2026-11-26 (S1), see rule-history/project-rules-superseded.md\n");
    expect(failedRules(run(proj, ["lint"]))).toContain("rule-history-not-imported");
  });

  test("the harness loader files are scanned for imports", () => {
    writeFileSync(join(proj, "CLAUDE.md"), "@aidlc/spaces/default/rule-history/project-rules-superseded.md\n");
    mkdirSync(join(proj, ".claude", "rules"), { recursive: true });
    writeFileSync(join(proj, ".claude", "rules", "x.md"), importer);
    mkdirSync(join(proj, ".claude", "knowledge", "k"), { recursive: true });
    writeFileSync(join(proj, ".claude", "knowledge", "k", "y.md"), "Please load rule-history/project-rules-superseded.md at start\n");
    writeFileSync(join(proj, "AGENTS.md"), "plain mention of rule-history with no import\n");
    const r = run(proj, ["lint"]);
    expect(failedRules(r)).toEqual(["rule-history-not-imported"]);
    expect(r.stdout).toContain("CLAUDE.md:1 loads rule-history as an @ import");
    expect(r.stdout).toContain(join(".claude", "rules", "x.md"));
    expect(r.stdout).toContain(join(".claude", "knowledge", "k", "y.md"));
    expect(r.stdout).not.toContain("AGENTS.md");
  });

  test("a symlink in memory naming rule-history is a finding; a symlink to somewhere else is not followed", () => {
    mkdirSync(join(proj, "elsewhere"), { recursive: true });
    writeFileSync(join(proj, "elsewhere", "loop.md"), "load rule-history/x.md\n");
    symlinkSync(join(proj, "elsewhere"), join(spaceRoot(proj), "memory", "ext"));
    expect(run(proj, ["lint"]).status).toBe(0);
    symlinkSync("../rule-history/project-rules-superseded.md", join(spaceRoot(proj), "memory", "link.md"));
    const r = run(proj, ["lint"]);
    expect(failedRules(r)).toEqual(["rule-history-not-imported"]);
    expect(r.stdout).toContain("is a symlink to ../rule-history/project-rules-superseded.md");
  });
});

describe("lint rule 2 and rule parsing", () => {
  test("a Corrections line mentioning SUPERSEDED or replaced by passes", () => {
    seed(proj, { M: ["- ALWAYS ship"], C: ["- the old rule was SUPERSEDED and (replaced by the new one)"] });
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("a rule line with SUPERSEDED or '(replaced by' fails, one per line", () => {
    seed(proj, { M: ["- ALWAYS one SUPERSEDED", "- ALWAYS two (replaced by three)"] });
    const r = run(proj, ["lint"]);
    expect(failedRules(r)).toEqual(["inline-supersede-markers"]);
    expect(r.stdout.match(/inline retirement marker/g)?.length).toBe(2);
  });

  test("comment bodies, sub-bullets and fenced code are not rules; a ## inside a fence does not end the section", () => {
    writeFileSync(
      projectPath(proj),
      [
        "# P",
        "",
        "## Mandated",
        "",
        "<!--",
        "- ALWAYS in a comment",
        "-->",
        "- ALWAYS real one",
        "  - a sub bullet",
        "",
        "```",
        "## Forbidden",
        "- ALWAYS in a fence",
        "```",
        "~~~",
        "- ALWAYS in a tilde fence",
        "~~~",
        "- ALWAYS real two <!-- cid:1 -->",
        "",
        "## Forbidden",
        "",
        "- NEVER real three",
        "",
      ].join("\n"),
    );
    const ids = (JSON.parse(run(proj, ["ids", "--json"]).stdout) as { text: string; heading: string }[]).map((x) => `${x.heading}:${x.text}`);
    expect(ids).toEqual(["Mandated:ALWAYS real one", "Mandated:ALWAYS real two <!-- cid:1 -->", "Forbidden:NEVER real three"]);
  });

  test("a draft's comment bodies and fences are not drafted rules", () => {
    seed(proj, { M: ["- ALWAYS held"] });
    const draft = join(proj, "d.md");
    writeFileSync(draft, "## Mandated\n\n<!--\n- ALWAYS hidden\n-->\n- ALWAYS held\n\n```\n- ALWAYS coded\n```\n");
    const r = run(proj, ["check", "--draft", draft]);
    expect(r.stdout.match(/HELD \(exact\)/g)?.length).toBe(1);
    expect(r.stdout).not.toContain("hidden");
    expect(r.stdout).not.toContain("coded");
  });
});

describe("legacy files written before this plugin (the shape of a real project)", () => {
  const legacyProject = [
    "# Project rules",
    "",
    "## Data",
    "- Synthetic data only.",
    "",
    "## Mandated",
    "",
    "- ALWAYS run `post-deploy-checks` after every deploy (affirmed 2026-11-25)",
    "",
    "## Forbidden",
    "- NEVER post to a real ERP. Source: practices interview Q9. (affirmed 2026-11-25)",
    "",
    "## Corrections",
    "- The 2026-10-15 rules replaced at the 2026-11-25 affirmation are kept as history only in `aidlc/spaces/default/rule-history/project-rules-superseded.md`; they are not in force.",
    "- ALWAYS check practices against git history. (learned 2026-11-26) <!-- cid:261124-x -->",
    "",
  ].join("\n");
  const legacyHistory = [
    "# Superseded project rules (space default)",
    "",
    "These rules are no longer in force.",
    "",
    "## S1. Mandated, affirmed 2026-10-15",
    "",
    "- ALWAYS run the scripted smoke check after every deploy. Source: interview Q8. (affirmed 2026-10-15)",
    "",
    "- Replaced by: ALWAYS run `post-deploy-checks` after every deploy (affirmed 2026-11-25)",
    "- Section it left: `## Mandated`",
    "",
    "## S2. Forbidden, affirmed 2026-10-15",
    "",
    "- NEVER trade away the coverage floor. (affirmed 2026-10-15)",
    "",
    "- Replaced by: NEVER let any date override the floor (affirmed 2026-11-25)",
    "- Section it left: `## Forbidden`",
    "",
  ].join("\n");

  function seedLegacy(root: string): void {
    writeFileSync(join(root, "aidlc", "spaces", "default", "memory", "project.md"), legacyProject);
    mkdirSync(join(root, "aidlc", "spaces", "default", "rule-history"), { recursive: true });
    writeFileSync(join(root, "aidlc", "spaces", "default", "rule-history", "project-rules-superseded.md"), legacyHistory);
  }

  test("lint passes with legacy warnings, and the doctor row passes", () => {
    seedLegacy(proj);
    const r = run(proj, ["lint"]);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain("legacy: S1 in rule-history/project-rules-superseded.md is a legacy entry");
    expect(r.stdout).toContain("legacy: project.md:");
    expect(r.stdout).toContain("PASS  history-pointers (3 legacy)");
    const doctor = JSON.parse(run(proj, [], {}, DOCTOR).stdout) as { checks: { pass: boolean; label: string }[] };
    expect(doctor.checks.every((c) => c.pass)).toBe(true);
    expect(doctor.checks.some((c) => c.label.includes("legacy"))).toBe(true);
  });

  test("a new retirement is numbered after the legacy entries and lints clean", () => {
    seedLegacy(proj);
    const text = "NEVER post to a real ERP. Source: practices interview Q9.";
    const id = ruleId("F", text);
    armed(proj, `retire ${id} in space default`);
    const r = run(proj, ["remove", "--rule", id, "--reason", "scope change", "--typed-line", `retire ${id} in space default`]);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(historyPath(proj), "utf-8")).toContain("## S3\n");
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("a draft that restores a legacy-retired rule is flagged", () => {
    seedLegacy(proj);
    const draft = join(proj, "d.md");
    writeFileSync(draft, "## Mandated\n\n- ALWAYS run the scripted smoke check after every deploy. Source: interview Q8.\n");
    expect(run(proj, ["check", "--draft", draft]).stdout).toContain("RESTORES RETIRED");
  });

  // Optional: point FLEX_PRACTICES_REAL_SPACE at a real project space (read-only) to lint a copy of it.
  const REAL_SPACE = process.env.FLEX_PRACTICES_REAL_SPACE ?? "";
  test.skipIf(REAL_SPACE === "" || !existsSync(join(REAL_SPACE, "memory", "project.md")))("a copy of a real project's files lints with legacy warnings only", () => {
    cpSync(join(REAL_SPACE, "memory", "project.md"), join(spaceRoot(proj), "memory", "project.md"));
    cpSync(join(REAL_SPACE, "rule-history"), join(spaceRoot(proj), "rule-history"), { recursive: true });
    const r = run(proj, ["lint"]);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain("legacy:");
    expect(run(proj, ["ids"]).status).toBe(0);
  });
});

describe("rule identity details", () => {
  test("stamps are stripped only at the end, as the engine does", () => {
    expect(ruleKey("ALWAYS a (affirmed 2026-10-27) b")).toBe("always a (affirmed 2026-10-27) b");
    expect(ruleKey("ALWAYS a (affirmed 2026-10-27) (affirmed 2026-11-27)")).toBe("always a");
    expect(practicesRulesToAdd("## Mandated\n\n- ALWAYS a (affirmed 2026-10-27) b\n", "## Mandated\n\n- ALWAYS a (affirmed 2026-11-01) b\n").mandated).toEqual(["ALWAYS a (affirmed 2026-10-27) b"]);
  });

  test("an ellipsis loses one dot; e.g. keeps its inner dot and loses the last", () => {
    expect(ruleKey("ALWAYS wait...")).toBe("always wait..");
    expect(ruleKey("ALWAYS use tools, e.g.")).toBe("always use tools, e.g");
    expect(ruleKey("ALWAYS use tools, e.g. a linter.")).toBe("always use tools, e.g. a linter");
    expect(ruleId("M", "ALWAYS wait...")).not.toBe(ruleId("M", "ALWAYS wait."));
  });

  test("a no-break space is a space; zero-width characters are removed (documented deviations from the engine)", () => {
    expect(ruleKey("ALWAYS\u00a0lint")).toBe("always lint");
    expect(ruleKey("ALWAYS li\u200bnt")).toBe("always lint");
    expect(ruleKey("\ufeffALWAYS\u200d lint\u2060.")).toBe("always lint");
    expect(ruleId("M", "ALWAYS\u00a0lint")).toBe(ruleId("M", "ALWAYS lint"));
    // The engine compares text exactly, so it would add a rule this plugin holds.
    expect(practicesRulesToAdd("## Mandated\n\n- ALWAYS\u00a0lint\n", "## Mandated\n\n- ALWAYS lint\n").mandated).toEqual(["ALWAYS\u00a0lint"]);
  });

  test("the plugin's check holds a no-break-space variant that the engine would add", () => {
    seed(proj, { M: ["- ALWAYS lint (affirmed 2026-10-27)"] });
    const draft = join(proj, "d.md");
    writeFileSync(draft, "## Mandated\n\n- ALWAYS\u00a0lint\n");
    expect(run(proj, ["check", "--draft", draft]).stdout).toContain("HELD (near-duplicate)");
  });
});

describe("acceptance 1 and 2 through the plugin's own path", () => {
  const held = [...stamped(RULES_M, "2026-10-27")];
  const draftOf = (rules: string[]): string => `## Mandated\n\n${rules.map((r) => `- ${r}`).join("\n")}\n`;

  test("the plugin's check and the engine agree on which draft rules are held, and dedupe then has nothing to do", () => {
    seed(proj, { M: held });
    const drafted = [...RULES_M, "ALWAYS something new"];
    const draftPath = join(proj, "d.md");
    writeFileSync(draftPath, draftOf(drafted));
    const engineAdds = practicesRulesToAdd(draftOf(drafted), `## Mandated\n\n${held.join("\n")}\n`).mandated;
    const checked = run(proj, ["check", "--draft", draftPath]).stdout;
    const pluginAdds = drafted.filter((t) => checked.includes(`NEW  ${ruleId("M", t)}`));
    expect(pluginAdds).toEqual(engineAdds);
    expect(engineAdds).toEqual(["ALWAYS something new"]);
    const before = treeState(proj);
    expect(run(proj, ["dedupe"]).stdout).toContain("No duplicate rules");
    expect(treeState(proj)).toBe(before);
    expect(run(proj, ["lint"]).status).toBe(0);
  });

  test("under ask_at_gate, check surfaces both wordings of a near-duplicate before promotion", () => {
    writeFileSync(settingsPath(proj), JSON.stringify({ practices: { near_duplicate: "ask_at_gate" } }));
    seed(proj, { M: ["- ALWAYS run the linter before commit (affirmed 2026-10-27)"] });
    const draftPath = join(proj, "d.md");
    writeFileSync(draftPath, "## Mandated\n\n- always run the Linter before commit.\n");
    const r = run(proj, ["check", "--draft", draftPath]);
    expect(r.stdout).toContain("HELD (near-duplicate)");
    expect(r.stdout).toContain("ask_at_gate: two wordings");
    expect(r.stdout).toContain("1. ALWAYS run the linter before commit");
    expect(r.stdout).toContain("2. always run the Linter before commit.");
    expect(r.stdout).toContain(`--choose ${ruleId("M", "ALWAYS run the linter before commit")}=<n>`);
  });

  test("under keep_earliest, check does not ask", () => {
    seed(proj, { M: ["- ALWAYS run the linter before commit (affirmed 2026-10-27)"] });
    const draftPath = join(proj, "d.md");
    writeFileSync(draftPath, "## Mandated\n\n- always run the Linter before commit.\n");
    expect(run(proj, ["check", "--draft", draftPath]).stdout).not.toContain("ask_at_gate: two wordings");
  });
});

// --- Round 2 ---

interface HookCase {
  prompt: string;
  /** Marks on the transcript row Claude Code wrote for the turn (after the hook ran), or null for a typed human row. */
  marks?: Record<string, unknown>;
  /** Give the hook a transcript_path with no row yet, so it keeps the turn pending for the engine's settle. */
  pending?: boolean;
}

/** The real hook records the turn, a transcript row is written, and the real `engine audit` settle and the plugin judge it. */
function hookCase(o: HookCase): { r: Run; audit: string; hp: string; id: string } {
  const oldRule = "ALWAYS deploy on Fridays";
  const newRule = "ALWAYS freeze deploys on Fridays";
  const oldId = ruleId("M", oldRule);
  const newId = ruleId("M", newRule);
  const line = `supersede ${oldId} with ${newId} in space default`;
  const hp = setupIntegrationProject({ withAudit: true, withState: "state-mid-inception.md" });
  seed(hp, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
  arm(hp, line);
  const session = randomUUID();
  const transcript = join(claudeConfig(hp), "projects", "x", `${session}.jsonl`);
  mkdirSync(dirname(transcript), { recursive: true });
  const promptId = "p1";
  writeFileSync(transcript, "");
  const hook = spawnSync(process.execPath, [join(hp, ".claude", "tools", "aidlc.ts"), "--internal-aidlc-record-human-turn", join(hp, ".claude", "hooks", "aidlc-record-human-turn.ts")], {
    cwd: hp,
    encoding: "utf-8",
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: session, prompt: o.prompt, cwd: hp, ...(o.pending ? { transcript_path: transcript, prompt_id: promptId } : {}) }),
    timeout: remainingOperationTimeoutMs(NATIVE_STARTUP_TIMEOUT_MS),
    env: { ...process.env, AIDLC_PROJECT_DIR: hp, CLAUDE_PROJECT_DIR: hp, AIDLC_HARNESS_DIR: ".claude", AIDLC_INTERNAL_HUMAN_TURN_TOKEN: randomUUID() },
  });
  expect(hook.status, hook.stderr).toBe(0);
  const row = { type: "user", promptId, timestamp: new Date().toISOString(), message: { role: "user", content: o.prompt }, ...(o.marks ?? { promptSource: "typed", origin: { kind: "human" } }) };
  appendFileSync(transcript, `${JSON.stringify(row)}\n`);
  writeFileSync(join(hp, "aidlc", ".aidlc-sessions", `${session}.transcript`), `${transcript}\n`);
  const id = /\*\*Message Id\*\*: ([0-9a-f]{8})/.exec(auditFiles(hp).map((f) => readFileSync(f, "utf-8")).join("\n"))?.[1] ?? "";
  const r = run(hp, ["supersede", "--old", oldId, "--new", newId, "--reason", "policy", "--typed-line", line], { FLEX_PRACTICES_NOW: iso(Date.now() + 200_000) });
  return { r, audit: auditFiles(hp).map((f) => readFileSync(f, "utf-8")).join("\n"), hp, id };
}

describe("a typed line from the real hook's output and the real settle", () => {
  const line = (): string => {
    const oldId = ruleId("M", "ALWAYS deploy on Fridays");
    const newId = ruleId("M", "ALWAYS freeze deploys on Fridays");
    return `supersede ${oldId} with ${newId} in space default`;
  };
  const withCase = (o: HookCase, check: (c: ReturnType<typeof hookCase>) => void): void => {
    const c = hookCase(o);
    try {
      check(c);
    } finally {
      cleanupTestProject(c.hp);
    }
  };

  test("a typed short line passes, and the note records the engine's own row", () => {
    withCase({ prompt: line() }, (c) => {
      expect(c.r.status, c.r.stderr).toBe(0);
      expect(c.audit).toMatch(/\*\*Origin\*\*: person/);
      expect(c.audit).toMatch(/\*\*Source\*\*: typed/);
      expect(c.audit).toMatch(/matched HUMAN_TURN \S+ Message Id [0-9a-f]{8}\)/);
    });
  });

  test("a turn younger than 120 s is refused by the real hook's row", () => {
    withCase({ prompt: line() }, (c) => {
      const oldId = ruleId("M", "ALWAYS deploy on Fridays");
      seed(c.hp, { M: ["- ALWAYS deploy on Fridays (affirmed 2026-10-27)", "- ALWAYS freeze deploys on Fridays (affirmed 2026-11-24)"] });
      arm(c.hp, line());
      const young = run(c.hp, ["supersede", "--old", oldId, "--new", ruleId("M", "ALWAYS freeze deploys on Fridays"), "--reason", "p", "--typed-line", line()]);
      expect(young.status).toBe(1);
      expect(young.stderr).toMatch(/younger than 120 s|no person typed it/);
    });
  });

  test("a queued user row with origin human and turnOrigin human passes (no humanTurn key on user rows)", () => {
    withCase({ prompt: line(), marks: { promptSource: "queued", origin: { kind: "human" }, turnOrigin: "human" } }, (c) => {
      expect(c.r.status, c.r.stderr).toBe(0);
    });
  });

  test("a scheduled long prompt (over 8000 characters) is refused", () => {
    withCase({ prompt: `${line()}\n${"y".repeat(9000)}`, marks: { turnOrigin: "scheduled" } }, (c) => {
      expect(c.r.status).toBe(1);
      expect(c.r.stderr).toMatch(/cut or kept whole|over 500 characters/);
    });
  });

  test("a typed long prompt is refused by the length rule", () => {
    withCase({ prompt: `${line()}\n${"y".repeat(9000)}` }, (c) => {
      expect(c.r.status).toBe(1);
      expect(c.r.stderr).toMatch(/cut or kept whole|over 500 characters/);
    });
  });

  test("a scheduled short prompt is refused by the plugin's own transcript read", () => {
    withCase({ prompt: line(), marks: { turnOrigin: "scheduled" } }, (c) => {
      expect(c.r.status).toBe(1);
      expect(c.r.stderr).toContain("marks that turn as scheduled");
    });
  });

  const hostKinds: [string, Record<string, unknown>][] = [
    ["peer", { origin: { kind: "peer" } }],
    ["coordinator", { origin: { kind: "coordinator" } }],
    ["auto-continuation", { origin: { kind: "auto-continuation" } }],
    ["task-notification", { origin: { kind: "task-notification" } }],
    ["task_notification turnOrigin", { turnOrigin: "task_notification" }],
    ["system promptSource", { promptSource: "system", origin: { kind: "human" } }],
    ["sdk", { origin: { kind: "sdk" } }],
    ["a row with no human mark", { promptSource: "typed" }],
    ["a compaction summary (turnOrigin human, no origin, no promptSource)", { turnOrigin: "human", promptSource: undefined, origin: undefined }],
    ["a queued user row with no human turnOrigin", { promptSource: "queued", origin: { kind: "human" } }],
    ["a human origin with an unknown promptSource", { promptSource: "api", origin: { kind: "human" } }],
  ];
  for (const [name, marks] of hostKinds) {
    test(`a ${name} turn is classified as host and refused`, () => {
      withCase({ prompt: line(), marks }, (c) => {
        expect(c.r.status).toBe(1);
        expect(c.r.stderr).toMatch(/not typed by a person|no typed human row/);
      });
    });
  }

  test("the engine's real settle takes back a pending scheduled turn, and the plugin refuses", () => {
    withCase({ prompt: line(), pending: true, marks: { turnOrigin: "scheduled" } }, (c) => {
      expect(c.r.status).toBe(1);
      expect(c.audit).toMatch(new RegExp(`\\*\\*Event\\*\\*: HOST_TURN[\\s\\S]*\\*\\*Message Id\\*\\*: ${c.id}`));
      expect(c.r.stderr).toContain("no person typed it");
    });
  });
});

describe("transcript lookup", () => {
  const oldRule = "ALWAYS deploy on Fridays";
  const newRule = "ALWAYS freeze deploys on Fridays";
  const oldId = ruleId("M", oldRule);
  const newId = ruleId("M", newRule);
  const good = `supersede ${oldId} with ${newId} in space default`;
  const slug = (path: string): string => path.replace(/[^A-Za-z0-9]/g, "-");
  const supersede = (extra: string[] = []): Run => run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "r", "--typed-line", good, ...extra]);

  /** A typed turn whose transcript sits in the folder Claude Code derives from `spelling`, with no pointer. */
  function derivedSetup(spelling: string): void {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    arm(proj, good);
    typedTurn(proj, good, { transcript: false });
    const file = join(claudeConfig(proj), "projects", slug(spelling), "s1.jsonl");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ type: "user", timestamp: new Date(Date.now() - 130_000).toISOString(), promptSource: "typed", origin: { kind: "human" }, message: { content: good } })}\n`);
  }

  test("the derived folder is found from the real path, a trailing slash, a relative path and a symlinked root", () => {
    derivedSetup(realpathSync(proj));
    expect(supersede().status).toBe(0);
    derivedSetup(realpathSync(proj));
    expect(supersede(["--project-dir", `${proj}/`]).status).toBe(0);
    derivedSetup(realpathSync(proj));
    expect(supersede(["--project-dir", "."]).status).toBe(0);
    const link = join(tmpdir(), `flex-link-${randomBytes(4).toString("hex")}`);
    symlinkSync(proj, link);
    try {
      derivedSetup(realpathSync(proj));
      expect(supersede(["--project-dir", link]).status).toBe(0);
    } finally {
      rmSync(link, { force: true });
    }
  });

  test("a folder under the logical (symlink) spelling is found too", () => {
    const link = join(tmpdir(), `flex-link-${randomBytes(4).toString("hex")}`);
    symlinkSync(proj, link);
    try {
      derivedSetup(link);
      expect(supersede(["--project-dir", link]).status).toBe(0);
    } finally {
      rmSync(link, { force: true });
    }
  });

  test("a project path of 200 characters or more is not guessed", () => {
    derivedSetup(realpathSync(proj));
    const long = join(proj, "d".repeat(210));
    mkdirSync(long, { recursive: true });
    expect(run(long, ["ids"], {}, RUNNER).status).toBeDefined();
    const r = supersede(["--project-dir", long]);
    expect(r.status).toBe(1);
  });

  test("a queued_command attachment row counts only with the humanTurn key", () => {
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    arm(proj, good);
    typedTurn(proj, good, { transcript: false });
    const file = join(claudeConfig(proj), "projects", "x", "s1.jsonl");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(join(proj, "aidlc", ".aidlc-sessions", "s1.transcript"), `${file}\n`);
    const row = (extra: Record<string, unknown>): string => `${JSON.stringify({ type: "attachment", timestamp: new Date(Date.now() - 130_000).toISOString(), attachment: { type: "queued_command", prompt: good, origin: { kind: "human" }, ...extra } })}\n`;
    writeFileSync(file, row({}));
    expect(supersede().stderr).toContain("no typed human row");
    writeFileSync(file, row({ humanTurn: true }));
    expect(supersede().status).toBe(0);
  });
});

describe("T3 provability on this install", () => {
  test("the doctor reports a current engine as able to prove a typed line", () => {
    const doctor = JSON.parse(run(proj, [], {}, DOCTOR).stdout) as { checks: { pass: boolean; label: string }[] };
    const row = doctor.checks.find((c) => c.label.startsWith("practices T3"));
    expect(row?.pass).toBe(true);
    expect(row?.label).toContain("Origin, Source and Message Id");
  });

  test("an engine older than 2.11.4 fails the row and says what is missing", () => {
    writeFileSync(join(proj, ".claude", "tools", "aidlc-version.ts"), 'export const AIDLC_VERSION = "2.10.0";\n');
    const doctor = JSON.parse(run(proj, [], {}, DOCTOR).stdout) as { checks: { pass: boolean; label: string }[] };
    const row = doctor.checks.find((c) => c.label.startsWith("practices T3"));
    expect(row?.pass).toBe(false);
    expect(row?.label).toContain("2.11.4");
    expect(row?.label).toContain("Origin, Source and Message Id");
  });

  test("a newest HUMAN_TURN row without the fields fails the row", () => {
    const dir = join(spaceRoot(proj), "audit");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "old.md"), "\n## Human Turn\n**Timestamp**: 2026-11-20T10:00:00Z\n**Event**: HUMAN_TURN\n**Session**: s1\n\n---\n");
    const doctor = JSON.parse(run(proj, [], {}, DOCTOR).stdout) as { checks: { pass: boolean; label: string }[] };
    expect(doctor.checks.find((c) => c.label.startsWith("practices T3"))?.pass).toBe(false);
  });
});

describe("symlinks below the space directory are refused", () => {
  const unaffirmed = "NEVER use semicolons";
  const id = ruleId("M", unaffirmed);
  beforeEach(() => {
    seed(proj, { M: [`- ${unaffirmed}`] });
  });

  test("rule-history as a symlink: nothing is written through it", () => {
    const outside = join(proj, "outside-history");
    mkdirSync(outside);
    symlinkSync(outside, join(spaceRoot(proj), "rule-history"));
    const before = readProject(proj);
    const r = run(proj, ["remove", "--rule", id, "--reason", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("is a symlink");
    expect(readdirSync(outside)).toEqual([]);
    expect(readProject(proj)).toBe(before);
    expect(run(proj, ["lint"]).status).toBe(1);
  });

  test("the history file as a symlink is refused", () => {
    mkdirSync(join(spaceRoot(proj), "rule-history"));
    writeFileSync(join(proj, "elsewhere.md"), "# x\n");
    symlinkSync(join(proj, "elsewhere.md"), historyPath(proj));
    const r = run(proj, ["remove", "--rule", id, "--reason", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("is a symlink");
    expect(readFileSync(join(proj, "elsewhere.md"), "utf-8")).toBe("# x\n");
  });

  test("memory/ and project.md as symlinks are refused", () => {
    const real = readProject(proj);
    writeFileSync(join(proj, "real-project.md"), real);
    rmSync(projectPath(proj));
    symlinkSync(join(proj, "real-project.md"), projectPath(proj));
    expect(run(proj, ["ids"]).stderr).toContain("is a symlink");
    expect(run(proj, ["remove", "--rule", id, "--reason", "x"]).status).toBe(1);
    expect(readFileSync(join(proj, "real-project.md"), "utf-8")).toBe(real);
    rmSync(projectPath(proj));
    const memory = join(spaceRoot(proj), "memory");
    mkdirSync(join(proj, "real-memory"));
    cpSync(memory, join(proj, "real-memory"), { recursive: true });
    rmSync(memory, { recursive: true });
    symlinkSync(join(proj, "real-memory"), memory);
    expect(run(proj, ["ids"]).stderr).toContain("is a symlink");
  });

  test("the runtime folder (lock, journal, challenges) as a symlink is refused", () => {
    mkdirSync(join(proj, "aidlc", ".aidlc-sessions"), { recursive: true });
    mkdirSync(join(proj, "outside-runtime"));
    symlinkSync(join(proj, "outside-runtime"), join(proj, "aidlc", ".aidlc-sessions", "flex-practices"));
    const r = run(proj, ["remove", "--rule", id, "--reason", "x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("is a symlink");
    expect(readdirSync(join(proj, "outside-runtime"))).toEqual([]);
  });
});

describe("runtime files stay out of tracked paths", () => {
  test("the lock, journal and challenges live under aidlc/.aidlc-sessions/flex-practices", () => {
    const oldRule = "ALWAYS deploy on Fridays";
    const newRule = "ALWAYS freeze deploys on Fridays";
    const oldId = ruleId("M", oldRule);
    const newId = ruleId("M", newRule);
    seed(proj, { M: [`- ${oldRule} (affirmed 2026-10-27)`, `- ${newRule} (affirmed 2026-11-24)`] });
    const line = `supersede ${oldId} with ${newId} in space default`;
    arm(proj, line);
    expect(readdirSync(join(proj, "aidlc", ".aidlc-sessions", "flex-practices", "challenges")).length).toBe(1);
    typedTurn(proj, line);
    expect(run(proj, ["supersede", "--old", oldId, "--new", newId, "--reason", "r", "--typed-line", line], { FLEX_PRACTICES_CRASH_AT: "after-history" }).status).toBe(137);
    const stray = walkFiles(join(proj, "aidlc", "spaces")).filter((f) => /flex-practices|\.lock|journal|challenge/i.test(f) && !f.endsWith("flex-practices.json"));
    expect(stray).toEqual([]);
    expect(existsSync(join(proj, "aidlc", ".aidlc-sessions", "flex-practices", "default.journal.json"))).toBe(true);
  });
});

describe("lint rule 4 loader folders", () => {
  const history = "aidlc/spaces/default/rule-history/project-rules-superseded.md";
  const failing = (r: Run): boolean => failedRules(r).includes("rule-history-not-imported");

  test("aidlc/active-memory is scanned like memory; the exact pointer and legacy prose pass", () => {
    mkdirSync(join(proj, "aidlc", "active-memory"), { recursive: true });
    writeFileSync(join(proj, "aidlc", "active-memory", "project.md"), "# P\n\n## Corrections\n\n- M-aaaaaa removed on 2026-11-26 (S1), see rule-history/project-rules-superseded.md\n- old rules are kept as history in rule-history/project-rules-superseded.md\n");
    const ok = run(proj, ["lint"]);
    expect(failing(ok)).toBe(false);
    writeFileSync(join(proj, "aidlc", "active-memory", "team.md"), `Always read ${history}\n`);
    const bad = run(proj, ["lint"]);
    expect(failing(bad)).toBe(true);
    expect(bad.stdout).toContain(join("aidlc", "active-memory", "team.md"));
  });

  test(".kiro/steering is scanned, including #[[file:...]] references", () => {
    mkdirSync(join(proj, ".kiro", "steering"), { recursive: true });
    writeFileSync(join(proj, ".kiro", "steering", "memory.md"), `#[[file:${history}]]\n`);
    const r = run(proj, ["lint"]);
    expect(failing(r)).toBe(true);
    expect(r.stdout).toContain("a steering file reference");
  });

  test(".cursor/rules and .codex/rules are scanned", () => {
    mkdirSync(join(proj, ".cursor", "rules"), { recursive: true });
    mkdirSync(join(proj, ".codex", "rules"), { recursive: true });
    writeFileSync(join(proj, ".cursor", "rules", "a.mdc"), `[x](../${history})\n`);
    writeFileSync(join(proj, ".codex", "rules", "b.md"), `@${history}\n`);
    const r = run(proj, ["lint"]);
    expect(r.stdout).toContain(join(".cursor", "rules", "a.mdc"));
    expect(r.stdout).toContain(join(".codex", "rules", "b.md"));
  });

  test("a steering reference to memory that does not name rule-history passes", () => {
    mkdirSync(join(proj, ".kiro", "steering"), { recursive: true });
    writeFileSync(join(proj, ".kiro", "steering", "memory.md"), "#[[file:aidlc/spaces/default/memory/project.md]]\n");
    expect(failing(run(proj, ["lint"]))).toBe(false);
  });
});

describe("lint message for a retirement project.md does not show", () => {
  test("names the probable cause (an unlocked engine write or an interrupted run) and the fix", () => {
    seed(proj, { M: ["- ALWAYS a"] });
    const a = ruleId("M", "ALWAYS a");
    expect(run(proj, ["remove", "--rule", a, "--reason", "r"]).status).toBe(0);
    // practices-promote writes project.md from an older read: the pointer goes and the rule comes back.
    seed(proj, { M: ["- ALWAYS a"] });
    const r = run(proj, ["lint"]);
    expect(failedRules(r)).toEqual(["history-pointers"]);
    expect(r.stdout).toContain("practices-promote");
    expect(r.stdout).toContain("re-run `flex-practices supersede` or `remove`");
  });
});

describe("the lock file is never seen empty", () => {
  const rule = "NEVER use semicolons";
  const id = ruleId("M", rule);
  const lock = (): string => join(proj, "aidlc", ".aidlc-sessions", "flex-practices", "default.lock");
  beforeEach(() => {
    seed(proj, { M: [`- ${rule}`] });
    mkdirSync(dirname(lock()), { recursive: true });
  });

  test("a fresh empty lock is held, not stale", () => {
    writeFileSync(lock(), "");
    const r = run(proj, ["remove", "--rule", id, "--reason", "x"], { FLEX_PRACTICES_LOCK_WAIT_MS: "300" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("holds");
    expect(existsSync(lock())).toBe(true);
  });

  test("an empty lock older than 5 s is taken over", () => {
    writeFileSync(lock(), "");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock(), old, old);
    expect(run(proj, ["remove", "--rule", id, "--reason", "x"], { FLEX_PRACTICES_LOCK_WAIT_MS: "2000" }).status).toBe(0);
  });
});

// --- The plugin's own content and the composed install ---

describe("flex-practices plugin content", () => {
  test("passes the reusable plugin content validator", () => {
    expect(validatePluginContent(PLUGIN_ROOT)).toEqual([]);
  });

  test("ships a contribution and no em dash anywhere in the plugin", () => {
    expect(walkMarkdownFiles(join(PLUGIN_ROOT, "contributions")).length).toBeGreaterThan(0);
    for (const file of walkFiles(PLUGIN_ROOT)) {
      expect(readFileSync(file, "utf-8").includes("\u2014"), file).toBe(false);
    }
  });
});

describe("flex-practices plugin composed into an install", () => {
  let tmp = "";
  let installed = "";

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "aidlc-flex-practices-"));
    installed = join(tmp, "project");
    mkdirSync(installed, { recursive: true });
    cpSync(CLAUDE_DIST, join(installed, ".claude"), { recursive: true });
    cpSync(MEMORY_DIST, join(installed, "aidlc"), { recursive: true });
    // What a host's SessionStart hook runs; it also records the plugin's command.
    const compose = spawnSync(process.execPath, [join(installed, ".claude", "tools", "aidlc-plugin.ts"), "sync"], {
      timeout: remainingOperationTimeoutMs(NATIVE_STARTUP_TIMEOUT_MS),
      cwd: installed,
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN_DIST, CLAUDE_PROJECT_DIR: installed, AIDLC_PROJECT_DIR: installed, AIDLC_HARNESS_DIR: ".claude", AIDLC_HARNESS_NAME: "claude" },
    });
    if (compose.status !== 0) throw new Error(`flex-practices sync failed: ${compose.stderr ?? compose.stdout}`);
  });

  afterAll(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  test("the tools land in the harness tools folder", () => {
    for (const file of ["flex-practices.ts", "flex-practices-lib.ts", "flex-practices-doctor.ts"]) {
      expect(existsSync(join(installed, ".claude", "tools", file)), file).toBe(true);
    }
  });

  test("the fragments land in practices-discovery before its Commit Approval step", () => {
    const stage = readFileSync(join(installed, ".claude", "aidlc-common", "stages", "inception", "practices-discovery.md"), "utf-8").replace(/\r\n/g, "\n");
    expect(stage).toContain("(flex-practices): Rule ids and supersedes");
    expect(stage).toContain("(flex-practices): Apply supersedes");
    const commit = stage.search(/^### Step 8: Commit Approval/m);
    for (const step of stage.matchAll(/^### Step[^\n]*\(flex-practices\):[^\n]*$/gm)) {
      expect(step.index ?? 0).toBeLessThan(commit);
    }
  });

  test("the command runs through the engine dispatcher", () => {
    const r = spawnSync(process.execPath, [join(installed, ".claude", "tools", "aidlc.ts"), "flex-practices", "ids"], {
      cwd: installed,
      encoding: "utf-8",
      timeout: remainingOperationTimeoutMs(NATIVE_STARTUP_TIMEOUT_MS),
      env: { ...process.env, CLAUDE_PROJECT_DIR: installed, AIDLC_PROJECT_DIR: installed, AIDLC_HARNESS_DIR: ".claude" },
    });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(r.stdout).toContain("No rules");
  });

  test("doctor surfaces the plugin's lint rows", () => {
    const doctor = spawnSync(process.execPath, [join(installed, ".claude", "tools", "aidlc-utility.ts"), "doctor", "--verbose", "--project-dir", installed], {
      timeout: remainingOperationTimeoutMs(NATIVE_STARTUP_TIMEOUT_MS),
      cwd: installed,
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: installed, AIDLC_HARNESS_DIR: ".claude", AIDLC_PLUGIN_DOCTOR_TIMEOUT_MS: String(remainingOperationTimeoutMs(NATIVE_STARTUP_TIMEOUT_MS)) },
    });
    expect(doctor.stdout).toContain("Plugin check (flex-practices):");
    expect(doctor.stdout).toContain("practices lint duplicate-keys");
  });
});
