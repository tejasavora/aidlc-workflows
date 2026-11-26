// flex-practices: rule identity, project.md rule parsing, rule history, lint.
//
// Self-contained on purpose: a plugin tool ships into the harness tools folder
// and runs on a copy install and a native one, so it imports nothing from the
// framework. Shared by the `flex-practices` command and the doctor check.
// Deterministic; every function here is pure or read-only except the writers
// named in flex-practices.ts.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export type RuleKind = "M" | "F";
export type NearDuplicate = "keep_earliest" | "ask_at_gate";

export const HEADINGS: Record<RuleKind, string> = { M: "## Mandated", F: "## Forbidden" };
export const HISTORY_FILE = "project-rules-superseded.md";
export const HISTORY_POINTER = `rule-history/${HISTORY_FILE}`;

const LIST_MARKER = /^(?:[-*+]|\d+[.)])\s+/;
// The engine (practicesRulesToAdd, core/tools/aidlc-state.ts) strips a TERMINAL run of
// `(affirmed YYYY-MM-DD)` stamps and nothing else; so does this plugin. A stamp inside the
// text is part of the rule. Deviation: any whitespace may precede a stamp, not one space.
const TERMINAL_STAMPS = /(?:\s+\(affirmed (\d{4}-\d{2}-\d{2})\))+$/;
const ZERO_WIDTH = /\u200B|\u200C|\u200D|\u2060|\uFEFF/g;

/**
 * The matching key. Documented deviations from the engine's comparison, which is exact apart from
 * the terminal stamps: zero-width characters are removed, every whitespace run (a no-break space
 * included) becomes one space, one final full stop is dropped, and case is ignored.
 */
export function ruleKey(text: string): string {
  let key = text.replace(ZERO_WIDTH, "").trim().replace(LIST_MARKER, "").replace(TERMINAL_STAMPS, "").trim().replace(/\s+/g, " ");
  if (key.endsWith(".")) key = key.slice(0, -1).trimEnd();
  return key.toLowerCase();
}

/** `M` or `F`, a dash, and the first 6 hex characters of sha256(ruleKey). */
export function ruleId(kind: RuleKind, text: string): string {
  return `${kind}-${createHash("sha256").update(ruleKey(text)).digest("hex").slice(0, 6)}`;
}

export interface Rule {
  kind: RuleKind;
  /** Zero-based line index in the file. */
  line: number;
  /** The rule as written, marker and terminal stamps removed, spacing kept. */
  text: string;
  /** Earliest terminal `(affirmed date)` stamp, or null for a rule never affirmed. */
  affirmed: string | null;
  key: string;
  id: string;
}

