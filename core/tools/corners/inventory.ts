// inventory.ts — build the corner inventory: components × applicable conditions.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { type ComponentExtractor, intentComponent, structuralExtractor } from "./extract.ts";
import {
  ambiguityOf,
  blastRadiusOf,
  type CellJudge,
  combine,
  externalOf,
  intentIsRegulated,
  noveltyOf,
  nullJudge,
  priorFindingsOf,
  regulatoryOf,
  round,
} from "./score.ts";
import { fill, normalize, REGULATED_TERMS, termsIn } from "./text.ts";
import {
  type Cell,
  type Component,
  type CornerLibraryEntry,
  type CornersConfig,
  INTENT_SURFACE,
  type InputDoc,
  type Inventory,
  type Registry,
  type TeamProfile,
} from "./types.ts";

export interface BuildOptions {
  registry: Registry;
  config: CornersConfig;
  extractor?: ComponentExtractor;
  judge?: CellJudge;
  library?: CornerLibraryEntry[];
  profile?: TeamProfile;
  inputName?: string;
}

/** Validate a registry's internal references. Returns problems; empty = sound. */
export function validateRegistry(reg: Registry): string[] {
  const problems: string[] = [];
  const surfaceIds = new Set(reg.surfaces.map((s) => s.id));
  const sourceIds = new Set(reg.sources.map((s) => s.id));
  const seen = new Set<string>();
  for (const s of reg.surfaces) if (s.vocab.length === 0 && s.id !== INTENT_SURFACE) problems.push(`${s.id}: empty vocab`);
  for (const c of reg.conditions) {
    if (seen.has(c.id)) problems.push(`${c.id}: duplicate id`);
    seen.add(c.id);
    for (const s of c.surfaces) if (!surfaceIds.has(s) && s !== INTENT_SURFACE) problems.push(`${c.id}: unknown surface ${s}`);
    for (const s of c.sources) if (!sourceIds.has(s)) problems.push(`${c.id}: unknown source ${s}`);
    for (const f of ["mustBeTrue", "question", "proposal"] as const) if (!c[f].includes("{component}")) problems.push(`${c.id}: ${f} lacks {component}`);
    if (![1, 2, 3].includes(c.severity)) problems.push(`${c.id}: severity ${c.severity}`);
  }
  return problems;
}

/** Read an intent: a single file, or every markdown file under a directory
 *  (engine dot-dirs and the audit trail excluded — they record the run, they do
 *  not describe the product). Sorted, so the same tree always reads the same. */
export function readInput(path: string): InputDoc[] {
  if (!existsSync(path)) throw new Error(`input not found: ${path}`);
  if (statSync(path).isFile()) {
    let text = readFileSync(path, "utf8");
    if (path.endsWith(".json")) {
      const v = JSON.parse(text);
      text = typeof v === "string" ? v : String(v.description ?? v.request ?? JSON.stringify(v));
    }
    return [{ path: basename(path), text }];
  }
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir).sort()) {
      if (e.startsWith(".") || e === "audit" || e === "node_modules") continue;
      const p = join(dir, e);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (e.endsWith(".md")) files.push(p);
    }
  };
  walk(path);
  return files.map((f) => ({ path: relative(path, f), text: readFileSync(f, "utf8") }));
}

export function buildInventory(docs: InputDoc[], opts: BuildOptions): Inventory {
  const { registry, config } = opts;
  const extractor = opts.extractor ?? structuralExtractor;
  const judge = opts.judge ?? nullJudge;
  const library = opts.library ?? [];
  const components: Component[] = [intentComponent(docs), ...extractor.extract(docs)];
  const intentRegulated = intentIsRegulated(components[0].text, REGULATED_TERMS);
  const surfacesById = new Map(registry.surfaces.map((s) => [s.id, s]));
  const conditions = [...registry.conditions].sort((a, b) => a.id.localeCompare(b.id));

  const cells: Cell[] = [];
  for (const comp of components) {
    const norm = normalize(comp.text);
    // which surfaces does this component touch, and how much?
    const touched = new Map<string, string[]>();
    if (comp.kind === "intent") touched.set(INTENT_SURFACE, ["(intent)"]);
    else
      for (const s of registry.surfaces) {
        if (s.id === INTENT_SURFACE) continue;
        const hits = termsIn(norm, s.vocab);
        if (hits.length > 0) touched.set(s.id, hits);
      }
    for (const cond of conditions) {
      const on = cond.surfaces.filter((s) => touched.has(s));
      if (on.length === 0) continue;
      const surfaceHits = on.flatMap((s) => (touched.get(s) ?? []).map((t) => `${s}:${t}`));
      const exposure = new Set(on.flatMap((s) => touched.get(s) ?? [])).size;
      const amb = ambiguityOf(norm, cond, config);
      const prior = priorFindingsOf(cond, on, library, config);
      const factors = {
        ambiguity: amb.value,
        novelty: noveltyOf(norm, config, opts.profile),
        blastRadius: comp.kind === "intent" ? round(cond.severity / 3) : blastRadiusOf(cond.severity, exposure, config),
        regulatory: regulatoryOf(cond, intentRegulated, config),
        priorFindings: prior.value,
      };
      const cell: Cell = {
        id: `${comp.id}::${cond.id}`,
        component: comp.id,
        componentName: comp.name,
        condition: cond.id,
        conditionName: cond.name,
        kind: cond.kind,
        surfaces: on,
        mustBeTrue: fill(cond.mustBeTrue, comp.name),
        question: fill(cond.question, comp.name),
        proposal: fill(cond.proposal, comp.name),
        source: { component: comp.source, registry: cond.sources },
        factors,
        score: 0,
        evidence: { surfaceHits, resolvedHits: amb.resolved, hedgeHits: amb.hedges, priorFindings: prior.hits },
      };
      const v = judge.judge(cell, comp);
      if (v?.ambiguity !== undefined) cell.factors.ambiguity = round(Math.max(0, Math.min(1, v.ambiguity)));
      if (v?.mustBeTrue) cell.mustBeTrue = v.mustBeTrue;
      cell.score = combine(cell.factors, config, externalOf(on, config));
      cells.push(cell);
    }
  }

  const cellsByKind: Record<string, number> = {};
  for (const c of cells) cellsByKind[c.kind] = (cellsByKind[c.kind] ?? 0) + 1;
  return {
    version: "corners-inventory/1",
    input: opts.inputName ?? docs.map((d) => d.path).join(","),
    registryVersion: registry.version,
    configVersion: config.version,
    extractor: extractor.name,
    judge: judge.name,
    components: components.map((c) => ({ ...c, text: c.kind === "intent" ? `(${c.text.length} chars)` : c.text })),
    cells,
    stats: { components: components.length, conditions: conditions.length, cells: cells.length, cellsByKind },
  };
}
