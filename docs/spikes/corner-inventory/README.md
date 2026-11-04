# Spike 1: corner inventory + uncertainty-driven ask budget

Status: **SPIKE, not a PR.** Branch `spike/corner-inventory`, local only. Built from the design note
`aidlc-platform/docs/design/closing-the-corners/README.md` (d829923), sections 1 and 2.

The question the spike answers with evidence: **does an explicit corner inventory, scored for
uncertainty, (a) flag the corners that real runs missed, and (b) cut low-value questions without
losing the ones that mattered?**

## Pre-registration (written and committed BEFORE any evaluation run)

Everything in this section is frozen at the commit that introduces it. The results file reports
each criterion as HELD or BROKEN against exactly these words. Any change made after the first
evaluation run is reported separately as a post-hoc variant and does not count toward a criterion.

### Inputs (all read-only)

| Name | What | Why it is an honest input |
|---|---|---|
| cockpit | An intent description of the AIDLC Cockpit, written by a blind subagent from `README.md` at cockpit commit `5523537` (2026-09-30 13:26). | `5523537` is the last commit before the first defect fix in the ground-truth set (`c095dea`, 15:01 the same day). The writer is not shown CHANGELOG, tasks, TESTING, git log, or the defect list. |
| calc-test | The intent's initial request (`project-description.json` / `WORKFLOW_STARTED` request). | What the run knew before its first question. |
| tinyurl | Same, for `260929-enterprise-tinyurl`. | Same. |

### Ground truth for recall (8 cockpit defects, all found by running against real data)

| id | Defect |
|---|---|
| D1 | Option labels containing commas were split by the audit's comma-joined format. |
| D2 | A tool approval made a board card remount itself in a loop (grouped layout). |
| D3 | A depth cap counted AI-DLC's own nesting, hiding runs. |
| D4 | A symlinked folder (`~/Code` -> `~/Documents/AWS/Code`) was scanned three times. |
| D5 | CI ran Python 3.11.2, local ran 3.14 (`tarfile` data filter missing). |
| D6 | Conversation chips were worded differently from the logged options. |
| D7 | An unreadable folder (permission denied) crashed the board. |
| D8 | Usage that was not attributed to any run/intent. |

### Definitions

- **Cell**: (component or intent) x (condition), with a one-line "must be true here" statement,
  its source, and an uncertainty score in [0, 1].
- **High-uncertainty cell (lane L)**: score >= the lane's `highThreshold` in
  `core/tools/corners/config.json` as committed here. The recall criterion uses lane `feature`.
- **Covers**: a blind judge, shown the defect and the full cell list WITHOUT scores, names the
  cell(s) whose "must be true" statement, if checked, would have exposed the defect. A defect is
  *recalled* if at least one covering cell is high-uncertainty.
- **Real human question** (calc-test, tinyurl): every question in a stage's questions file, plus
  every content `DECISION_RECORDED` in the audit that is not already a numbered question in that
  file. Ceremony asks (answer mode, summary confirmation, learnings keep/add, gate approval,
  "accept assumptions") are counted separately and are not content questions.
- **Answer value** (deterministic, from the recorded `[Answer]` or decision answer):
  - *informative*: the human wrote free text that is not a restatement of an offered option;
  - *divergent*: the human picked something other than the first option or "all of them";
  - *default*: the first option, all options, or "Looks correct".
- **Lost question**: a real informative question that maps to no cell, or only to a cell the
  planner routes to PROPOSE or ASSUME.

### Criteria

| # | Criterion | Threshold |
|---|---|---|
| C1 | Recall on the cockpit ground truth, lane `feature` | >= 6 of 8 defects recalled |
| C1b | ...and recall is not bought by flagging everything | high-uncertainty cells <= 20% of all cells |
| C2 | False positives: high-uncertainty cockpit cells a blind judge (who may read the cockpit's later history) rates *irrelevant to this product* | <= 50% of high-uncertainty cells |
| C3 | Question reduction, per run (calc-test, tinyurl), at the run's own scope lane (`feature` for both) | planner's human questions <= 60% of the real run's human questions (>= 40% fewer) |
| C4 | No lost content question | 0 lost informative questions, per run |
| C5 | The planner asks where the human actually disagreed with the agent's first option | >= 50% of divergent real questions map to an ASK cell, pooled over both runs |
| C6 | Determinism | the same input gives a byte-identical inventory and plan (unit test) |

Reported but not a criterion: strict precision (high cells that match a later real finding);
lift over a random flagger of the same size; total asks including ceremony under a stated ceremony
model; recall at every lane; structural recall (covered by any cell, ignoring score).

### Contamination disclosure (stated before the run)

- The builder (this agent) read the 8 defects before building. Mitigations:
  1. The concern/condition registry is authored by a **blind subagent** from named public
     taxonomies. It is not shown the cockpit, the defect list or the design note.
  2. The cockpit intent description is written by a **different blind subagent** from the
     pre-defect README only.
  3. Coverage and false-positive judgements are made by **blind subagents**, coverage without
     scores.
  4. Scoring weights and lane thresholds are committed in this commit, before any evaluation.
- Residual risk the mitigations do not remove: the builder chose the scoring factors and the
  component-extraction method knowing the defects. Treat C1 as an upper bound until the method
  is re-run on a project whose defects nobody involved has seen.
- The brief's baselines ("calc-test 66 asks over 13 stages, 3 content questions; tinyurl 34 asks
  over 6 stages") were measured on earlier snapshots of live runs. Both runs have advanced since.
  The spike re-measures from the files as they are on 2026-10-02 and reports both.

### Frozen parameters (committed with this pre-registration)

`core/tools/corners/config.json` at this commit:

- **Score** = 0.35 ambiguity + 0.15 novelty + 0.25 blast radius + 0.10 regulatory + 0.15 prior findings.
  Each factor is in [0, 1].
- **Ambiguity**: 0.15 if the component's own text addresses the condition (one of its
  `resolvedBy` terms appears), 0.6 if the text hedges ("TBD", "maybe", "etc."), else 1.0 (silent).