export function detectEol(content: string): string {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

export function splitLines(content: string): string[] {
  return content.split(/\r?\n/);
}

/**
 * Which lines are live markdown: not inside a fenced code block (the fence lines included) and not
 * inside an HTML comment body. A `##` heading counts only on a live line.
 */
export function liveLines(lines: string[]): boolean[] {
  const live: boolean[] = [];
  let fence: { ch: string; len: number } | null = null;
  let inComment = false;
  for (const raw of lines) {
    if (fence !== null) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(raw);
      if (close !== null && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
      live.push(false);
      continue;
    }
    if (inComment) {
      if (raw.includes("-->")) inComment = false;
      live.push(false);
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (open !== null) {
      fence = { ch: open[1][0], len: open[1].length };
      live.push(false);
      continue;
    }
    const lastOpen = raw.lastIndexOf("<!--");
    const opensComment = lastOpen >= 0 && raw.indexOf("-->", lastOpen) < 0;
    if (opensComment) inComment = true;
    live.push(!(opensComment && raw.trimStart().startsWith("<!--")));
  }
  return live;
}

/** [start, end) line range of the body of a `## Heading` section (headings inside a fence or comment do not count), or null. */
export function sectionRange(lines: string[], heading: string, live: boolean[] = liveLines(lines)): [number, number] | null {
  const start = lines.findIndex((l, i) => live[i] && l.trimEnd() === heading);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (live[i] && /^## /.test(lines[i])) {
      end = i;
      break;
    }
  }
  return [start + 1, end];
}

export function parseRuleLine(kind: RuleKind, line: number, raw: string): Rule | null {
  const trimmed = raw.replace(ZERO_WIDTH, "").trim();
  if (trimmed === "" || trimmed.startsWith("<!--") || trimmed.startsWith("#")) return null;
  const text = trimmed.replace(LIST_MARKER, "").replace(TERMINAL_STAMPS, "").trim();
  if (text === "") return null;
  const run = TERMINAL_STAMPS.exec(trimmed.replace(LIST_MARKER, ""));
  const dates = run === null ? [] : [...run[0].matchAll(/(\d{4}-\d{2}-\d{2})/g)].map((m) => m[1]).sort();
  return { kind, line, text, affirmed: dates[0] ?? null, key: ruleKey(text), id: ruleId(kind, text) };
}

/** True for a line that can be a rule: live, not indented (a sub-bullet or continuation is not a rule). */
export function isRuleCandidate(lines: string[], live: boolean[], i: number): boolean {
  return live[i] && lines[i].length > 0 && !/^\s/.test(lines[i]);
}

/** Every rule under `## Mandated` and `## Forbidden` of one memory file, in file order. */
export function parseRules(projectMd: string): Rule[] {
  const lines = splitLines(projectMd);
  const live = liveLines(lines);
  const rules: Rule[] = [];
  for (const kind of ["M", "F"] as const) {
    const range = sectionRange(lines, HEADINGS[kind], live);
    if (range === null) continue;
    for (let i = range[0]; i < range[1]; i++) {
      if (!isRuleCandidate(lines, live, i)) continue;
      const rule = parseRuleLine(kind, i, lines[i]);
      if (rule !== null) rules.push(rule);
    }
  }
  return rules;
}

// --- Paths and settings ---

export interface Context {
  projectDir: string;
  harnessDir: string;
  space: string;
}

export const SPACE_NAME = /^[A-Za-z0-9._-]+$/;

/** A space name that is one safe path segment: letters, digits, dot, underscore, hyphen; never `.` or `..`. */
export function checkSpaceName(name: string, source: string): string {
  if (!SPACE_NAME.test(name) || name === "." || name === "..") {
    throw new Error(`${source} "${name}" is not a valid space name (letters, digits, dot, underscore and hyphen only; not . or ..)`);
  }
  return name;
}

/** The space directory, after proving it resolves under `<project>/aidlc/spaces` and is not a symlink out of it. */
export function checkedSpaceDir(projectDir: string, space: string): string {
  checkSpaceName(space, "space");
  const root = resolve(projectDir, "aidlc", "spaces");
  const dir = resolve(root, space);
  if (dirnameOf(dir) !== root) throw new Error(`space "${space}" does not resolve under ${root}`);
  if (existsSync(dir)) {
    if (lstatSync(dir).isSymbolicLink()) throw new Error(`space directory ${dir} is a symlink; refusing`);
    if (existsSync(root) && !realpathSync(dir).startsWith(`${realpathSync(root)}${sep}`)) throw new Error(`space "${space}" resolves outside ${root}`);
  }
  return dir;
}

function dirnameOf(path: string): string {
  return path.slice(0, path.lastIndexOf(sep));
}

/** The name in aidlc/active-space; throws for a name that is not a valid space name. "default" when absent, empty or naming no space directory. */
export function activeSpaceOf(projectDir: string): string {
  let name = "";
  try {
    name = readFileSync(join(projectDir, "aidlc", "active-space"), "utf-8").trim();
  } catch {
    return "default";
  }
  if (name === "") return "default";
  checkSpaceName(name, "aidlc/active-space");
  return existsSync(join(projectDir, "aidlc", "spaces", name)) ? name : "default";
}

/** Refuse when `base` or any component of `target` below it is a symlink (lstat on every component; a missing one ends the walk). */
export function assertNoSymlink(base: string, target: string): void {
  const rel = relative(base, target);
  if (rel.startsWith("..")) throw new Error(`${target} is not under ${base}`);
  let current = base;
  for (const part of ["", ...rel.split(sep).filter((x) => x !== "")]) {
    current = part === "" ? base : join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error(`${current} is a symlink; refusing to read or write through it`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR") return;
      throw e;
    }
  }
}

export function spaceDir(ctx: Context): string {
  return checkedSpaceDir(ctx.projectDir, ctx.space);
}
const inSpace = (ctx: Context, ...parts: string[]): string => {
  const base = spaceDir(ctx);
  const path = join(base, ...parts);
  assertNoSymlink(base, path);
  return path;
};
export const memoryDir = (ctx: Context): string => inSpace(ctx, "memory");
export const projectMdPath = (ctx: Context): string => inSpace(ctx, "memory", "project.md");
export const historyDir = (ctx: Context): string => inSpace(ctx, "rule-history");
export const historyPath = (ctx: Context): string => inSpace(ctx, "rule-history", HISTORY_FILE);
export const settingsPath = (ctx: Context): string => inSpace(ctx, "flex-practices.json");

// Runtime files (lock, journal, challenges) live under aidlc/.aidlc-sessions/, which an install
// git-ignores, never in the tracked space directory.
export const sessionsDirOf = (ctx: Context): string => join(ctx.projectDir, "aidlc", ".aidlc-sessions");
export function runtimePath(ctx: Context, ...parts: string[]): string {
  const path = join(sessionsDirOf(ctx), "flex-practices", ...parts);
  assertNoSymlink(join(ctx.projectDir, "aidlc"), path);
  return path;
}
export const lockPath = (ctx: Context): string => runtimePath(ctx, `${ctx.space}.lock`);
export const journalPath = (ctx: Context): string => runtimePath(ctx, `${ctx.space}.journal.json`);

/** practices.near_duplicate from aidlc/spaces/<space>/flex-practices.json; keep_earliest when absent or unreadable. */
export function readNearDuplicate(ctx: Context): { value: NearDuplicate; note: string | null } {
  const path = settingsPath(ctx);
  if (!existsSync(path)) return { value: "keep_earliest", note: null };
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    const practices = (parsed as { practices?: { near_duplicate?: unknown } } | null)?.practices;
    const value = practices?.near_duplicate;
    if (value === undefined) return { value: "keep_earliest", note: null };
    if (value === "keep_earliest" || value === "ask_at_gate") return { value, note: null };
    return { value: "keep_earliest", note: `practices.near_duplicate "${String(value)}" in ${path} is not keep_earliest or ask_at_gate; using keep_earliest` };
  } catch {
    return { value: "keep_earliest", note: `${path} is not valid JSON; using keep_earliest` };
  }
}

// --- Note text safety ---

// `engine audit append-raw` turns every backslash-n in a body into a newline, so a value that
// carries one (or a real line break of any kind) could start a new line in the note.
const NOTE_BREAKS = /\\n|[\r\n\u0085\u2028\u2029]/;

/** Throws when a value typed for a note field could break out of its line. */
export function refuseNoteInjection(value: string, label: string): string {
  if (NOTE_BREAKS.test(value)) {
    throw new Error(`${label} must be one plain line: no real line break (CR, LF, U+0085, U+2028, U+2029) and no backslash followed by n`);
  }
  return value.trim();
}

/**
 * Rule text read from the file is data, not input: it is escaped, never refused. Every backslash
 * becomes a backslash followed by u005c, so a backslash in the result is only ever followed by `u` and
 * append-raw's backslash-n expansion finds nothing to expand; every line-break character becomes
 * its backslash-u-XXXX form.
 */
