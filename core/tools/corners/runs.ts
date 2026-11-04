// runs.ts — read what a REAL AI-DLC run asked a human, and how the human answered.
//
// Two channels carry questions:
//   1. questions files (`<stage>-questions.md`): "## Qn. title", "- A. option", "[Answer]: ...".
//   2. the audit: DECISION_RECORDED blocks (Decision / Options) with the next
//      QUESTION_ANSWERED / SUMMARY_CONFIRMATION_RECORDED as the answer.
// Guided mode logs a file's questions in the audit too, so a decision whose "Qn"
// number is already a question in that stage's file is the SAME question and is
// not counted twice.
//
// Answer value (pre-registered definitions, docs/spikes/corner-inventory/README.md):
//   informative — the human wrote free text that is not a restatement of an option
//   divergent   — something other than the first option or "all of them"
//   default     — the first option, every substantive option, or "Looks correct"

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { contentWords } from "./text.ts";

export type AnswerValue = "informative" | "divergent" | "default" | "unanswered";

export interface RealQuestion {
  id: string; // `${stage}#Q${n}` or `${stage}#D${k}`
  stage: string;
  channel: "file" | "audit";
  number?: number;
  title: string;
  options: string[];
  answer: string;
  value: AnswerValue;
}

export interface CeremonyCounts {
  answerMode: number;
  summaryConfirmation: number;
  learnings: number;
  gate: number;
  other: number;
}

export interface RunAsks {
  intent: string;
  stages: string[];
  phases: string[];
  questions: RealQuestion[];
  ceremony: CeremonyCounts;
  totals: { content: number; ceremony: number; all: number; byValue: Record<AnswerValue, number> };
}

const META_OPTION = /not yet|other \(please|please specify|none of|undecided|not sure|not applicable|unknown|^other$/i;

export function parseQuestionsFile(text: string): { number: number; title: string; options: { key: string; text: string }[]; answer: string }[] {
  const lines = text.split("\n");
  const out: { number: number; title: string; options: { key: string; text: string }[]; answer: string }[] = [];
  let cur: (typeof out)[number] | null = null;
  for (const line of lines) {
    const h = /^#{2,4}\s*(?:Question\s*|Q)(\d+)[.:)]?\s*(.*)$/i.exec(line);
    if (h) {
      cur = { number: Number(h[1]), title: h[2].trim(), options: [], answer: "" };
      out.push(cur);
      continue;
    }
    if (/^#{1,3}\s/.test(line)) {
      cur = null;
      continue;
    }
    if (!cur) continue;
    const o = /^\s*(?:[-*]\s*)?(?:\*\*)?([A-Z])[.)](?:\*\*)?\s+(.*)$/.exec(line);
    if (o && !cur.answer) cur.options.push({ key: o[1], text: o[2].replace(/\*\*/g, "").trim() });
    const a = /^\[Answer\]:\s*(.*)$/.exec(line);
    if (a && !cur.answer) cur.answer = a[1].trim();
  }
  return out;
}

/** Expand "A, C", "A-C", "A to D", "all A to D", "all" into a set of option keys. */
export function selectedKeys(answer: string, keys: string[]): Set<string> {
  const s = new Set<string>();
  const a = answer.replace(/[‐-―]/g, "-");
  const range = /\b([A-Z])\s*(?:-|to)\s*([A-Z])\b/g;
  let m: RegExpExecArray | null = range.exec(a);
  while (m) {
    for (let c = m[1].charCodeAt(0); c <= m[2].charCodeAt(0); c++) s.add(String.fromCharCode(c));
    m = range.exec(a);
  }
  if (s.size === 0) {
    const lead = /^\s*([A-Z](?:\s*,\s*[A-Z])*)(?![a-z])/.exec(a);
    if (lead) for (const k of lead[1].split(",")) s.add(k.trim());
  }
  if (s.size === 0 && /^\s*(x\s*[-–:]+\s*)?all\b/i.test(a)) for (const k of keys) s.add(k);
  return new Set([...s].filter((k) => keys.includes(k) || k === "X"));
}

/** Free text left after removing option letters, ranges and connective noise,
 *  that is NOT already words of the offered options. */
export function novelWords(answer: string, optionTexts: string[]): string[] {
  const stripped = answer
    .replace(/^\s*[A-Z](\s*,\s*[A-Z])*\s*(?:[.:)]|--|-|—)?/, " ")
    .replace(/\b[A-Z]\s*(?:-|to)\s*[A-Z]\b/g, " ")
    .replace(/\bpending q\d+ reconciliation\b/gi, " ")
    .replace(/\b(all|both|every|these|those|combination|seems|like)\b/gi, " ");
  const optWords = new Set(optionTexts.flatMap((t) => contentWords(t)));
  return [...new Set(contentWords(stripped))].filter((w) => !optWords.has(w));
}

export const INFORMATIVE_MIN_WORDS = 4;

export function classifyAnswer(answer: string, options: { key: string; text: string }[]): AnswerValue {
  const a = answer.trim();
  if (!a) return "unanswered";
  if (/^looks correct\b/i.test(a)) return "default";
  const keys = options.map((o) => o.key);
  const novel = novelWords(a, options.map((o) => o.text));
  if (novel.length >= INFORMATIVE_MIN_WORDS) return "informative";
  // "X -- <text>": the human chose Other and wrote it. Informative when the text
  // says something beyond picking listed options ("X - all A to D" does not).
  if (/^\s*X\b/.test(a) && novelWords(a, []).length >= INFORMATIVE_MIN_WORDS) return "informative";
  const sel = selectedKeys(a, keys);
  const substantive = options.filter((o) => !META_OPTION.test(o.text) && o.key !== "X").map((o) => o.key);
  if (sel.size === 0) {
    // a label answer (audit decisions): compare against the option labels
    const first = options[0]?.text.toLowerCase().replace(/\s*\(recommended\)\s*/, "").trim();
    if (first && a.toLowerCase().replace(/\s*\(recommended\)\s*/, "").startsWith(first)) return "default";
    if (options.some((o) => a.toLowerCase().startsWith(o.text.toLowerCase().replace(/\s*\(recommended\)\s*/, "").trim()))) return "divergent";
    return novel.length > 0 ? "informative" : "divergent";
  }
  if (sel.size === 1 && sel.has(keys[0])) return "default";
  if (substantive.length > 1 && substantive.every((k) => sel.has(k))) return "default";
  return "divergent";
}