- **Novelty**: 0.5 with no team profile (the evaluation uses none); 0.2 / 0.8 with a profile.
- **Blast radius**: condition severity / 3, x (0.5 + 0.5 x exposure). Exposure = how many of the
  surface's vocabulary terms the component's text uses, saturating at 4.
- **Regulatory**: 1.0 if the condition is regulatory and the intent names a regulated domain,
  0.5 if regulatory only, else 0.
- **Prior findings**: matches in the corner library, saturating at 2. The evaluation uses an EMPTY
  library (no project's findings are allowed to leak into another's evaluation).
- **Lanes**: a cell is high-uncertainty if it is in the lane's top `highQuantile` of cells by score
  AND scores >= `minHighScore`. express 5% / 0.55, feature 15% / 0.50, enterprise 30% / 0.45.
  The next band, up to `proposeQuantile`, is PROPOSE (guess-first, shown for exception edits); the
  rest is ASSUME (recorded default). ASK cells sharing a condition merge into one question; a
  lane asks at most `maxQuestions` (5 / 15 / 40); overflow becomes flagged PROPOSE.
- Note on C1b: with a quantile cut, C1b (<= 20% high) holds by construction for `feature` (15%).
  It is kept as a criterion so the results file states it rather than leaving it implied.

## Addendum A (2026-10-02, registered AFTER the v1 results above were known, BEFORE this experiment ran)

v1 broke C1 (feature recall 0/8). The design's own answer is §6: rows and priorities learned from
earlier findings. Exploratory test **E1**, registered here before it runs:

- **Library**: every numbered finding in two earlier projects' registers, both dated before the
  cockpit defects: `~/Desktop/aidlc/sap-build-project/SAP-PLUGIN-DEFECTS.md` (mtime 2026-09-18) and
  `amazon/internal/vl-experiment/SMOKE-FINDINGS.md` (mtime 2026-08-14). A blind judge, who is not
  shown the cockpit defects, maps each finding to 0-2 registry conditions. Everything else (registry,
  config v1, inputs, judges' coverage verdicts) is unchanged.
- **E1 holds** if v1 feature recall on the cockpit rises from 0/8 to >= 3/8 with the library.
  Also reported: C2 on the new high set (new cells labelled by the same FP judge), and the effect on
  C4/C5 for calc-test and tinyurl.
- This is a test of the mechanism (does a corner library move the right cells?), not of the
  library's generality: both registers come from the same person's AI-DLC work, so they share a
  domain with the cockpit. That is the situation §6 describes (an org's own history), not a
  cross-org transfer.

## Results (written after the evaluation; the sections above are unchanged)

Full write-up: `aidlc-platform/docs/design/closing-the-corners/spike-1-results.md`. Metrics:
`results/metrics.md` (v1, pre-registered) and `results-e1/metrics.md` (E1).

| # | Verdict | Number |
|---|---|---|
| C1 | BROKEN | 0/8 recalled (random flagger of the same size: 3.84/8; any covering cell, ignoring score: 7/8) |
| C1b | HELD (by construction) | 15.0% of cells high |
| C2 | BROKEN | 58.7% of high cells irrelevant |
| C3 | HELD (by the question cap) | 15 vs 134 / 79 real content questions |
| C4 | BROKEN | 1 lost informative question per run (demoted to PROPOSE) |
| C5 | BROKEN | 10/62 divergent questions routed to ASK |
| C6 | HELD | t401/t402 34/34 pass through the heavy-slot gate; v1 outputs regenerate byte-identically at HEAD (cockpit, tinyurl) |
| E1 | HELD | feature recall 0/8 -> 5/8 with a corner library from two earlier registers; irrelevant 58.7% -> 26.5% |

How to reproduce:

```
bun core/tools/aidlc-corners.ts validate
bun core/tools/aidlc-corners.ts inventory docs/spikes/corner-inventory/inputs/cockpit-intent.md --name cockpit --out /tmp/c.json
bun core/tools/aidlc-corners.ts plan      docs/spikes/corner-inventory/inputs/cockpit-intent.md --name cockpit --lane feature
bun core/tools/aidlc-corners.ts asks      <intent-dir>
bun docs/spikes/corner-inventory/eval.ts               # v1 metrics
bun docs/spikes/corner-inventory/eval.ts --variant e1  # E1 metrics (inventory built with --library judges/library-e1.json)
```