export function escapeRuleText(text: string): string {
  return text
    .replace(/\\/g, "\\u005c")
    .replace(/[\r\n\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// --- Rule history ---

export interface HistoryEntry {
  n: number;
  oldId: string;
  text: string;
  affirmed: string | null;
  outcome: string;
  replacedBy: string | null;
  reason: string;
  decisionRef: string;
  /** An entry this plugin did not write (a hand-written history file): no MEMORY_EDIT note is expected for it. */
  legacy?: boolean;
}

export function parseHistory(content: string): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  const blocks = splitLines(content).reduce<{ n: number; head: string; lines: string[] }[]>((acc, line) => {
    const head = /^## S(\d+)(?!\d)(.*)$/.exec(line);
    if (head) acc.push({ n: Number(head[1]), head: head[2], lines: [] });
    else if (acc.length > 0) acc[acc.length - 1].lines.push(line);
    return acc;
  }, []);
  for (const block of blocks) {
    const field = (name: string): string => {
      const prefix = `- ${name}: `;
      const hit = block.lines.find((l) => l.startsWith(prefix));
      return hit === undefined ? "" : hit.slice(prefix.length).trim();
    };
    const mine = block.head.trim() === "" && block.lines.some((l) => l.startsWith("- Old rule: "));
    if (mine) {
      const affirmed = field("Affirmed");
      const replacedBy = field("Replaced by");
      entries.push({
        n: block.n,
        oldId: field("Old rule"),
        text: field("Text"),
        affirmed: affirmed === "" || affirmed === "none" ? null : affirmed,
        outcome: field("Outcome"),
        replacedBy: replacedBy === "" || replacedBy === "none" ? null : replacedBy,
        reason: field("Reason"),
        decisionRef: field("Decision ref"),
      });
      continue;
    }
    // A hand-written entry: `## S1. Mandated, affirmed 2026-10-15`, the rule as the first bullet.
    const kind: RuleKind | null = /Mandated/i.test(block.head) ? "M" : /Forbidden/i.test(block.head) ? "F" : null;
    const bullet = block.lines.find((l) => /^- /.test(l) && !/^- (?:Replaced by|Section it left|Reason|Outcome|Affirmed|Text|Old rule|Decision ref):/.test(l));
    const rule = kind !== null && bullet !== undefined ? parseRuleLine(kind, 0, bullet) : null;
    entries.push({
      n: block.n,
      oldId: rule?.id ?? "",
      text: rule?.text ?? "",
      affirmed: rule?.affirmed ?? null,
      outcome: field("Replaced by") === "" ? "removed" : "superseded",
      replacedBy: null,
      reason: "",
      decisionRef: "",
      legacy: true,
    });
  }
  return entries;
}

export function readHistory(ctx: Context): HistoryEntry[] {
  const path = historyPath(ctx);
  return existsSync(path) ? parseHistory(readFileSync(path, "utf-8")) : [];
}

export function nextHistoryNumber(entries: HistoryEntry[]): number {
  return entries.reduce((max, e) => Math.max(max, e.n), 0) + 1;
}

export const HISTORY_HEADER = [
  "# Project rules superseded or removed",
  "",
  "Retired rules, kept for the record. This folder sits outside `memory/` on purpose:",
  "nothing that loads method files as binding rules reads it. Written by the",
  "`flex-practices` command; do not import or load this file.",
  "",
].join("\n");

export function renderHistoryEntry(entry: HistoryEntry): string {
  return [
    `## S${entry.n}`,
    "",
    `- Old rule: ${entry.oldId}`,
    `- Text: ${entry.text}`,
    `- Affirmed: ${entry.affirmed ?? "none"}`,
    `- Outcome: ${entry.outcome}`,
    `- Replaced by: ${entry.replacedBy ?? "none"}`,
    `- Reason: ${entry.reason}`,
    `- Decision ref: ${entry.decisionRef}`,
    "",
  ].join("\n");
}

// --- Files, never through a symlink ---

export interface Found {
  path: string;
  symlink: boolean;
}

/** Every file under `dir`, symlinks reported and never followed (lstat). */
export function walkAll(dir: string, out: Found[] = []): Found[] {
  let names: string[];
  try {
    if (!lstatSync(dir).isDirectory()) return out;
    names = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) out.push({ path, symlink: true });
    else if (stat.isDirectory()) walkAll(path, out);
    else if (stat.isFile()) out.push({ path, symlink: false });
  }
  return out;
}

function readText(path: string): string | null {
  try {
    if (lstatSync(path).isSymbolicLink() || statSync(path).size > 4 * 1024 * 1024) return null;
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

// --- Audit notes and the person's turns ---

function auditFiles(ctx: Context): string[] {
  return walkAll(spaceDir(ctx))
    .filter((f) => !f.symlink && f.path.endsWith(".md") && relative(spaceDir(ctx), f.path).split(sep).includes("audit"))
    .map((f) => f.path);
}

function blocksOf(content: string): string[] {
  return content.split(/\r?\n(?=## )/).filter((b) => b.startsWith("## "));
}

const ownLine = (block: string, label: string): string | null => {
  const hit = new RegExp(`^\\*\\*${label}\\*\\*: (.*)$`, "m").exec(block);
  return hit === null ? null : hit[1].trim();
};

/** Plugin-written MEMORY_EDIT notes: heading `MEMORY_EDIT project.md <action> <rule-id>`, its own Timestamp line right after, and the History Entry line in the same block. */
export function memoryEditNotes(ctx: Context): { action: string; ruleId: string; entry: string; timestamp: string }[] {
  const notes: { action: string; ruleId: string; entry: string; timestamp: string }[] = [];
  for (const file of auditFiles(ctx)) {
    const content = readText(file);
    if (content === null) continue;
    for (const block of blocksOf(content)) {
      const lines = block.split(/\r?\n/);
      const head = /^## MEMORY_EDIT project\.md (supersede|remove|dedupe-skip) ([MF]-[0-9a-f]{6})$/.exec(lines[0] ?? "");
      const stamp = /^\*\*Timestamp\*\*: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)$/.exec(lines[1] ?? "");
      if (head === null || stamp === null) continue;
      const end = lines.findIndex((l, i) => i > 1 && l === "---");
      const body = lines.slice(2, end < 0 ? undefined : end).join("\n");
      const entry = /^\*\*History Entry\*\*: (S\d+)$/m.exec(body);
      if (entry !== null) notes.push({ action: head[1], ruleId: head[2], entry: entry[1], timestamp: stamp[1] });
    }
  }
  return notes;
}

export interface TurnProof {
  ok: boolean;
  timestamp?: string;
  messageId?: string;
  reason?: string;
}

let clockOverride: number | undefined;
/** Tests inject the clock through runCli; production never sets it. */
export function setClock(ms: number | undefined): void {
  clockOverride = ms;
}

/** The clock: the real time, or the value a test injected through runCli. */
export function nowMs(): number {
  return clockOverride ?? Date.now();
}

/** The same settle rule as the engine's host-turn take-back: a turn must be this old before it counts. */
export const MIN_TURN_AGE_MS = 120_000;
export const CHALLENGE_TTL_MS = 24 * 60 * 60 * 1000;

/** The engine's HUMAN_TURN fields that make a typed line provable, and the first release that writes them with the host-turn settle. */
export const T3_FIELDS = "Origin, Source and Message Id";
export const T3_MIN_ENGINE = "2.11.4";

const norm = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();

/** True when a Claude Code turn still waits to be settled (a pending marker): its HUMAN_TURN may be a host turn. */
export function claudeTurnsPending(ctx: Context): boolean {
  try {
    return readdirSync(join(sessionsDirOf(ctx), "claude-turns")).some((n) => n.endsWith(".json"));
  } catch {
    return false;
  }
}

interface TurnRow {
  event: string | null;
  origin: string | null;
  source: string | null;
  messageId: string | null;
  timestamp: string | null;
}

function turnRows(ctx: Context): TurnRow[] {
  const rows: TurnRow[] = [];
  for (const file of auditFiles(ctx)) {
    const content = readText(file);
    if (content === null) continue;
    for (const block of blocksOf(content)) {
      const event = ownLine(block, "Event");
      if (event === "HUMAN_TURN" || event === "HOST_TURN") {
        rows.push({ event, origin: ownLine(block, "Origin"), source: ownLine(block, "Source"), messageId: ownLine(block, "Message Id"), timestamp: ownLine(block, "Timestamp") });
      }
    }
  }
  return rows;
}

const legacyHuman = (r: TurnRow): boolean => r.event === "HUMAN_TURN" && (r.origin === null || r.source === null || r.messageId === null);

/** The sentence a refusal adds when the audit holds person-turn rows an older engine wrote. */
export function legacyNote(ctx: Context): string {
  const n = turnRows(ctx).filter(legacyHuman).length;
  return n === 0 ? "" : ` This install's audit holds ${n} HUMAN_TURN row${n === 1 ? "" : "s"} without ${T3_FIELDS} (written by an engine older than ${T3_MIN_ENGINE}); such rows can never prove a typed line, so upgrade AI-DLC to ${T3_MIN_ENGINE} or later.`;
}

function versionOf(ctx: Context): string | null {
  for (const file of [join(ctx.projectDir, ctx.harnessDir, "tools", "aidlc-version.ts"), join(ctx.projectDir, ".aidlc-version")]) {
    const text = readText(file);
    const hit = text === null ? null : /(\d+\.\d+\.\d+)/.exec(text);
    if (hit !== null) return hit[1];
  }
  return null;
}

const versionAtLeast = (have: string, need: string): boolean => {
  const a = have.split(".").map(Number);
  const b = need.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};

/** Whether a typed line can be proven on this install: an engine that writes the fields, and no newest person turn without them. */
export function t3Provable(ctx: Context): { ok: boolean; why: string } {
  const version = versionOf(ctx);
  if (version === null) return { ok: false, why: `the engine version cannot be read; a typed line needs ${T3_MIN_ENGINE} or later` };
  if (!versionAtLeast(version, T3_MIN_ENGINE)) return { ok: false, why: `engine ${version} does not write ${T3_FIELDS} on HUMAN_TURN rows; a typed line needs ${T3_MIN_ENGINE} or later` };
  const humans = turnRows(ctx).filter((r) => r.event === "HUMAN_TURN" && r.timestamp !== null).sort((a, b) => (a.timestamp as string).localeCompare(b.timestamp as string));
  const last = humans.at(-1);
  if (last !== undefined && legacyHuman(last)) return { ok: false, why: `the newest HUMAN_TURN row lacks ${T3_FIELDS} (an older engine wrote it); upgrade to ${T3_MIN_ENGINE} or later` };
  return { ok: true, why: `engine ${version} writes ${T3_FIELDS}; a typed line can be proven` };
}

// --- Challenges: what the person is asked to type, issued once and used once ---

export interface Challenge {
  space: string;
  action: "supersede" | "remove";
  ids: string[];
  line: string;
  issuedAt: string;
}

const challengeKey = (action: string, ids: string[], line: string): string => createHash("sha256").update(`${action}\n${[...ids].sort().join(",")}\n${norm(line)}`).digest("hex").slice(0, 16);
const challengePath = (ctx: Context, action: string, ids: string[], line: string): string => runtimePath(ctx, "challenges", `${ctx.space}-${challengeKey(action, ids, line)}.json`);

function writeSmall(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content, "utf-8");
  renameSync(tmp, path);
}

export function readChallenge(ctx: Context, action: "supersede" | "remove", ids: string[], line: string): Challenge | null {
  const text = readText(challengePath(ctx, action, ids, line));
  if (text === null) return null;
  try {
    const c = JSON.parse(text) as Challenge;
    return c.space === ctx.space && c.action === action && norm(c.line) === norm(line) && typeof c.issuedAt === "string" && !Number.isNaN(Date.parse(c.issuedAt)) ? c : null;
  } catch {
    return null;
  }
}

/** Issue a challenge, or return the unexpired one already issued (its issued_at stands, so a person who typed it already is not asked again). */
export function issueChallenge(ctx: Context, action: "supersede" | "remove", ids: string[], line: string): Challenge {
  const held = readChallenge(ctx, action, ids, line);
  if (held !== null && nowMs() - Date.parse(held.issuedAt) < CHALLENGE_TTL_MS) return held;
  const fresh: Challenge = { space: ctx.space, action, ids: [...ids], line, issuedAt: new Date(nowMs()).toISOString() };
  writeSmall(challengePath(ctx, action, ids, line), `${JSON.stringify(fresh)}\n`);
  return fresh;
}

export function consumeChallenge(ctx: Context, action: "supersede" | "remove", ids: string[], line: string): void {
  rmSync(challengePath(ctx, action, ids, line), { force: true });
}

const fold = norm;

/** A message the proof will read is a short typed line: anything longer is refused, whatever it holds. */
export const MAX_PROOF_MESSAGE_CHARS = 500;
const TRANSCRIPT_WINDOW_MS = 180_000;
const HOST_KINDS = new Set(["task-notification", "task_notification", "coordinator", "peer", "auto-continuation", "auto_continuation", "scheduled", "system", "sdk"]);

function underClaudeProjects(path: string): string | null {
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME ?? "", ".claude");
  try {
    const root = realpathSync(join(config, "projects"));
    const real = realpathSync(path);
    return real.startsWith(`${root}${sep}`) ? real : null;
  } catch {
    return null;
  }
}

/**
 * The Claude Code transcript of a chat: the chat's pointer (or the folder Claude Code derives from the
 * project path) must name `<session>.jsonl` and, after realpath, sit under $CLAUDE_CONFIG_DIR/projects
 * (default ~/.claude/projects). No search: the file name must equal the session id exactly.
 */
function transcriptPathOf(ctx: Context, session: string | null): string | null {
  if (session === null || !/^[A-Za-z0-9._-]{1,128}$/.test(session)) return null;
  const pointer = readText(join(sessionsDirOf(ctx), `${session}.transcript`))?.trim();
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME ?? "", ".claude");
  // Claude Code's folder is the project path with every non-alphanumeric character as "-". Both the
  // logical path and its realpath are tried (a symlinked root has folders under either spelling). A path
  // of about 200 characters or more may be hashed by Claude Code, so a long one is not guessed.
  const spellings = new Set<string>();
  const logical = resolve(ctx.projectDir).replace(/[\\/]+$/, "");
  spellings.add(logical);
  try {
    spellings.add(realpathSync(logical));
  } catch {
    // no realpath: the logical spelling only
  }
  const derived = [...spellings].filter((p) => p.length < 200).map((p) => join(config, "projects", p.replace(/[^A-Za-z0-9]/g, "-"), `${session}.jsonl`));
  for (const candidate of [pointer, ...derived]) {
    if (candidate === undefined || candidate === "" || basename(candidate) !== `${session}.jsonl`) continue;
    const real = underClaudeProjects(candidate);
    if (real !== null) return real;
  }
  return null;
}

function rowText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((b) => (b !== null && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : typeof b === "string" ? b : "")).join("");
  }
  return "";
}