// ---------------------------------------------------------------------------
// audit
// ---------------------------------------------------------------------------

interface AuditBlock {
  event: string;
  fields: Record<string, string>;
}

function auditBlocks(text: string): AuditBlock[] {
  return text
    .split(/\n---\n/)
    .map((b) => {
      const ev = /\*\*Event\*\*: (\w+)/.exec(b);
      const fields: Record<string, string> = {};
      for (const m of b.matchAll(/\*\*([\w ]+)\*\*: (.*)/g)) fields[m[1]] = m[2];
      return { event: ev?.[1] ?? "", fields };
    })
    .filter((b) => b.event);
}

const CEREMONY: [keyof CeremonyCounts, RegExp][] = [
  ["answerMode", /how would you like to answer/i],
  ["summaryConfirmation", /look correct|summary look/i],
  ["learnings", /learning|observations should be retained|anything to add/i],
  ["other", /unresolved assumptions and open questions/i],
];

/** Read every question a run asked. `intentDir` is `.../intents/<id>/`. */
export function readRunAsks(intentDir: string): RunAsks {
  const questions: RealQuestion[] = [];
  const ceremony: CeremonyCounts = { answerMode: 0, summaryConfirmation: 0, learnings: 0, gate: 0, other: 0 };
  const fileNumbers = new Map<string, Set<number>>();

  // 1. questions files, in sorted path order
  const qfiles: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d).sort()) {
      if (e.startsWith(".") || e === "node_modules" || e === "audit") continue;
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/-questions\.md$/.test(e)) qfiles.push(p);
    }
  };
  walk(intentDir);
  for (const f of qfiles) {
    const stage = basename(f).replace(/-questions\.md$/, "");
    const nums = fileNumbers.get(stage) ?? new Set<number>();
    for (const q of parseQuestionsFile(readFileSync(f, "utf8"))) {
      nums.add(q.number);
      questions.push({
        id: `${stage}#Q${q.number}`,
        stage,
        channel: "file",
        number: q.number,
        title: q.title,
        options: q.options.map((o) => `${o.key}. ${o.text}`),
        answer: q.answer,
        value: classifyAnswer(q.answer, q.options),
      });
    }
    fileNumbers.set(stage, nums);
  }

  // 2. the audit
  const stages: string[] = [];
  const phases: string[] = [];
  const auditDir = join(intentDir, "audit");
  const blocks: AuditBlock[] = [];
  if (existsSync(auditDir)) for (const f of readdirSync(auditDir).sort()) if (f.endsWith(".md")) blocks.push(...auditBlocks(readFileSync(join(auditDir, f), "utf8")));
  let stage = "";
  let dk = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.event === "STAGE_STARTED" && b.fields.Stage) {
      stage = b.fields.Stage;
      if (!stages.includes(stage)) stages.push(stage);
    }
    if (b.event === "PHASE_STARTED" && b.fields.Phase && !phases.includes(b.fields.Phase)) phases.push(b.fields.Phase);
    if (b.event === "STAGE_AWAITING_APPROVAL") ceremony.gate++;
    if (b.event !== "DECISION_RECORDED") continue;
    const decision = b.fields.Decision ?? "";
    const st = b.fields.Stage ?? stage;
    const cer = CEREMONY.find(([, re]) => re.test(decision));
    if (cer) {
      ceremony[cer[0]]++;
      continue;
    }
    const qn = /\bQ(\d+)\b/.exec(decision);
    if (qn && fileNumbers.get(st)?.has(Number(qn[1]))) continue; // same question as the file's
    // the answer: the next QUESTION_ANSWERED in the log
    let answer = "";
    for (let j = i + 1; j < blocks.length && j < i + 12; j++) {
      if (blocks[j].event === "DECISION_RECORDED") break;
      if (blocks[j].event === "QUESTION_ANSWERED") {
        answer = blocks[j].fields.Details ?? blocks[j].fields.Answer ?? "";
        break;
      }
    }
    // a cockpit/chat bundle that fills the stage's questions file: those questions are counted from the file
    if (/^(answers for the|my answers to|answer to ")/i.test(answer)) continue;
    const opts = (b.fields.Options ?? "").split(",").map((s, k) => ({ key: String.fromCharCode(65 + k), text: s.trim() }));
    dk++;
    questions.push({
      id: `${st}#D${dk}`,
      stage: st,
      channel: "audit",
      title: decision,
      options: opts.map((o) => o.text),
      answer,
      value: classifyAnswer(answer, opts),
    });
  }

  const byValue: Record<AnswerValue, number> = { informative: 0, divergent: 0, default: 0, unanswered: 0 };
  for (const q of questions) byValue[q.value]++;
  const answered = questions.filter((q) => q.value !== "unanswered").length;
  const cer = ceremony.answerMode + ceremony.summaryConfirmation + ceremony.learnings + ceremony.gate + ceremony.other;
  return {
    intent: basename(intentDir.replace(/\/+$/, "")),
    stages,
    phases,
    questions,
    ceremony,
    totals: { content: answered, ceremony: cer, all: answered + cer, byValue },
  };
}
