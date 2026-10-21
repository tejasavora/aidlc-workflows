// t331-devin-packaging.test.ts — the Devin distribution's shipped-shape contract.
//
// Every assertion here encodes a defect that was MEASURED during the port, not a
// stylistic preference. The comments name the failure each one prevents, because a
// guard whose reason is undocumented gets deleted by the next person who finds it
// inconvenient.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST = join(REPO_ROOT, "dist", "devin");
const TREE = join(DIST, ".devin");

// Devin's documented matchable tool names (docs.devin.ai/cli/extensibility/hooks/
// lifecycle-hooks § "Tool names you can match").
const DEVIN_TOOLS = new Set([
  "read", "write", "edit", "apply_patch", "notebook_read", "notebook_edit",
  "grep", "glob", "exec", "get_output", "write_to_process", "kill_shell",
  "webfetch", "todo_write", "exit_plan_mode", "skill", "run_subagent",
  "read_subagent", "request_scope", "mcp_list_servers", "mcp_list_tools",
  "mcp_call_tool", "mcp_read_resource",
]);

// The eight events Devin supports. NOT present: SubagentStop, PreCompact,
// Notification (Claude Code has all three; Devin has none of them).
const DEVIN_EVENTS = new Set([
  "PreToolUse", "PostToolUse", "PermissionRequest", "UserPromptSubmit",
  "Stop", "PostCompaction", "SessionStart", "SessionEnd",
]);

function hooksConfig(): Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>> {
  return JSON.parse(readFileSync(join(TREE, "hooks.v1.json"), "utf-8"));
}