/** What a slash-command envelope stands for: the command name and its arguments, as the hook records it. */
function envelopeText(text: string): string {
  const m = /^<command-message>[^<]*<\/command-message>\s*<command-name>([^<]*)<\/command-name>(?:\s*<command-args>([\s\S]*)<\/command-args>)?\s*$/.exec(text);
  if (m === null) return text;
  const args = (m[2] ?? "").trim();
  return args ? `${m[1].trim()} ${args}` : m[1].trim();
}

export type RowVerdict = { person: true } | { person: false; why: string };

/**
 * Read the Claude Code transcript row of the turn ourselves (the engine's settle compares a cut copy
 * of a long message and misses): the user rows with exactly this text, near the message time, must all
 * be typed human rows. A host mark (task notification, scheduled, system, sdk, peer, coordinator,
 * auto-continuation) on any of them refuses; so does a row with no human mark, or no row at all.
 */
export function transcriptVerdict(ctx: Context, session: string | null, text: string, atMs: number): RowVerdict {
  const path = transcriptPathOf(ctx, session);
  if (path === null) return { person: false, why: "no Claude Code transcript is recorded for that chat, so the turn's origin cannot be read (a typed line is provable on Claude Code only)" };
  let raw: string;
  try {
    const size = statSync(path).size;
    const all = readFileSync(path, "utf-8");
    raw = size > 32 * 1024 * 1024 ? all.slice(all.length - 8 * 1024 * 1024) : all;
  } catch {
    return { person: false, why: `the transcript ${path} cannot be read` };
  }
  const want = text.trim();
  let humanRows = 0;
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (row === null || typeof row !== "object") continue;
    const at = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : Number.NaN;
    if (Number.isNaN(at) || Math.abs(at - atMs) > TRANSCRIPT_WINDOW_MS) continue;
    let marks: Record<string, unknown>;
    if (row.type === "user") {
      const message = row.message;
      const content = message !== null && typeof message === "object" ? (message as Record<string, unknown>).content : row.content;
      if (envelopeText(rowText(content).trim()).trim() !== want) continue;
      marks = { ...row, isAttachment: false };
    } else if (row.type === "attachment" && row.attachment !== null && typeof row.attachment === "object") {
      const attachment = row.attachment as Record<string, unknown>;
      if (attachment.type !== "queued_command" || !Object.values(attachment).some((v) => typeof v === "string" && v.trim() === want)) continue;
      marks = { origin: attachment.origin, promptSource: "queued", humanTurn: attachment.humanTurn, turnOrigin: "human", isAttachment: true };
    } else {
      continue;
    }
    const origin = marks.origin !== null && typeof marks.origin === "object" ? (marks.origin as Record<string, unknown>).kind : undefined;
    const turnOrigin = typeof marks.turnOrigin === "string" ? marks.turnOrigin : undefined;
    const source = typeof marks.promptSource === "string" ? marks.promptSource : undefined;
    // An allowlist: only origin.kind human with promptSource typed (or queued, which also needs the humanTurn key) is a typed human row.
    // A bare turnOrigin human (a compaction summary has it, with no origin and no promptSource) is not.
    const queuedHuman = source === "queued" && (marks.isAttachment === true ? Boolean(marks.humanTurn) : turnOrigin === "human");
    const human = origin === "human" && (source === "typed" || queuedHuman);
    if (!human) {
      const named = [origin, turnOrigin].find((k) => typeof k === "string" && HOST_KINDS.has(k)) ?? (source !== undefined && source !== "typed" && source !== "queued" ? source : undefined);
      return {
        person: false,
        why: named !== undefined
          ? `the transcript marks that turn as ${String(named)}, not typed by a person`
          : `the transcript row of that turn is no typed human row (needs origin.kind human with promptSource typed, or queued with humanTurn; found origin=${String(origin)}, turnOrigin=${String(turnOrigin)}, promptSource=${String(source)})`,
      };
    }
    humanRows++;
  }
  return humanRows > 0 ? { person: true } : { person: false, why: "the transcript has no typed human row for that line near the time of the message" };
}

