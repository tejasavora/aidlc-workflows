// flex-practices: keep project.md Mandated and Forbidden rules free of
// duplicates, with supersede, remove and a rule history.
//
//   flex-practices ids
//   flex-practices check --draft <discovered-rules.md>
//   flex-practices dedupe [--choose <id>=<n>]... [--approved-by <name>]
//   flex-practices supersede --old <id> --new <id> --reason <text> [--typed-line <text>] [--approved-by <name>]
//   flex-practices remove --rule <id> --reason <text> [--typed-line <text>] [--approved-by <name>]
//   flex-practices lint
//
// Every write runs under a lock file: read, compute, write the rule history, check that project.md
// has not changed, write project.md, then record the MEMORY_EDIT notes through
// `engine audit append-raw`. A journal marker covers the whole write; a failure puts the files back
// and says exactly what was and was not undone.
// Exit: 0 done, 1 refused or failed, 2 a choice is needed (ask_at_gate), 64 usage.

import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  HEADINGS,
  CHALLENGE_TTL_MS,
  MIN_TURN_AGE_MS,
  claudeTurnsPending,
  consumeChallenge,
  issueChallenge,
  legacyNote,
  nowMs,
  readChallenge,
  recordUsedMessage,
  setClock,
  HISTORY_HEADER,
  HISTORY_POINTER,
  LINT_RULES,
  activeSpaceOf,
  checkSpaceName,
  checkedSpaceDir,
  detectEol,
  escapeRuleText,
  historyDir,
  historyPath,
  isRuleCandidate,
  journalPath,
  lint,
  liveLines,
  lockPath,
  nextHistoryNumber,
  parseRuleLine,
  parseRules,
  projectMdPath,
  proveTypedLine,
  readHistory,
  readNearDuplicate,
  refuseNoteInjection,
  renderHistoryEntry,
  ruleId,
  ruleKey,
  sectionRange,
  splitLines,
  type Context,
  type HistoryEntry,
  type Rule,
  type RuleKind,
} from "./flex-practices-lib.ts";

class Refusal extends Error {
  constructor(message: string, readonly code = 1) {
    super(message);
  }
}

interface Output {
  out: string[];
}

// --- Argument handling ---

