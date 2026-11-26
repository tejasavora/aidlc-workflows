// flex-practices doctor check: runs the four practices lint rules on the active
// space and reports each as one row. Deterministic and read-only; prints the
// plugin doctor JSON contract and nothing else on stdout. A legacy finding (a
// hand-written pointer or history entry) is reported in the label and does not fail the row.

import { activeSpaceOf, LINT_RULES, lint, t3Provable } from "./flex-practices-lib.ts";

const projectDir = process.env.AIDLC_PROJECT_DIR ?? process.cwd();
const harnessDir = process.env.AIDLC_HARNESS_DIR ?? ".claude";
const fix = "Run `aidlc flex-practices lint` for the findings, then `dedupe`, `supersede` or `remove` as they say.";

function rows(): { pass: boolean; label: string; fix: string; severity: "error" }[] {
  try {
    const ctx = { projectDir, harnessDir, space: activeSpaceOf(projectDir) };
    const findings = lint(ctx);
    const t3 = t3Provable(ctx);
    const t3Row = { pass: t3.ok, label: `practices T3 typed line provable: ${t3.why}`, fix: "Upgrade AI-DLC so HUMAN_TURN rows carry Origin, Source and Message Id; until then supersede and remove refuse an affirmed rule.", severity: "error" as const };
    return [...LINT_RULES.map((rule) => {
      const mine = findings.filter((f) => f.rule === rule);
      const failures = mine.filter((f) => f.level !== "legacy");
      const legacy = mine.length - failures.length;
      const label =
        failures.length === 0
          ? `practices lint ${rule}${legacy > 0 ? ` (${legacy} legacy finding${legacy === 1 ? "" : "s"})` : ""}`
          : `practices lint ${rule}: ${failures.map((f) => f.message).join("; ")}`;
      return { pass: failures.length === 0, label, fix, severity: "error" as const };
    }), t3Row];
  } catch (e) {
    // An unusable space name (aidlc/active-space) stops every rule; say so in each row.
    const why = e instanceof Error ? e.message : String(e);
    return [...LINT_RULES, "T3"].map((rule) => ({ pass: false, label: `practices lint ${rule}: ${why}`, fix, severity: "error" as const }));
  }
}

process.stdout.write(`${JSON.stringify({ checks: rows() })}\n`);