const usedStorePath = (ctx: Context): string => runtimePath(ctx, "used-messages.txt");

/**
 * Message Ids that already approved a retirement, in any space of the project: the project-wide
 * store (aidlc/.aidlc-sessions/flex-practices/used-messages.txt) and the structured `Proof Message Id`
 * field of every MEMORY_EDIT note, never the free text of Approved By.
 */
export function usedMessageIds(ctx: Context): Set<string> {
  const used = new Set<string>();
  for (const id of (readText(usedStorePath(ctx)) ?? "").split("\n")) if (/^[0-9a-f]{8}$/.test(id.trim())) used.add(id.trim());
  const spaces = join(ctx.projectDir, "aidlc", "spaces");
  for (const found of walkAll(spaces)) {
    if (found.symlink || !found.path.endsWith(".md") || !relative(spaces, found.path).split(sep).includes("audit")) continue;
    const content = readText(found.path);
    if (content === null) continue;
    for (const block of blocksOf(content)) {
      if (!/^## MEMORY_EDIT project\.md /.test(block)) continue;
      for (const m of block.matchAll(/^\*\*Proof Message Id\*\*: ([0-9a-f]{8})$/gm)) used.add(m[1]);
    }
  }
  return used;
}

export function recordUsedMessage(ctx: Context, id: string): void {
  const path = usedStorePath(ctx);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${id}\n`);
}

/**
 * Proof that a person typed the challenge `line` after `notBefore`: a HUMAN_TURN row (Origin person,
 * Source typed) whose Message Id names a stored typed prompt that is exactly that line (trimmed,
 * spaces collapsed, case-folded, nothing else, at most MAX_PROOF_MESSAGE_CHARS, never cut or kept
 * whole beside its record), that no HOST_TURN took back, that no earlier approval used, whose Claude
 * Code transcript row is a typed human row, and that is at least MIN_TURN_AGE_MS old, so a host turn
 * written as a person's first has been settled.
 */
export function proveTypedLine(ctx: Context, line: string, notBefore: number): TurnProof {
  const wanted = fold(line);
  const taken = new Set<string>();
  const used = usedMessageIds(ctx);
  const turns: { timestamp: string; messageId: string }[] = [];
  for (const file of auditFiles(ctx)) {
    const content = readText(file);
    if (content === null) continue;
    for (const block of blocksOf(content)) {
      const event = ownLine(block, "Event");
      const messageId = ownLine(block, "Message Id");
      if (event === "HOST_TURN" && messageId !== null) taken.add(messageId);
      if (event !== "HUMAN_TURN" || ownLine(block, "Origin") !== "person" || ownLine(block, "Source") !== "typed" || messageId === null) continue;
      const timestamp = ownLine(block, "Timestamp");
      if (timestamp !== null && Date.parse(timestamp) >= notBefore) turns.push({ timestamp, messageId });
    }
  }
  const messages = join(sessionsDirOf(ctx), "messages");
  let why = "no captured person turn (a HUMAN_TURN row, Origin person, Source typed, not taken back by a HOST_TURN) after the challenge was issued was found";
  let tooYoung = false;
  for (const turn of turns.sort((a, b) => b.timestamp.localeCompare(a.timestamp))) {
    if (taken.has(turn.messageId) || !/^[0-9a-f]{8}$/.test(turn.messageId)) continue;
    if (used.has(turn.messageId)) {
      why = `the turn ${turn.messageId} already approved an earlier retirement and cannot approve another`;
      continue;
    }
    why = "no typed person turn after the challenge was issued holds that line";
    const record = readText(join(messages, `${turn.messageId}.json`));
    if (record === null) continue;
    let parsed: { text?: unknown; source?: unknown; cut?: unknown; session?: unknown; at?: unknown };
    try {
      parsed = JSON.parse(record) as typeof parsed;
    } catch {
      continue;
    }
    if (parsed.source !== "prompt" || typeof parsed.text !== "string") continue;
    if (parsed.cut === true || existsSync(join(messages, `${turn.messageId}.txt`))) {
      why = "the message was cut or kept whole beside its record: a proving message must be the short line alone";
      continue;
    }
    if (parsed.text.length > MAX_PROOF_MESSAGE_CHARS) {
      why = `the message is over ${MAX_PROOF_MESSAGE_CHARS} characters: a proving message must be the short line alone`;
      continue;
    }
    if (fold(parsed.text) !== wanted) {
      why = "no typed person turn after the challenge was issued is exactly that line (the message must hold the line and nothing else)";
      continue;
    }
    const atMs = typeof parsed.at === "string" && !Number.isNaN(Date.parse(parsed.at)) ? Date.parse(parsed.at) : Date.parse(turn.timestamp);
    const verdict = transcriptVerdict(ctx, typeof parsed.session === "string" ? parsed.session : null, parsed.text, atMs);
    if (!verdict.person) {
      why = verdict.why;
      continue;
    }
    if (nowMs() - Date.parse(turn.timestamp) < MIN_TURN_AGE_MS) {
      tooYoung = true;
      continue;
    }
    return { ok: true, timestamp: turn.timestamp, messageId: turn.messageId };
  }
  return {
    ok: false,
    reason: tooYoung ? `the person's turn is younger than ${MIN_TURN_AGE_MS / 1000} s, so a host turn recorded as theirs may not be settled yet; wait and run the command again` : why,
  };
}

