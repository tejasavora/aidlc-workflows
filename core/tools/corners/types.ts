// types.ts — the corner-inventory data model (SPIKE, closing-the-corners §1–§2).
//
// A corner inventory crosses the COMPONENTS of an intent with the CONDITIONS a
// registry knows about. A cell is one (component × condition) pair that APPLIES:
// the component's own text touches one of the condition's surfaces. Each cell
// carries a one-line "must be true here" statement, where it came from, and an
// uncertainty score whose factors are kept separately so a reader can see WHY a
// cell scored high.
//
// The registry has two axes on purpose:
//   surfaces   — WHAT a component touches (file system, external formats, UI
//                state, usage/metering, CI/runtime, ...). Detected by vocabulary.
//   conditions — WHAT GOES WRONG on a surface (permission denied, delimiter in
//                data, alias/duplicate identity, version skew, orphan records...).
// VL's INVARIANT_REGISTRY rows are quality OBLIGATIONS (Well-Architected pillars,
// lenses); they say "be observable", not "a symlinked root is the same folder".
// Conditions are the states those obligations break in. `vlRows` crosswalks them.

export type ConditionKind = "state" | "data" | "environment" | "interaction" | "quality" | "framing";

export interface RegistrySource {
  id: string;
  title: string;
  citation: string;
}

export interface Surface {
  id: string;
  name: string;
  description?: string;
  vocab: string[];
}

export interface Condition {
  id: string;
  name: string;
  surfaces: string[];
  kind: ConditionKind;
  severity: 1 | 2 | 3;
  regulatory: boolean;
  mustBeTrue: string; // contains {component}
  question: string; // contains {component}
  proposal: string; // contains {component}
  resolvedBy: string[];
  sources: string[];
  vlRows?: string[];
}

export interface Registry {
  version: string;
  authoredBy?: string;
  sources: RegistrySource[];
  surfaces: Surface[];
  conditions: Condition[];
}

/** The pseudo-surface every intent has: product framing concerns live here. */
export const INTENT_SURFACE = "S-INTENT";

export interface InputDoc {
  path: string; // relative to the input root, or the file name
  text: string;
}

export interface Component {
  id: string; // stable slug
  name: string;
  kind: "intent" | "component";
  text: string;
  source: string; // path:line of the heading / phrase it came from
}

/** One entry in the org/team corner library (§6). A past finding that seeds
 *  the prior-findings factor for the same condition (optionally the same surface). */
export interface CornerLibraryEntry {
  condition: string;
  surface?: string;
  finding: string;
  source: string;
}

export interface TeamProfile {
  /** terms the team has shipped before; a component using only known terms is not novel */
  known: string[];
}

export interface Factors {
  ambiguity: number;
  novelty: number;
  blastRadius: number;
  regulatory: number;
  priorFindings: number;
}

export interface CellEvidence {
  surfaceHits: string[]; // "S-FS:symlink"
  resolvedHits: string[];
  hedgeHits: string[];
  priorFindings: string[];
}

export interface Cell {
  id: string; // `${component.id}::${condition.id}`
  component: string;
  componentName: string;
  condition: string;
  conditionName: string;
  kind: ConditionKind;
  surfaces: string[];
  mustBeTrue: string;
  question: string;
  proposal: string;
  source: { component: string; registry: string[] };
  factors: Factors;
  score: number;
  evidence: CellEvidence;
}

export interface Weights {
  ambiguity: number;
  novelty: number;
  blastRadius: number;
  regulatory: number;
  priorFindings: number;
  /** v2 ("risk" formula) only */
  external?: number;
}

export interface LaneConfig {
  highQuantile: number;
  proposeQuantile: number;
  minHighScore: number;
  maxQuestions: number;
}

export type Lane = "express" | "feature" | "enterprise";

export interface CeremonyModel {
  perRun: number;
  perPhase: number;
  perStage: number;
}

export interface CornersConfig {
  version: string;
  /** "additive" (v1, pre-registered): Σ w·f. "risk" (v2, post-hoc): likelihood × impact,
   *  likelihood = weighted mean of ambiguity/novelty/external/prior, impact = blast radius
   *  (+ regulatory when the intent is regulated). Absent = additive. */
  formula?: "additive" | "risk";
  /** v2: surfaces the team does not own (formats, integrations, runtimes, networks, models).
   *  A corner there is a guess about someone else's behaviour, so it is more likely wrong. */
  externalSurfaces?: string[];
  /** v2: a resolvedBy word only shows the input NAMES the corner, not that it settled it;
   *  when true, a mention lowers ambiguity to `hedged`, not `addressed`. */
  mentionIsNotResolution?: boolean;
  /** v2: regulatory counts only when the intent names a regulated domain. */
  regulatoryNeedsRegulatedIntent?: boolean;
  weights: Weights;
  factors: {
    ambiguity: { addressed: number; hedged: number; silent: number };
    novelty: { default: number; known: number; unknown: number };
    exposureSaturation: number;
    priorFindingsSaturation: number;
  };
  lanes: Record<Lane, LaneConfig>;
  ceremonyModel: Record<Lane, CeremonyModel>;
}

export interface Inventory {
  version: "corners-inventory/1";
  input: string;
  registryVersion: string;
  configVersion: string;
  extractor: string;
  judge: string;
  components: Component[];
  cells: Cell[];
  stats: {
    components: number;
    conditions: number;
    cells: number;
    cellsByKind: Record<string, number>;
  };
}

export type Route = "ASK" | "PROPOSE" | "ASSUME";

export interface PlannedQuestion {
  id: string; // Q1..
  condition: string;
  conditionName: string;
  text: string;
  score: number;
  cells: string[];
  components: string[];
}

export interface PlannedProposal {
  cell: string;
  text: string;
  score: number;
  /** true when the cell was high-uncertainty but the lane's question cap pushed it here */
  flagged: boolean;
}

export interface Plan {
  version: "corners-plan/1";
  lane: Lane;
  input: string;
  thresholds: { high: number; propose: number; highCount: number; proposeCount: number };
  routes: Record<string, Route>;
  questions: PlannedQuestion[];
  proposals: PlannedProposal[];
  assumed: number;
  totals: { cells: number; ask: number; propose: number; assume: number; questions: number };
}