function flagValues(args: string[], name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}`) {
      if (i + 1 >= args.length) throw new Refusal(`--${name} needs a value`, 64);
      values.push(args[i + 1]);
      i++;
    }
  }
  return values;
}
const flag = (args: string[], name: string): string | undefined => flagValues(args, name).at(-1);

/** A value that goes into a note, the history or a typed-line check: one plain line. */
function noteField(value: string, label: string): string {
  try {
    return refuseNoteInjection(value, label);
  } catch (e) {
    throw new Refusal(e instanceof Error ? e.message : String(e));
  }
}

function context(args: string[]): Context {
  const last = args.at(-1);
  if (last?.startsWith("--") && last !== "--json") throw new Refusal(`${last} needs a value`, 64);
  const projectDir = flag(args, "project-dir") ?? process.env.AIDLC_PROJECT_DIR ?? process.cwd();
  try {
    const given = flag(args, "space");
    const space = given !== undefined ? checkSpaceName(given, "--space") : activeSpaceOf(projectDir);
    checkedSpaceDir(projectDir, space);
    return { projectDir, harnessDir: process.env.AIDLC_HARNESS_DIR ?? ".claude", space };
  } catch (e) {
    throw new Refusal(e instanceof Error ? e.message : String(e));
  }
}

// --- Files ---

function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, content, "utf-8");
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

// --- Lock: one writer at a time, the whole read-compute-write ---

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const STALE_LOCK_MS = 10 * 60 * 1000;

function withLock<T>(ctx: Context, work: () => T): T {
  const path = lockPath(ctx);
  mkdirSync(dirname(path), { recursive: true });
  const waitMs = Number(process.env.FLEX_PRACTICES_LOCK_WAIT_MS ?? "20000");
  const deadline = Date.now() + (Number.isFinite(waitMs) ? waitMs : 20000);
  const mine = `${process.pid} ${Date.now()}\n`;
  for (;;) {
    // The content is written to a private file first and then linked into place, so a lock is never visible empty.
    const staging = `${path}.${process.pid}.new`;
    try {
      writeFileSync(staging, mine);
      linkSync(staging, path);
      rmSync(staging, { force: true });
      break;
    } catch (e) {
      rmSync(staging, { force: true });
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new Refusal(`cannot take the lock ${path}: ${(e as Error).message}`);
    }
    let held = "";
    try {
      held = readFileSync(path, "utf-8");
    } catch {
      continue; // released between the two calls
    }
    const [pidText, atText] = held.trim().split(/\s+/);
    const pid = Number(pidText);
    const at = Number(atText);
    let stale: boolean;
    if (held.trim() === "") {
      try {
        stale = Date.now() - statSync(path).mtimeMs > 5000; // an empty lock is held until it is 5 s old
      } catch {
        continue;
      }
    } else {
      stale = !Number.isInteger(pid) || pid <= 0 || !alive(pid) || (Number.isFinite(at) && Date.now() - at > STALE_LOCK_MS);
    }
    if (stale) {
      // Move it aside, and put it back if what moved is not what was judged stale.
      const aside = `${path}.stale.${process.pid}`;
      try {
        renameSync(path, aside);
        if (readFileSync(aside, "utf-8") !== held) {
          if (!existsSync(path)) renameSync(aside, path);
          else rmSync(aside, { force: true });
        } else {
          rmSync(aside, { force: true });
        }
      } catch {
        // someone else took care of it
      }
      continue;
    }
    if (Date.now() >= deadline) throw new Refusal(`another flex-practices run (pid ${pid}) holds ${path}; wait for it or remove the file if that run is gone`);
    sleep(50);
  }
  try {
    return work();
  } finally {
    try {
      if (readFileSync(path, "utf-8") === mine) rmSync(path, { force: true });
    } catch {
      // already gone
    }
  }
}

// --- Test injection: values come in through runCli, never from the environment ---
interface Injected {
  now?: number;
  engine?: string;
  failAt?: string;
  crashAt?: string;
  touchAt?: string;
}
let injected: Injected = {};

// failAt, crashAt and touchAt name a step: after-journal, after-history,
// after-project or after-note-<n>. FAIL throws (the rollback runs), CRASH exits at once (nothing is
// rolled back, as in a killed process), TOUCH edits project.md as another writer would.

function checkpoint(ctx: Context, name: string): void {
  if (injected.touchAt === name) writeFileSync(projectMdPath(ctx), `${readFileSync(projectMdPath(ctx), "utf-8")}\n<!-- edited by someone else -->\n`);
  if (injected.crashAt === name) process.exit(137); // a crash: nothing is rolled back
  if (injected.failAt === name) throw new Error(`injected failure at ${name}`);
}

// --- The audit note, through the engine ---

function engineCommand(ctx: Context): string[] {
  const override = injected.engine;
  if (override !== undefined && override.trim() !== "") return override.trim().split(/\s+/);
  const copy = join(ctx.projectDir, ctx.harnessDir, "tools", "aidlc.ts");
  if (existsSync(copy) && basename(process.execPath).startsWith("bun")) return [process.execPath, copy];
  return ["aidlc"];
}

function quote(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}

function appendRaw(ctx: Context, heading: string, body: string, out: Output): void {
  const command = [...engineCommand(ctx), "engine", "audit", "append-raw", heading, body];
  out.out.push(`audit note: ${command.map(quote).join(" ")}`);
  let result: ReturnType<typeof Bun.spawnSync>;
  try {
    result = Bun.spawnSync(command, {
      cwd: ctx.projectDir,
      env: { ...process.env, AIDLC_PROJECT_DIR: ctx.projectDir, AIDLC_HARNESS_DIR: ctx.harnessDir },
    });
  } catch (e) {
    throw new Refusal(`audit note failed to start: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (result.exitCode !== 0) {
    const said = `${result.stdout?.toString() ?? ""}${result.stderr?.toString() ?? ""}`.trim();
    throw new Refusal(`audit note refused (append-raw exit ${result.exitCode}): ${said}`);
  }
}

/**
 * Run an engine read so the engine settles every pending Claude Code turn (the first thing each engine
 * entry does) before the person's turns are read: a /loop tick, a scheduled task or a peer message is
 * first written as a person's HUMAN_TURN and taken back by a later HOST_TURN. Refuse while any turn is
 * still pending afterwards.
 */
function settleTurns(ctx: Context): void {
  const command = [...engineCommand(ctx), "engine", "audit", "turns", "--limit", "1", "--project-dir", ctx.projectDir];
  let result: ReturnType<typeof Bun.spawnSync>;
  try {
    result = Bun.spawnSync(command, { cwd: ctx.projectDir, env: { ...process.env, AIDLC_PROJECT_DIR: ctx.projectDir, AIDLC_HARNESS_DIR: ctx.harnessDir } });
  } catch (e) {
    throw new Refusal(`cannot settle host turns before reading the person's turn (engine failed to start: ${e instanceof Error ? e.message : String(e)})`);
  }
  const said = `${result.stdout?.toString() ?? ""}${result.stderr?.toString() ?? ""}`;
  // The settle is the first step of every `engine audit` entry, before the subcommand runs; the one
  // answer that leaves it done is "no workflow selected" (nothing to list), which is not a failure to settle.
  if (result.exitCode !== 0 && !/No active workflow is selected/.test(said)) {
    throw new Refusal(`cannot settle host turns before reading the person's turn (engine audit turns exit ${result.exitCode}): ${`${result.stdout?.toString() ?? ""}${result.stderr?.toString() ?? ""}`.trim()}`);
  }
  if (claudeTurnsPending(ctx)) {
    throw new Refusal("a Claude Code turn is still pending settlement (aidlc/.aidlc-sessions/claude-turns); it may be a host or peer turn recorded as the person's. Wait for the engine to settle it and run the command again");
  }
}

interface Note {
  heading: string;
  body: string;
}