// --- Lint ---

export interface Finding {
  rule: "duplicate-keys" | "inline-supersede-markers" | "history-pointers" | "rule-history-not-imported";
  message: string;
  /** `legacy`: reported, not a failure (a pointer or entry written by hand before this plugin). */
  level?: "legacy";
}

export const LINT_RULES: Finding["rule"][] = [
  "duplicate-keys",
  "inline-supersede-markers",
  "history-pointers",
  "rule-history-not-imported",
];

const TOKEN = "(?:rule-history|project-rules-superseded)";
const TOKEN_RE = new RegExp(TOKEN, "i");
const IMPORT_FORMS: { label: string; pattern: RegExp; strong: boolean }[] = [
  { label: "a markdown link", pattern: new RegExp(`\\]\\([^)]*${TOKEN}[^)]*\\)`, "i"), strong: true },
  { label: "an @ import", pattern: new RegExp(`(?:^|\\s)@\\S*${TOKEN}`, "i"), strong: true },
  { label: "a steering file reference", pattern: new RegExp(`#\\[\\[file:[^\\]]*${TOKEN}`, "i"), strong: true },
  { label: "an include directive", pattern: new RegExp(`(?:\\{\\{\\s*include|!include|<!--\\s*include)[^\\n]*${TOKEN}`, "i"), strong: true },
  { label: "an import or load instruction", pattern: new RegExp(`\\b(?:import|include|load)\\b[^\\n]*${TOKEN}`, "i"), strong: false },
];

