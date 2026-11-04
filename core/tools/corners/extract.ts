// extract.ts — turning an intent's documents into COMPONENTS (the columns).
//
// The seam is `ComponentExtractor`. The default is deterministic and structural:
// it never guesses meaning, it only reads the shape the author gave the text.
//   1. Markdown headings  → one component per leaf section (H2, or H2/H3 when an
//                           H2 has H3 children).
//   2. "- Label: text"    → one component per labelled bullet (tinyurl's shape).
//   3. Otherwise          → one component per clause of a comma/semicolon list
//                           (calc-test's one-paragraph request).
// An LLM extractor would do better on prose; it plugs in by producing the same
// `Component[]` (see `recordedExtractor`, which replays a saved extraction so
// the downstream scoring stays testable and byte-reproducible).

import { readFileSync } from "node:fs";
import type { Component, InputDoc } from "./types.ts";
import { slug } from "./text.ts";

export interface ComponentExtractor {
  name: string;
  extract(docs: InputDoc[]): Component[];
}

/** Section titles that describe the document, not a part of the product. */
const NON_COMPONENT_TITLES =
  /^(users?|purpose|overview|introduction|summary|contents|table of contents|sources|references|glossary|license|about|status|changelog|appendix)\b/i;

interface Section {
  level: number;
  title: string;
  line: number;
  body: string[];
}

function sectionsOf(text: string): Section[] {
  const lines = text.split("\n");
  const out: Section[] = [];
  let cur: Section | null = null;
  let inFence = false;
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = inFence ? null : /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      cur = { level: m[1].length, title: m[2].replace(/[*_`]/g, "").trim(), line: i + 1, body: [] };
      out.push(cur);
    } else if (cur) {
      cur.body.push(line);
    }
  });
  return out;
}

function fromHeadings(doc: InputDoc): Component[] {
  const secs = sectionsOf(doc.text).filter((s) => s.level >= 2 && s.level <= 3);
  const out: Component[] = [];
  for (let i = 0; i < secs.length; i++) {
    const s = secs[i];
    if (s.level === 2) {
      const hasChildren = secs[i + 1]?.level === 3;
      if (hasChildren) continue; // its children become the components
      if (NON_COMPONENT_TITLES.test(s.title)) continue;
      out.push({ id: slug(s.title), name: s.title, kind: "component", text: `${s.title}\n${s.body.join("\n")}`, source: `${doc.path}:${s.line}` });
    } else {
      let parent = "";
      for (let j = i - 1; j >= 0; j--) {
        if (secs[j].level === 2) {
          parent = secs[j].title;
          break;
        }
      }
      if (NON_COMPONENT_TITLES.test(s.title) || NON_COMPONENT_TITLES.test(parent)) continue;
      const name = parent ? `${parent} / ${s.title}` : s.title;
      out.push({ id: slug(name), name, kind: "component", text: `${name}\n${s.body.join("\n")}`, source: `${doc.path}:${s.line}` });
    }
  }
  return out;
}

function fromLabelledBullets(doc: InputDoc): Component[] {
  // "- Persistence: replace the in-memory store..." — also when the bullets were
  // flattened onto one line (project-description.json joins them with " - ").
  const out: Component[] = [];
  const re = /(?:^|\n|\s)-\s+([A-Z][A-Za-z /&]{2,40}):\s+([^\n]*?)(?=\s-\s+[A-Z][A-Za-z /&]{2,40}:\s|\n|$)/g;
  let m: RegExpExecArray | null = re.exec(doc.text);
  while (m) {
    const label = m[1].trim();
    out.push({ id: slug(label), name: label, kind: "component", text: `${label}: ${m[2].trim()}`, source: `${doc.path}:bullet:${label}` });
    m = re.exec(doc.text);
  }
  return out;
}

function fromClauses(doc: InputDoc): Component[] {
  // Split the request into clauses. Parenthesised lists stay with their clause
  // ("memory functions (M+, M−, MR, MC, MS)" is one component, not five).
  const text = doc.text.replace(/^\s*\/aidlc\s+/i, "");
  const clauses: string[] = [];
  let depth = 0;
  let buf = "";
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    // a "." between digits is a decimal or version ("WCAG 2.1"), not a clause end
    const decimal = ch === "." && /\d/.test(chars[i - 1] ?? "") && /\d/.test(chars[i + 1] ?? "");
    if (depth === 0 && !decimal && (ch === "," || ch === ";" || ch === ".")) {
      clauses.push(buf);
      buf = "";
    } else buf += ch;
  }
  clauses.push(buf);
  const out: Component[] = [];
  const seen = new Set<string>();
  for (const raw of clauses) {
    const c = raw
      .replace(/^\s*(and|with|plus|including)\s+/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (c.split(" ").length < 2) continue;
    const id = slug(c);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: c, kind: "component", text: c, source: `${doc.path}:clause:${out.length + 1}` });
  }
  return out;
}

/** The default extractor. Deterministic; documents are processed in the given order. */
export const structuralExtractor: ComponentExtractor = {
  name: "structural/1",
  extract(docs: InputDoc[]): Component[] {
    const all: Component[] = [];
    for (const doc of docs) {
      let comps = fromHeadings(doc);
      if (comps.length === 0) comps = fromLabelledBullets(doc);
      if (comps.length === 0) comps = fromClauses(doc);
      all.push(...comps);
    }
    // ids must be unique across documents
    const seen = new Map<string, number>();
    for (const c of all) {
      const n = seen.get(c.id) ?? 0;
      seen.set(c.id, n + 1);
      if (n > 0) c.id = `${c.id}-${n + 1}`;
    }
    return all;
  },
};

/** Replays a saved extraction (e.g. one an LLM produced). The file is a JSON
 *  array of `{id,name,text,source}`; `kind` is forced to "component". */
export function recordedExtractor(path: string): ComponentExtractor {
  return {
    name: `recorded:${path}`,
    extract(): Component[] {
      const rows = JSON.parse(readFileSync(path, "utf8")) as Component[];
      return rows.map((r) => ({ ...r, kind: "component" as const }));
    },
  };
}

/** The pseudo-component that carries product-framing cells. */
export function intentComponent(docs: InputDoc[]): Component {
  return {
    id: "intent",
    name: "the intent",
    kind: "intent",
    text: docs.map((d) => d.text).join("\n\n"),
    source: docs.map((d) => d.path).join(","),
  };
}