/** `ruleText` is the rule as read from the file: it is escaped here, so it can never start a line in the note. */
function noteFor(action: string, rule: { id: string; text: string }, replacedBy: string | null, reason: string, approvedBy: string, entry: number, proofMessageId: string | null = null): Note {
  return {
    heading: `MEMORY_EDIT project.md ${action} ${rule.id}`,
    body: [
      `**Action**: ${action}`,
      `**Rule**: ${escapeRuleText(rule.text)}`,
      `**Replaced By**: ${replacedBy ?? "none"}`,
      `**Reason**: ${reason}`,
      `**Approved By**: ${approvedBy}`,
      `**History Entry**: S${entry}`,
      ...(proofMessageId === null ? [] : [`**Proof Message Id**: ${proofMessageId}`]),
    ].join("\n"),
  };
}

// --- The write: history, then project.md, then the notes ---

function guardJournal(ctx: Context): void {
  if (existsSync(journalPath(ctx))) {
    throw new Refusal(`an interrupted run left ${journalPath(ctx)}; run \`flex-practices lint\`, check project.md, the rule history and the audit against it, then delete that file`);
  }
}

/**
 * Write the rule history, check project.md is still what was read, write project.md, then every
 * note. A journal marker stands from before the first write until the last step is done. A failure
 * puts both files back and reports exactly what is and is not undone; the audit is append-only, so
 * a note already recorded stays and is named.
 */