describe("devin distribution shape", () => {
  test("the tree exists with Devin's own harness identity", () => {
    // The projection attempt renamed .codex/ -> .devin/ but left harness.json
    // declaring {"name":"codex","harnessDir":".codex"}, so the engine looked for a
    // directory that no longer existed. Declaring identity is the whole reason this
    // is a harness rather than a copied dist.
    const hj = JSON.parse(readFileSync(join(TREE, "tools", "data", "harness.json"), "utf-8"));
    expect(hj.name).toBe("devin");
    expect(hj.harnessDir).toBe(".devin");
    expect(existsSync(join(DIST, hj.harnessDir))).toBe(true);
  });

  test("AGENTS.md is at the dist root and under the vendor-documented 32 KiB ceiling", () => {
    // Devin CLI TRUNCATES an oversized always-on rule rather than erroring (CLI
    // changelog v2026.4.17-0, documented as 32 KiB). The V1 Windsurf package shipped
    // a 135,044-byte AGENTS.md = 4.1x that, so ~3/4 of the methodology silently never
    // reached the model. This assertion is the vendor ceiling and nothing more.
    //
    // ⚠ PASSING THIS DOES NOT MEAN THE FILE IS NOT TRUNCATED. Measured live on CLI
    // 3000.6.7 by probing for the binary's own `Rule content truncated` marker in the
    // injected context (a clean 65-byte control returns NO, so the instrument is
    // sound):
    //
    //     15,309 bytes -> NOT truncated
    //     19,908 bytes -> TRUNCATED     <- the size this harness actually ships
    //
    // So the effective threshold is roughly HALF the documented figure, and today's
    // emitted AGENTS.md is over it. The best explanation consistent with every data
    // point -- not proven -- is that the ~32 KiB budget is SHARED across all
    // always-on rules rather than per file: `~/.claude/CLAUDE.md` is always-on too
    // (Devin imports it by default) and was 11,253 bytes on the measuring machine,
    // which puts the total just over 32,768 at 19,908 and comfortably under at 15,309.
    //
    // Fixing it is a cross-harness design decision, not a devin tweak: every harness's
    // onboarding file is 18-19.4 KB because they all render the same
    // core/templates/onboarding.md, and devin is simply the only one with a hard cap.
    // The obvious lever is `## AI-DLC Structure`, 10,570 bytes = 53% of the file, which
    // could move to a load-on-demand reference. See DEVIN-FACTS.md § 18.1.
    const p = join(DIST, "AGENTS.md");
    expect(existsSync(p)).toBe(true);
    expect(readFileSync(p).byteLength).toBeLessThan(32768);
  });

  test("AGENTS.md orients the user, since Devin has no companyAnnouncements", () => {
    // Claude Code renders a start-of-session banner from its `companyAnnouncements`
    // setting. Devin has no equivalent, so the orientation has to be in AGENTS.md
    // or a first-time user sees no prompt to run anything.
    const md = readFileSync(join(DIST, "AGENTS.md"), "utf-8");
    expect(md).toContain("/aidlc");
    expect(md).not.toContain("$aidlc"); // Codex's prefix; Devin invokes with /
  });

  test("skills live in exactly one location", () => {
    // Devin stopped deduplicating same-named skills in CLI v3000.2.17: copies from
    // two locations surface with prefixes (/devin:aidlc vs /agents:aidlc) instead,
    // so a "belt and braces" mirror ships every skill twice.
    const roots = ["skills", ".agents/skills", ".github/skills", ".windsurf/skills"]
      .filter((r) => existsSync(join(r.startsWith(".") ? DIST : TREE, r)));
    expect(roots).toEqual(["skills"]);
    expect(readdirSync(join(TREE, "skills")).length).toBeGreaterThan(30);
  });

  test("no Cascade-only surfaces ship", () => {
    // Workflows are read only by Cascade — the legacy IDE agent, disabled by
    // default for enterprises since 2026-08-07 — and are explicitly excluded from
    // Devin's skill import. Shipping them aims at an agent the package cannot drive.
    for (const d of ["workflows", "memories"]) {
      expect(existsSync(join(TREE, d))).toBe(false);
    }
  });
});

  test("the method include lives in an always-on .devin/rules/aidlc.md, and AGENTS.md stays neutral", () => {
    // MEASURED on CLI 3000.4.25 and 3000.11.3: `devin rules list` reports a
    // `.devin/rules/*.md` file carrying `trigger: always_on` as "[Devin]
    // always-on", even though `devin rules paths` omits the directory. Devin
    // expands no @-imports, so the rule NAMES the method files for the agent to
    // read. The root AGENTS.md is the neutral onboarding every sharing harness
    // ships byte-identical, so Devin's method pointer cannot live there.
    const rule = readFileSync(join(TREE, "rules", "aidlc.md"), "utf-8");
    expect(rule).toMatch(/^---\n[\s\S]*?^trigger: always_on$[\s\S]*?\n---\n/m);
    // 2.11: every include reads aidlc/active-memory/ (the engine's git-ignored
    // copy of the ACTIVE space's memory), never a space-specific path, so a
    // space switch changes no tracked file.
    const pointers = rule.split("\n").filter((l) => l.startsWith("- aidlc/active-memory/"));
    expect(pointers.length).toBe(7); // org, team, project + 4 phases
    expect(pointers).toContain("- aidlc/active-memory/org.md");
    expect(rule.split("\n").filter((l) => /^- aidlc\/spaces\//.test(l))).toEqual([]);
    expect(readFileSync(join(TREE, "..", ".gitignore"), "utf-8")).toContain("aidlc/active-memory/");
    const onboarding = readFileSync(join(TREE, "rules", "aidlc-onboarding.md"), "utf-8");
    expect(onboarding).toMatch(/^---\n[\s\S]*?^trigger: always_on$/m);
    expect(readFileSync(join(DIST, "AGENTS.md"), "utf-8"))
      .toBe(readFileSync(join(REPO_ROOT, "dist", "cursor", "AGENTS.md"), "utf-8"));
  });

describe("devin hooks.v1.json", () => {
  test("the hooks object is the whole file, with no wrapper key", () => {
    // hooks.v1.json is the one location where the hooks object IS the document;
    // every other location (config.json, .claude/settings.json) nests it under a
    // "hooks" key. Wrapping it here makes the file load and fire nothing.
    const cfg = hooksConfig();
    expect(cfg.hooks).toBeUndefined();
    expect(Object.keys(cfg).length).toBeGreaterThan(0);
  });

  test("every event is one Devin supports", () => {
    for (const ev of Object.keys(hooksConfig())) expect(DEVIN_EVENTS.has(ev)).toBe(true);
  });

  test("PreCompact and SubagentStop are absent — Devin has neither", () => {
    // Recorded as a shipped LIMITATION, not an oversight: PostCompaction fires
    // after a successful compaction (so state validation cannot veto one), and no
    // per-subagent completion event exists at all.
    const cfg = hooksConfig();
    expect(cfg.PreCompact).toBeUndefined();
    expect(cfg.SubagentStop).toBeUndefined();
    expect(cfg.PostCompaction).toBeDefined();
  });

  test("every matcher token is a documented Devin tool name", () => {
    // THE silent-failure guard. Devin's tool names are lowercase snake_case; a
    // matcher carrying Claude's names ("Bash", "Edit|Write", "Task") loads, never
    // matches, and reports nothing — enforcement that looks installed and is inert.
    for (const [ev, groups] of Object.entries(hooksConfig())) {
      for (const g of groups) {
        for (const tok of g.matcher?.match(/[a-z_]+/g) ?? []) {
          expect(DEVIN_TOOLS.has(tok), `${ev} matcher token "${tok}"`).toBe(true);
        }
      }
    }
  });

  test("hook commands are relative and carry no env var", () => {
    // dist/claude wires all 16 hook commands through "$CLAUDE_PROJECT_DIR", which
    // Devin never sets (it sets DEVIN_PROJECT_DIR), so each would resolve to
    // bun "/.claude/hooks/..." and fail. Relative paths sidestep the whole question.
    for (const groups of Object.values(hooksConfig())) {
      for (const g of groups) {
        for (const h of g.hooks) {
          expect(h.command).not.toMatch(/\$[A-Za-z_]/);
          expect(h.command.startsWith("bun .devin/hooks/")).toBe(true);
        }
      }
    }
  });

  test("every referenced adapter subcommand has a handler, and its core hook ships", () => {
    // A hook wired to a subcommand the adapter does not implement fires into a
    // no-op. Both halves are checked: the adapter's dispatch table and the core
    // hook file it delegates to.
    const adapter = readFileSync(join(TREE, "hooks", "aidlc-devin-adapter.ts"), "utf-8");
    for (const groups of Object.values(hooksConfig())) {
      for (const g of groups) {
        for (const h of g.hooks) {
          const sub = h.command.split(" ").pop()!;
          expect(adapter, `adapter handler for "${sub}"`).toContain(`"${sub}":`);
        }
      }
    }
    // Every file the CORE dispatch table names must ship in hooks/. Derived from
    // the table's own entries rather than a whole-file `aidlc-*.ts` regex: the
    // loose form also swept up the adapter's `../tools/aidlc-lib.ts` import and
    // demanded it in hooks/, which is the wrong directory and not a hook at all.
    for (const [, file] of adapter.matchAll(/^\s*"[a-z-]+":\s*\{\s*file:\s*"(aidlc-[a-z-]+\.ts)"/gm)) {
      expect(existsSync(join(TREE, "hooks", file)), `core hook ${file}`).toBe(true);
    }
    // Anything the adapter imports from ../tools/ must ship there. This is the
    // half the old regex was accidentally asserting in the wrong place.
    for (const [, file] of adapter.matchAll(/from "\.\.\/tools\/(aidlc-[a-z-]+\.ts)"/g)) {
      expect(existsSync(join(TREE, "tools", file)), `imported tool ${file}`).toBe(true);
    }
  });
});

describe("devin subagent profiles", () => {
  test("no persona carries a model: pin", () => {
    // MEASURED on CLI 3000.11.3 (2026-10-05): a subagent profile pinned to
    // `opus`, `sonnet`, `swe` or a full model id was refused at spawn
    // ("Permission denied: an internal error occurred") on an account whose plan
    // did not include that model, while the same profile with no `model:` ran on
    // the organization's default subagent model. A refused spawn stops every
    // delegated stage, so devin personas ship unpinned (emit.ts also refuses a pin).
    const dir = join(TREE, "agents");
    const files = readdirSync(dir).filter((f) => f.endsWith(".md"));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const fm = readFileSync(join(dir, f), "utf-8").match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
      expect(fm, `${f} frontmatter`).not.toBe("");
      expect(/^model:/m.test(fm), `${f} has a model: line`).toBe(false);
      expect(fm).toContain('allowed-tools: ["read", "edit", "grep", "glob", "exec"]');
    }
  });
});

describe("devin config.json permissions", () => {
  test("the read-only commands people are told to run are pre-approved, word for word", () => {
    // MEASURED on CLI 3000.11.3 (2026-10-06): `bun .devin/tools/aidlc.ts --version`
    // was refused in print mode ("Tool execution was rejected by the user") while
    // `version` and `--doctor` ran, because `Exec(prefix)` matches whole words and
    // the generated list carried no `--version` entry. The install guide and the
    // doctor both tell people to run `--version`.
    const allow: string[] = JSON.parse(readFileSync(join(TREE, "config.json"), "utf-8")).permissions.allow;
    for (const command of ["--version", "version", "--doctor", "doctor", "--status", "--help"]) {
      expect(allow, command).toContain(`Exec(bun .devin/tools/aidlc.ts ${command})`);
    }
    expect(allow).toContain("Exec(bun .devin/tools/aidlc.ts engine)");
    // No blanket grant rides along: no bare tool name, no Write/Read glob, no
    // un-prefixed shell. The reviewer's print-mode needs are documented for the
    // person to grant in config.local.json, not shipped, because a Devin
    // permission applies to every agent in the session, not only the reviewer.
    for (const entry of allow) {
      expect(entry, entry).toMatch(/^Exec\((bun \.devin\/tools\/aidlc[a-z-]*\.ts( .+)?|date -u)\)$/);
    }
  });
});

describe("devin harness re-identification", () => {
  test("the shipped .gitignore names Devin's local files, not another harness's", () => {
    // harness/devin/dot-gitignore was seeded from harness/claude/ and carried
    // `.claude/settings.local.json` — a file Devin does not have. Devin's
    // gitignorable local surfaces are config.local.json / mcp_config.local.json
    // (docs.devin.ai/cli/reference/configuration/global-vs-local).
    const gi = readFileSync(join(DIST, ".gitignore"), "utf-8");
    expect(gi).not.toMatch(/\.claude|\.codex|\.kiro|\.cursor|\.opencode/);
    expect(gi).toContain(".devin/config.local.json");
  });

  test("no Codex identity leaks into Devin's OWN surfaces", () => {
    // The projection approach renamed the directory and left 506 `.codex/` path
    // references across 119 files, 61 `$aidlc` (Codex's invoke prefix), and an
    // AGENTS.md titled "AI-DLC on Codex CLI". Generating from core/ means none of
    // that can occur — this test is what keeps it that way.
    //
    // SCOPED DELIBERATELY to the harness-identity surfaces. The shared ENGINE
    // legitimately names other harnesses, and must not be swept:
    //   aidlc-runner-gen.ts  `activeHarnessDir === ".codex" ? "$aidlc" : "/aidlc"`
    //   aidlc-lib.ts         the ".codex": "aidlc-rules" subdir map
    //   aidlc-tiers.ts       the CodexEffort projection type
    //   workspace-detection  the list of harness dirs the scanner excludes
    // Those branches are why `.devin` needs no per-harness special-casing at all
    // (it falls to the `/aidlc` default). A blanket sweep would have renamed a
    // TYPE and broken compilation — which is exactly what the substitution pass
    // did when it produced `DevinEffort`.
    // The root AGENTS.md is the shared neutral onboarding and lists every
    // harness's own onboarding file by design, so it is not a Devin surface.
    const surfaces = [
      join(TREE, "hooks.v1.json"),
      join(TREE, "rules"),
      join(TREE, "skills"),
      join(TREE, "agents"),
    ];
    const offenders: string[] = [];
    const check = (p: string) => {
      const t = readFileSync(p, "utf-8");
      if (t.includes(".codex/") || t.includes("$aidlc") || /Codex CLI/.test(t)) offenders.push(p);
    };
    const scan = (p: string) => {
      if (!existsSync(p)) return;
      if (!statSync(p).isDirectory()) {
        if (/\.(md|json)$/.test(p)) check(p);
        return;
      }
      for (const e of readdirSync(p, { withFileTypes: true })) {
        scan(join(p, e.name));
      }
    };
    for (const s of surfaces) scan(s);
    expect(offenders).toEqual([]);
  });
});