/** The one Corrections line this plugin writes. */
const POINTER_SHAPE = /^- [MF]-[0-9a-f]{6} (?:superseded by [MF]-[0-9a-f]{6}|removed) on \d{4}-\d{2}-\d{2} \(S\d+\), see rule-history\/project-rules-superseded\.md$/;

export function lint(ctx: Context): Finding[] {
  const findings: Finding[] = [];
  const memory = memoryDir(ctx);
  const projectPath = projectMdPath(ctx);
  const projectMd = existsSync(projectPath) ? readFileSync(projectPath, "utf-8") : "";
  const lines = splitLines(projectMd);
  const live = liveLines(lines);
  const correctionsRange = sectionRange(lines, "## Corrections", live);

  // 1. duplicate keys under one heading
  const rules = parseRules(projectMd);
  for (const kind of ["M", "F"] as const) {
    const byKey = new Map<string, Rule[]>();
    for (const rule of rules.filter((r) => r.kind === kind)) byKey.set(rule.key, [...(byKey.get(rule.key) ?? []), rule]);
    for (const group of byKey.values()) {
      if (group.length > 1) {
        findings.push({
          rule: "duplicate-keys",
          message: `${group[0].id} appears ${group.length} times under ${HEADINGS[kind]} (lines ${group.map((r) => r.line + 1).join(", ")}); run \`flex-practices dedupe\``,
        });
      }
    }
  }

  // 2. inline retirement markers on rule lines under Mandated or Forbidden, in any memory file
  const memoryFiles = walkAll(memory);
  for (const found of memoryFiles) {
    if (found.symlink || !found.path.endsWith(".md")) continue;
    const text = readText(found.path);
    if (text === null) continue;
    const fileLines = splitLines(text);
    const fileLive = liveLines(fileLines);
    for (const kind of ["M", "F"] as const) {
      const range = sectionRange(fileLines, HEADINGS[kind], fileLive);
      if (range === null) continue;
      for (let i = range[0]; i < range[1]; i++) {
        if (!isRuleCandidate(fileLines, fileLive, i) || parseRuleLine(kind, i, fileLines[i]) === null) continue;
        if (/\bSUPERSEDED\b/.test(fileLines[i]) || /\(replaced by\b/i.test(fileLines[i])) {
          findings.push({ rule: "inline-supersede-markers", message: `${relative(ctx.projectDir, found.path)}:${i + 1} is a rule line with an inline retirement marker; move the rule to rule-history with \`flex-practices supersede\` or \`remove\`` });
        }
      }
    }
  }

  // 3. Corrections pointers resolve; every entry the plugin wrote has its pointer and its MEMORY_EDIT note
  const historyEntries = readHistory(ctx);
  const known = new Set(historyEntries.map((e) => `S${e.n}`));
  const pointed = new Set<string>();
  if (correctionsRange !== null) {
    for (let i = correctionsRange[0]; i < correctionsRange[1]; i++) {
      if (!live[i] || !lines[i].includes("rule-history/")) continue;
      const ref = /\((S\d+)\)/.exec(lines[i]);
      if (ref === null) {
        findings.push({ rule: "history-pointers", level: "legacy", message: `project.md:${i + 1} points at rule-history without an (S<n>) entry reference (legacy pointer, not written by this plugin)` });
      } else if (!known.has(ref[1])) {
        findings.push({ rule: "history-pointers", message: `project.md:${i + 1} points at ${ref[1]}, which is not in ${HISTORY_POINTER}` });
      } else {
        pointed.add(ref[1]);
      }
    }
  }
  const notes = memoryEditNotes(ctx);
  const expectedAction: Record<string, string> = { superseded: "supersede", removed: "remove", "duplicate-removed": "dedupe-skip" };
  for (const entry of historyEntries) {
    const label = `S${entry.n}`;
    if (entry.legacy === true) {
      findings.push({ rule: "history-pointers", level: "legacy", message: `${label} in ${HISTORY_POINTER} is a legacy entry (not written by this plugin); no MEMORY_EDIT note or Corrections pointer is expected for it` });
      continue;
    }
    if (!notes.some((n) => n.entry === label && n.ruleId === entry.oldId && n.action === expectedAction[entry.outcome])) {
      findings.push({ rule: "history-pointers", message: `${label} in ${HISTORY_POINTER} has no MEMORY_EDIT note (heading MEMORY_EDIT project.md ${expectedAction[entry.outcome] ?? entry.outcome} ${entry.oldId}, with its own timestamp block) in the audit` });
    }
    if ((entry.outcome === "superseded" || entry.outcome === "removed") && !pointed.has(label)) {
      findings.push({ rule: "history-pointers", message: `${label} in ${HISTORY_POINTER} has no Corrections pointer in project.md: the history was written but project.md does not show the retirement. Probable cause: an interrupted run, or the engine's practices-promote (it writes project.md with no lock) overwrote project.md from an older read and brought the rule back. Fix: check the rule is still in project.md, then re-run \`flex-practices supersede\` or \`remove\` for it (a fresh challenge line is needed)` });
    }
  }
  if (existsSync(journalPath(ctx))) {
    findings.push({ rule: "history-pointers", message: `an interrupted run left ${relative(ctx.projectDir, journalPath(ctx))}; check project.md, the rule history and the audit against it, then delete it` });
  }

  // 4. rule-history is never imported or loaded: memory-like folders (the space's memory/ and the
  // rendered aidlc/active-memory/) token by token, then the harness loaders for import forms.
  const memoryLike: { root: string; files: Found[]; real: boolean }[] = [
    { root: memory, files: memoryFiles, real: true },
    { root: join(ctx.projectDir, "aidlc", "active-memory"), files: walkAll(join(ctx.projectDir, "aidlc", "active-memory")), real: false },
  ];
  for (const { root, files, real } of memoryLike) {
    for (const found of files) {
      const rel = relative(ctx.projectDir, found.path);
      if (real && relative(root, found.path).split(sep).includes("rule-history")) {
        findings.push({ rule: "rule-history-not-imported", message: `${rel} puts rule-history under memory/; it must sit beside memory/` });
        continue;
      }
      if (found.symlink) {
        let target = "";
        try {
          target = readlinkSync(found.path);
        } catch {
          // unreadable link: nothing to name
        }
        if (TOKEN_RE.test(target)) findings.push({ rule: "rule-history-not-imported", message: `${rel} is a symlink to ${target}` });
        continue;
      }
      const text = readText(found.path);
      if (text === null) continue;
      const fileLines = splitLines(text);
      const fileLive = liveLines(fileLines);
      const corrections = basename(found.path) === "project.md" ? sectionRange(fileLines, "## Corrections", fileLive) : null;
      fileLines.forEach((line, i) => {
        if (!TOKEN_RE.test(line)) return;
        const inCorr = corrections !== null && i >= corrections[0] && i < corrections[1];
        if (inCorr && POINTER_SHAPE.test(line)) return;
        const form = IMPORT_FORMS.find((f) => f.pattern.test(line));
        if (inCorr && /^[-*+] /.test(line) && form === undefined) {
          findings.push({ rule: "rule-history-not-imported", level: "legacy", message: `${rel}:${i + 1} mentions rule-history in plain Corrections prose (legacy, not the pointer shape this plugin writes)` });
          return;
        }
        const inRuleBlock = (["M", "F"] as const).some((kind) => {
          const range = sectionRange(fileLines, HEADINGS[kind], fileLive);
          return range !== null && basename(found.path) === "project.md" && i >= range[0] && i < range[1] && isRuleCandidate(fileLines, fileLive, i) && parseRuleLine(kind, i, line) !== null;
        });
        findings.push({
          rule: "rule-history-not-imported",
          message: inRuleBlock ? `${rel}:${i + 1} is a rule block that references rule-history` : `${rel}:${i + 1} references rule-history${form === undefined ? "" : ` as ${form.label}`}`,
        });
      });
    }
  }
  const dataDir = join(ctx.projectDir, ctx.harnessDir, "tools", "data");
  for (const found of walkAll(dataDir)) {
    if (found.symlink || !found.path.endsWith(".json")) continue;
    if (TOKEN_RE.test(readText(found.path) ?? "")) {
      findings.push({ rule: "rule-history-not-imported", message: `loader data ${relative(ctx.projectDir, found.path)} references rule-history` });
    }
  }
  // Every folder a harness loads as rules, steering or knowledge: the packager emits
  // <harness>/rules (claude, codex .codex/rules, cursor .cursor/rules), .kiro/steering, and each
  // harness's knowledge folder; the files at the root name imports too.
  const loaderFiles: Found[] = [
    ...["CLAUDE.md", "AGENTS.md"].map((n) => join(ctx.projectDir, n)),
    ...["CLAUDE.md", "AGENTS.md"].map((n) => join(ctx.projectDir, ctx.harnessDir, n)),
  ]
    .filter((path) => existsSync(path) || isLink(path))
    .map((path) => ({ path, symlink: isLink(path) }));
  const loaderDirs = new Set<string>(
    [
      ...["rules", "knowledge", "steering"].map((d) => join(ctx.harnessDir, d)),
      ".kiro/steering",
      ".kiro/knowledge",
      ".cursor/rules",
      ".codex/rules",
      ".claude/rules",
    ].map((d) => join(ctx.projectDir, d)),
  );
  for (const dir of loaderDirs) loaderFiles.push(...walkAll(dir));
  for (const found of loaderFiles) {
    const rel = relative(ctx.projectDir, found.path);
    if (found.symlink) {
      let target = "";
      try {
        target = readlinkSync(found.path);
      } catch {
        // unreadable link
      }
      if (TOKEN_RE.test(target)) findings.push({ rule: "rule-history-not-imported", message: `${rel} is a symlink to ${target}` });
      continue;
    }
    const text = readText(found.path);
    if (text === null || !TOKEN_RE.test(text)) continue;
    splitLines(text).forEach((line, i) => {
      const form = TOKEN_RE.test(line) ? IMPORT_FORMS.find((f) => f.pattern.test(line)) : undefined;
      if (form !== undefined) findings.push({ rule: "rule-history-not-imported", message: `${rel}:${i + 1} loads rule-history as ${form.label}` });
    });
  }
  return findings;
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