function commit(ctx: Context, readMd: string, projectMd: string, history: string, notes: Note[], out: Output): void {
  const projectFile = projectMdPath(ctx);
  const historyFile = historyPath(ctx);
  const historyBefore = existsSync(historyFile) ? readFileSync(historyFile, "utf-8") : null;
  const createdDir = !existsSync(historyDir(ctx));
  let wroteHistory = false;
  let wroteProject = false;
  let written = 0;
  writeAtomic(journalPath(ctx), `${JSON.stringify({ startedAt: new Date().toISOString(), pid: process.pid, projectSha256Before: sha(readMd), notes: notes.map((n) => n.heading) }, null, 2)}\n`);
  try {
    checkpoint(ctx, "after-journal");
    writeAtomic(historyFile, history);
    wroteHistory = true;
    checkpoint(ctx, "after-history");
    if (existsSync(projectFile) ? sha(readFileSync(projectFile, "utf-8")) !== sha(readMd) : true) {
      throw new Refusal("project.md changed after it was read; refusing to overwrite it");
    }
    writeAtomic(projectFile, projectMd);
    wroteProject = true;
    checkpoint(ctx, "after-project");
    for (const note of notes) {
      appendRaw(ctx, note.heading, note.body, out);
      written++;
      checkpoint(ctx, `after-note-${written}`);
    }
  } catch (e) {
    const problems: string[] = [];
    if (wroteProject) {
      try {
        if (readFileSync(projectFile, "utf-8") === projectMd) writeAtomic(projectFile, readMd);
        else problems.push("project.md was changed by someone else after this run wrote it, so it was left as it is");
      } catch (err) {
        problems.push(`project.md could not be put back (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    if (wroteHistory) {
      try {
        if (historyBefore === null) {
          rmSync(historyFile, { force: true });
          if (createdDir) rmdirSync(historyDir(ctx));
        } else {
          writeAtomic(historyFile, historyBefore);
        }
      } catch (err) {
        problems.push(`the rule history could not be put back (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    const lines = [e instanceof Error ? e.message : String(e)];
    if (problems.length === 0) {
      lines.push(`${wroteProject ? "project.md and the rule history were put back as they were." : wroteHistory ? "The rule history was put back as it was; project.md was not touched." : "No file was changed."}`);
      rmSync(journalPath(ctx), { force: true });
    } else {
      lines.push(`Not fully undone: ${problems.join("; ")}. The journal ${journalPath(ctx)} is kept; run \`flex-practices lint\`.`);
    }
    if (written > 0) {
      lines.push(`${written} audit note${written === 1 ? " was" : "s were"} already recorded and the audit is append-only, so ${written === 1 ? "it stays" : "they stay"} as orphan note${written === 1 ? "" : "s"}: ${notes.slice(0, written).map((n) => n.heading).join("; ")}. Their history entries were not kept.`);
    } else {
      lines.push("No audit note was recorded.");
    }
    throw new Refusal(lines.join("\n"));
  }
  rmSync(journalPath(ctx), { force: true });
}

// --- project.md edits ---

function removeLines(projectMd: string, lineIndexes: number[]): string {
  const eol = detectEol(projectMd);
  const drop = new Set(lineIndexes);
  return splitLines(projectMd).filter((_, i) => !drop.has(i)).join(eol);
}

function addCorrections(projectMd: string, pointers: string[]): string {
  if (pointers.length === 0) return projectMd;
  const eol = detectEol(projectMd);
  let lines = splitLines(projectMd);
  let range = sectionRange(lines, "## Corrections");
  if (range === null) {
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    lines = [...lines, "", "## Corrections", "", ""];
    range = sectionRange(lines, "## Corrections");
  }
  const [start, end] = range as [number, number];
  let at = end;
  while (at > start && lines[at - 1].trim() === "") at--;
  lines.splice(at, 0, ...pointers);
  return lines.join(eol);
}

const pointerLine = (text: string): string => `- ${text}, see ${HISTORY_POINTER}`;

function loadProject(ctx: Context): { md: string; rules: Rule[] } {
  const path = projectMdPath(ctx);
  if (!existsSync(path)) throw new Refusal(`project.md not found at ${path}`);
  const md = readFileSync(path, "utf-8");
  return { md, rules: parseRules(md) };
}

function appendHistory(ctx: Context, entries: HistoryEntry[]): string {
  const path = historyPath(ctx);
  let content = existsSync(path) ? readFileSync(path, "utf-8") : HISTORY_HEADER;
  if (!content.endsWith("\n")) content += "\n";
  if (!content.endsWith("\n\n")) content += "\n";
  return content + entries.map(renderHistoryEntry).join("\n");
}

const today = (): string => new Date().toISOString().slice(0, 10);
const nowStamp = (): string => new Date().toISOString().replace(/\.\d+Z$/, "Z");

/** An id shared by two different rules is a collision, not a duplicate: dedupe cannot fix it. */
function ambiguity(id: string, matches: Rule[]): string | null {
  if (matches.length <= 1) return null;
  const keys = new Set(matches.map((m) => m.key));
  if (keys.size > 1) {
    return `id collision: ${id} is the id of ${keys.size} different rules (${matches.map((m) => `line ${m.line + 1}: ${m.text}`).join(" | ")}); they are not duplicates, so dedupe will not help. Reword one of them so the ids differ`;
  }
  return `${id} appears ${matches.length} times in project.md (lines ${matches.map((m) => m.line + 1).join(", ")}); run \`flex-practices dedupe\` first`;
}

// --- ids ---

function cmdIds(ctx: Context, args: string[], out: Output): number {
  const { rules } = loadProject(ctx);
  if (args.includes("--json")) {
    out.out.push(JSON.stringify(rules.map((r) => ({ id: r.id, heading: HEADINGS[r.kind].slice(3), affirmed: r.affirmed, text: r.text, line: r.line + 1 })), null, 2));
    return 0;
  }
  if (rules.length === 0) out.out.push("No rules under Mandated or Forbidden.");
  for (const rule of rules) out.out.push(`${rule.id}  ${HEADINGS[rule.kind].slice(3).padEnd(9)}  ${(rule.affirmed ?? "unaffirmed").padEnd(10)}  ${rule.text}`);
  return 0;
}

// --- check: what a draft would do at the gate ---

interface DraftRule {
  kind: RuleKind;
  text: string;
  supersedes: string[];
}

function parseDraft(content: string): DraftRule[] {
  const lines = splitLines(content);
  const live = liveLines(lines);
  const rules: DraftRule[] = [];
  for (const kind of ["M", "F"] as const) {
    const range = sectionRange(lines, HEADINGS[kind], live);
    if (range === null) continue;
    let current: DraftRule | null = null;
    for (let i = range[0]; i < range[1]; i++) {
      if (!live[i]) continue;
      const line = lines[i];
      const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (item !== null && isRuleCandidate(lines, live, i)) {
        const parsed = parseRuleLine(kind, i, line);
        current = parsed === null ? null : { kind, text: parsed.text, supersedes: [] };
        if (current !== null) rules.push(current);
        continue;
      }
      const supersedes = /^\s+supersedes:\s*(.+)$/i.exec(line);
      if (supersedes !== null && current !== null) {
        current.supersedes.push(...supersedes[1].split(",").map((s) => s.trim()).filter((s) => s !== ""));
      } else if (/^\s+\S/.test(line) && current !== null) {
        current.text = `${current.text} ${line.trim()}`;
      } else if (line.trim() === "") {
        current = null;
      }
    }
  }
  return rules;
}

/** The exact line a person must type to approve retiring a rule. */
const challengeFor = (action: "supersede" | "remove", oldId: string, newId: string | null, space: string): string =>
  action === "supersede" ? `supersede ${oldId} with ${newId} in space ${space}` : `retire ${oldId} in space ${space}`;

function cmdCheck(ctx: Context, args: string[], out: Output): number {
  const draftPath = flag(args, "draft");
  if (draftPath === undefined) throw new Refusal("check needs --draft <discovered-rules.md>", 64);
  if (!existsSync(draftPath)) throw new Refusal(`draft not found: ${draftPath}`);
  const { rules } = loadProject(ctx);
  const history = readHistory(ctx);
  const setting = readNearDuplicate(ctx);
  if (setting.note !== null) out.out.push(`note: ${setting.note}`);
  out.out.push(`practices.near_duplicate = ${setting.value}`);
  for (const draft of parseDraft(readFileSync(draftPath, "utf-8"))) {
    const id = ruleId(draft.kind, draft.text);
    const held = rules.filter((r) => r.kind === draft.kind && r.key === ruleKey(draft.text));
    const retired = history.find((e) => e.oldId === id && (e.outcome === "superseded" || e.outcome === "removed"));
    const label = `${id}  ${draft.text}`;
    if (held.length === 0 && retired !== undefined) {
      out.out.push(`RESTORES RETIRED  ${label}\n    retired as S${retired.n} (${retired.outcome}); not re-added without a person's decision`);
    } else if (held.length > 0) {
      const first = held[0];
      const exact = first.text === draft.text;
      out.out.push(`${exact ? "HELD (exact)" : "HELD (near-duplicate)"}  ${label}\n    matches held rule ${first.id}${first.affirmed === null ? "" : ` affirmed ${first.affirmed}`}: ${first.text}`);
      if (!exact && setting.value === "ask_at_gate") {
        out.out.push(`    ask_at_gate: two wordings, the person picks the one that stays:\n      1. ${first.text}\n      2. ${draft.text}\n    after promotion, run \`flex-practices dedupe\` and then re-run it with --choose ${first.id}=<n>`);
      }
    } else {
      out.out.push(`NEW  ${label}`);
    }
    for (const target of draft.supersedes) {
      const hit = rules.find((r) => r.id === target);
      if (hit === undefined) {
        out.out.push(`    supersedes ${target}: NOT FOUND in project.md`);
      } else {
        out.out.push(`    supersedes ${hit.id} (${hit.affirmed === null ? "unaffirmed" : `affirmed ${hit.affirmed}; needs a typed line`}): ${hit.text}`);
        if (hit.affirmed !== null) {
          const line = challengeFor("supersede", hit.id, id, ctx.space);
          const issued = issueChallenge(ctx, "supersede", [hit.id, id], line);
          out.out.push(`    the person must type exactly: ${line}\n    (challenge issued ${issued.issuedAt}; the line only counts if typed after that, once, within 24 h)`);
        }
      }
    }
  }
  return 0;
}

// --- dedupe ---

interface Group {
  id: string;
  kind: RuleKind;
  members: Rule[];
  wordings: string[];
}

function earliest(members: Rule[]): Rule {
  const dated = members.filter((m) => m.affirmed !== null).sort((a, b) => (a.affirmed as string).localeCompare(b.affirmed as string) || a.line - b.line);
  return dated[0] ?? members[0];
}

function cmdDedupe(ctx: Context, args: string[], out: Output): number {
  const approvedName = noteField(flag(args, "approved-by") ?? "unspecified", "--approved-by");
  const chosen = new Map<string, number>();
  for (const item of flagValues(args, "choose")) {
    const m = /^([MF]-[0-9a-f]{6})=(\d+)$/.exec(item);
    if (m === null) throw new Refusal(`--choose takes <id>=<n>, got "${item}"`, 64);
    chosen.set(m[1], Number(m[2]));
  }
  return withLock(ctx, () => {
    guardJournal(ctx);
    const { md, rules } = loadProject(ctx);
    const setting = readNearDuplicate(ctx);
    if (setting.note !== null) out.out.push(`note: ${setting.note}`);
    const groups: Group[] = [];
    for (const kind of ["M", "F"] as const) {
      const byKey = new Map<string, Rule[]>();
      for (const rule of rules.filter((r) => r.kind === kind)) byKey.set(rule.key, [...(byKey.get(rule.key) ?? []), rule]);
      for (const members of byKey.values()) {
        if (members.length > 1) groups.push({ id: members[0].id, kind, members, wordings: [...new Set(members.map((m) => m.text))] });
      }
    }
    // Two groups with one id are two different rules sharing an id: --choose could not tell them apart.
    const collided = [...new Set(groups.map((g) => g.id))].filter((id) => groups.filter((g) => g.id === id).length > 1);
    for (const id of collided) {
      const note = ambiguity(id, rules.filter((r) => r.id === id));
      if (chosen.has(id) || setting.value === "ask_at_gate") throw new Refusal(note ?? `id collision on ${id}`);
    }
    const other = rules.filter((r) => !groups.some((g) => g.members.includes(r)));
    for (const g of groups) {
      const clash = other.filter((r) => r.id === g.id);
      if (clash.length > 0 && (chosen.has(g.id) || setting.value === "ask_at_gate")) throw new Refusal(ambiguity(g.id, [...g.members, ...clash]) ?? `id collision on ${g.id}`);
    }
    if (groups.length === 0) {
      out.out.push("No duplicate rules.");
      return 0;
    }

    // ask_at_gate: a group whose copies differ in wording needs a person's pick.
    const pending = setting.value === "ask_at_gate" ? groups.filter((g) => g.wordings.length > 1 && !chosen.has(g.id)) : [];
    if (pending.length > 0) {
      out.out.push("practices.near_duplicate = ask_at_gate: pick the wording that stays for each rule below. The earliest affirmed date is kept either way. Nothing was written.");
      for (const group of pending) {
        out.out.push(`${group.id} (${HEADINGS[group.kind].slice(3)})`);
        group.wordings.forEach((w, i) => {
          const dates = group.members.filter((m) => m.text === w).map((m) => m.affirmed ?? "unaffirmed");
          out.out.push(`  ${i + 1}. ${w}   [${dates.join(", ")}]`);
        });
      }
      out.out.push(`Re-run with ${pending.map((g) => `--choose ${g.id}=<n>`).join(" ")}`);
      return 2;
    }
    for (const [id, n] of chosen) {
      const group = groups.find((g) => g.id === id);
      if (group === undefined) throw new Refusal(`--choose ${id}: no duplicate group with that id`);
      if (n < 1 || n > group.wordings.length) throw new Refusal(`--choose ${id}=${n}: pick 1 to ${group.wordings.length}`);
    }

    const history = readHistory(ctx);
    const ref = nowStamp();
    let entryNumber = nextHistoryNumber(history);
    const entries: HistoryEntry[] = [];
    const notes: Note[] = [];
    const eol = detectEol(md);
    const lines = splitLines(md);
    const drop: number[] = [];
    const approvedBy = `${approvedName} (automatic: practices.near_duplicate=${setting.value}, no typed line)`;
    for (const group of groups) {
      const keep = earliest(group.members);
      const wordingN = setting.value === "ask_at_gate" ? chosen.get(group.id) : undefined;
      const keepText = wordingN === undefined ? keep.text : group.wordings[wordingN - 1];
      if (keepText !== keep.text) {
        lines[keep.line] = `- ${keepText}${keep.affirmed === null ? "" : ` (affirmed ${keep.affirmed})`}`;
      }
      for (const copy of group.members) {
        if (copy === keep) continue;
        drop.push(copy.line);
        const reason = `duplicate of ${group.id} (practices.near_duplicate=${setting.value}); earliest affirmed copy kept`;
        entries.push({ n: entryNumber, oldId: group.id, text: escapeRuleText(copy.text), affirmed: copy.affirmed, outcome: "duplicate-removed", replacedBy: group.id, reason, decisionRef: ref });
        notes.push(noteFor("dedupe-skip", { id: group.id, text: copy.text }, group.id, reason, approvedBy, entryNumber));
        entryNumber++;
      }
    }
    const dropped = new Set(drop);
    const newMd = lines.filter((_, i) => !dropped.has(i)).join(eol);
    commit(ctx, md, newMd, appendHistory(ctx, entries), notes, out);
    out.out.push(`Removed ${entries.length} duplicate copies (${entries.map((e) => `S${e.n}`).join(", ")}), kept the earliest of each.`);
    return 0;
  });
}

// --- supersede and remove ---

const VERB = /\b(?:retire|supersede|remove)\b/i;
const ID_TOKEN = /\b[MF]-[0-9A-Za-z]+\b/g;

/** The typed line must carry a retire verb and exactly the ids being acted on, no more and no fewer. */
function checkTypedLine(typed: string, expected: string[], challenge: string): void {
  const wrong = (why: string): Refusal => new Refusal(`the typed line ${why}; the person must type exactly: ${challenge}`);
  if (/^(?:approve|approved|yes|y|ok|okay|confirm)\.?$/i.test(typed.trim())) {
    throw new Refusal(`a bare approval is not a typed line; the person must type exactly: ${challenge}`);
  }
  if (!VERB.test(typed)) throw wrong("does not say retire, supersede or remove");
  const named = new Map((typed.match(ID_TOKEN) ?? []).map((t) => [t.toLowerCase(), t] as const));
  const want = new Set(expected.map((t) => t.toLowerCase()));
  const missing = expected.filter((t) => !named.has(t.toLowerCase()));
  const extra = [...named].filter(([k]) => !want.has(k)).map(([, original]) => original);
  if (missing.length > 0) throw wrong(`does not name ${missing.join(", ")}`);
  if (extra.length > 0) throw wrong(`names ${extra.join(", ")}, which this command does not act on`);
  const squash = (t: string): string => t.trim().replace(/\s+/g, " ").toLowerCase();
  if (squash(typed) !== squash(challenge)) throw wrong("is not the exact line (a negation or any other word on the line is refused)");
}

/** --since and --draft can only narrow the window (the proof also needs the challenge's own issue time); they never widen it. */
function sinceOf(args: string[]): number {
  const given = flag(args, "since");
  if (given !== undefined) {
    const at = Date.parse(given);
    if (Number.isNaN(at)) throw new Refusal(`--since "${given}" is not a timestamp`, 64);
    return Math.floor(at / 1000) * 1000;
  }
  const draft = flag(args, "draft");
  if (draft !== undefined) {
    try {
      return Math.floor(statSync(draft).mtimeMs / 1000) * 1000;
    } catch {
      throw new Refusal(`--draft ${draft} not found`);
    }
  }
  return 0;
}

function cmdRetire(ctx: Context, args: string[], action: "supersede" | "remove", out: Output): number {
  const reasonArg = flag(args, "reason");
  if (reasonArg === undefined || reasonArg.trim() === "") throw new Refusal(`${action} needs --reason "<text>"`);
  const reason = noteField(reasonArg, "--reason");
  const oldId = action === "supersede" ? flag(args, "old") : flag(args, "rule");
  if (oldId === undefined) throw new Refusal(action === "supersede" ? "supersede needs --old <id> --new <id> --reason <text>" : "remove needs --rule <id> --reason <text>", 64);
  const newId = action === "supersede" ? flag(args, "new") : undefined;
  if (action === "supersede" && newId === undefined) throw new Refusal("supersede needs --new <id>", 64);
  for (const id of [oldId, newId]) {
    if (id !== undefined && !/^[MF]-[0-9a-f]{6}$/.test(id)) throw new Refusal(`"${id}" is not a rule id (M- or F- and 6 hex characters)`, 64);
  }
  const approvedName = noteField(flag(args, "approved-by") ?? "unspecified", "--approved-by");
  const typedArg = flag(args, "typed-line");
  const since = sinceOf(args);

  return withLock(ctx, () => {
    guardJournal(ctx);
    const { md, rules } = loadProject(ctx);
    const history = readHistory(ctx);
    const matches = rules.filter((r) => r.id === oldId);
    if (matches.length === 0) {
      const prior = history.find((e) => e.oldId === oldId && (e.outcome === "superseded" || e.outcome === "removed"));
      if (prior !== undefined) throw new Refusal(`${oldId} is already retired: it is in the rule history as S${prior.n} (${prior.outcome}) and is not in project.md`);
      throw new Refusal(`unknown rule id ${oldId}; run \`flex-practices ids\` to list them`);
    }
    const trouble = ambiguity(oldId, matches);
    if (trouble !== null) throw new Refusal(trouble);
    const rule = matches[0];
    if (newId !== undefined) {
      if (newId === oldId) throw new Refusal("--new must name a different rule than --old");
      const replacing = rules.filter((r) => r.id === newId);
      if (replacing.length === 0) throw new Refusal(`unknown replacing rule id ${newId}; it must already be in project.md`);
      const clash = ambiguity(newId, replacing);
      if (clash !== null && new Set(replacing.map((r) => r.key)).size > 1) throw new Refusal(clash);
    }

    // T3: an affirmed rule is retired only by a line the person typed that names what it approves.
    let approvedBy = approvedName;
    let proven: { ids: string[]; challenge: string; messageId: string } | null = null;
    if (rule.affirmed !== null) {
      const challenge = challengeFor(action, oldId, newId ?? null, ctx.space);
      const ids = newId === undefined ? [oldId] : [oldId, newId];
      if (typedArg === undefined || typedArg.trim() === "") {
        throw new Refusal(`${oldId} was affirmed on ${rule.affirmed}; retiring it needs --typed-line with the line the person typed. The person must type exactly: ${challenge}`);
      }
      if (/[\r\n\u0085\u2028\u2029]/.test(typedArg)) throw new Refusal("--typed-line must be one line");
      const typed = typedArg.trim();
      checkTypedLine(typed, ids, challenge);
      const issued = readChallenge(ctx, action, ids, challenge);
      if (issued === null) {
        throw new Refusal(`no challenge was issued for "${challenge}" (or it was already used): run \`flex-practices challenge ${action === "supersede" ? `--old ${oldId} --new ${newId}` : `--rule ${oldId}`}\` (or \`check --draft\`), show the person that line, and have them type it after that`);
      }
      const issuedMs = Date.parse(issued.issuedAt);
      if (nowMs() - issuedMs >= CHALLENGE_TTL_MS) throw new Refusal(`the challenge "${challenge}" expired (24 h); issue it again and have the person type the line after that`);
      settleTurns(ctx);
      const proof = proveTypedLine(ctx, typed, Math.max(since, Math.floor(issuedMs / 1000) * 1000));
      if (!proof.ok) {
        throw new Refusal(`the line is well formed but no person typed it: ${proof.reason}. The person must type exactly: ${challenge}. A line passed on the command line, or written by the agent or a host, does not count.${legacyNote(ctx)}`);
      }
      proven = { ids, challenge, messageId: proof.messageId as string };
      approvedBy = `${approvedName} (typed line sha256:${sha(typed)}; matched HUMAN_TURN ${proof.timestamp} Message Id ${proof.messageId})`;
    } else {
      approvedBy = `${approvedName} (rule never affirmed, no typed line needed)`;
    }

    const entry: HistoryEntry = {
      n: nextHistoryNumber(history),
      oldId,
      text: escapeRuleText(rule.text),
      affirmed: rule.affirmed,
      outcome: action === "supersede" ? "superseded" : "removed",
      replacedBy: newId ?? null,
      reason,
      decisionRef: nowStamp(),
    };
    const when = today();
    const pointer = pointerLine(action === "supersede" ? `${oldId} superseded by ${newId} on ${when} (S${entry.n})` : `${oldId} removed on ${when} (S${entry.n})`);
    const newMd = addCorrections(removeLines(md, [rule.line]), [pointer]);
    const note = noteFor(action, rule, newId ?? null, reason, approvedBy, entry.n, proven?.messageId ?? null);
    commit(ctx, md, newMd, appendHistory(ctx, [entry]), [note], out);
    if (proven !== null) {
      consumeChallenge(ctx, action, proven.ids, proven.challenge);
      recordUsedMessage(ctx, proven.messageId);
    }
    out.out.push(`${action === "supersede" ? `Superseded ${oldId} by ${newId}` : `Removed ${oldId}`}: history entry S${entry.n}, Corrections pointer added, MEMORY_EDIT note recorded.`);
    return 0;
  });
}

// --- challenge: issue the line a person must type ---

function cmdChallenge(ctx: Context, args: string[], out: Output): number {
  const rule = flag(args, "rule");
  const oldId = rule ?? flag(args, "old");
  const newId = rule === undefined ? flag(args, "new") : undefined;
  if (oldId === undefined || (rule === undefined && newId === undefined)) throw new Refusal("challenge needs --rule <id>, or --old <id> --new <id>", 64);
  for (const id of [oldId, newId]) {
    if (id !== undefined && !/^[MF]-[0-9a-f]{6}$/.test(id)) throw new Refusal(`"${id}" is not a rule id (M- or F- and 6 hex characters)`, 64);
  }
  const { rules } = loadProject(ctx);
  const hit = rules.filter((r) => r.id === oldId);
  if (hit.length === 0) throw new Refusal(`unknown rule id ${oldId}; run \`flex-practices ids\` to list them`);
  if (hit[0].affirmed === null) {
    out.out.push(`${oldId} was never affirmed: no typed line is needed.`);
    return 0;
  }
  const action = newId === undefined ? "remove" : "supersede";
  const line = challengeFor(action, oldId, newId ?? null, ctx.space);
  const issued = issueChallenge(ctx, action, newId === undefined ? [oldId] : [oldId, newId], line);
  out.out.push(`the person must type exactly: ${line}\n(challenge issued ${issued.issuedAt}; the line only counts if typed after that, once, within 24 h, and the command waits until it is ${MIN_TURN_AGE_MS / 1000} s old)`);
  return 0;
}

// --- lint ---

function cmdLint(ctx: Context, _args: string[], out: Output): number {
  const findings = lint(ctx);
  for (const rule of LINT_RULES) {
    const mine = findings.filter((f) => f.rule === rule);
    const failures = mine.filter((f) => f.level !== "legacy");
    const legacy = mine.length - failures.length;
    out.out.push(`${failures.length === 0 ? "PASS" : "FAIL"}  ${rule}${failures.length === 0 && legacy > 0 ? ` (${legacy} legacy)` : ""}`);
    for (const f of mine) out.out.push(`    ${f.level === "legacy" ? "legacy: " : ""}${f.message}`);
  }
  return findings.some((f) => f.level !== "legacy") ? 1 : 0;
}

// --- Entry point ---

const USAGE = [
  "Usage: flex-practices <ids|check|dedupe|supersede|remove|lint> [options]",
  "  ids",
  "  check --draft <discovered-rules.md>",
  "  dedupe [--choose <id>=<n>]... [--approved-by <name>]",
  "  supersede --old <id> --new <id> --reason <text> --typed-line <text> [--draft <file> | --since <iso>] [--approved-by <name>]",
  "  remove --rule <id> --reason <text> --typed-line <text> [--draft <file> | --since <iso>] [--approved-by <name>]",
  "  challenge --rule <id> | --old <id> --new <id>",
  "  lint",
  "Common: [--space <name>] [--project-dir <path>]",
].join("\n");

function main(argv: string[]): number {
  const [command, ...args] = argv;
  const out: Output = { out: [] };
  let code: number;
  try {
    const ctx = context(args);
    switch (command) {
      case "ids": code = cmdIds(ctx, args, out); break;
      case "check": code = cmdCheck(ctx, args, out); break;
      case "dedupe": code = cmdDedupe(ctx, args, out); break;
      case "supersede": code = cmdRetire(ctx, args, "supersede", out); break;
      case "remove": code = cmdRetire(ctx, args, "remove", out); break;
      case "challenge": code = cmdChallenge(ctx, args, out); break;
      case "lint": code = cmdLint(ctx, args, out); break;
      default:
        process.stderr.write(`${USAGE}\n`);
        return 64;
    }
  } catch (e) {
    if (out.out.length > 0) process.stdout.write(`${out.out.join("\n")}\n`);
    process.stderr.write(`flex-practices: ${e instanceof Error ? e.message : String(e)}\n`);
    return e instanceof Refusal ? e.code : 1;
  }
  if (out.out.length > 0) process.stdout.write(`${out.out.join("\n")}\n`);
  return code;
}

/**
 * The command, with the values a test may inject (the clock, the engine command, a failure or crash or
 * foreign edit at a step). Nothing here reads them from the environment; the entry point below passes none.
 */
export function runCli(argv: string[], inject: Injected = {}): number {
  injected = inject;
  setClock(inject.now);
  try {
    return main(argv);
  } finally {
    injected = {};
    setClock(undefined);
  }
}

if (import.meta.main) process.exitCode = runCli(process.argv.slice(2));
