# Spike 1 metrics (v1, pre-registered)

## C1 recall on the cockpit ground truth

| Defect | covering cells (direct/indirect) | best covering rank | express | feature | enterprise | registry has a condition |
|---|---|---|---|---|---|---|
| D1 | 1/3 | 1399 | low | low | low | C-FMT-ESCAPING, C-INTG-OUTPUT, C-SYNC-ROUNDTRIP |
| D2 | 0/2 | 507 | low | low | **high** | C-A11Y-MOTION, C-UI-CONSISTENCY |
| D3 | 0/0 | – | no cell | no cell | no cell | C-NUM-BOUNDARY |
| D4 | 5/3 | 573 | low | low | **high** | C-FS-CASE, C-ID-ALIAS, C-FS-SYMLINK |
| D5 | 2/4 | 704 | low | low | **high** | C-DEP-PARITY, C-DEP-RUNTIME, C-CFG-PARITY |
| D6 | 2/3 | 734 | low | low | **high** | C-SYNC-SOURCE-OF-TRUTH, C-UI-CONSISTENCY, C-ID-ALIAS |
| D7 | 2/4 | 779 | low | low | **high** | C-FS-PERM, C-COLL-PARTIAL, C-UI-ERROR |
| D8 | 1/4 | 905 | low | low | **high** | C-ID-UNOWNED, C-MONEY-RECONCILE, C-COLL-GROUP-SUM, C-SYNC-SOURCE-OF-TRUTH, C-FS-CASE |

- recall counting only cells inside an asked question (route ASK, after the question cap): express 0/8, feature 0/8, enterprise 1/8

cells: 3191; high (feature): 479 = 15.0% of cells

- express: recall 0/8 (0.0%, 95% CI 0.0%–32.4%); direct-only 0/8; structural (any covering cell, ignoring score) 7/8; registry has a condition 8/8; a random flagger of the same size expects 1.61/8
- feature: recall 0/8 (0.0%, 95% CI 0.0%–32.4%); direct-only 0/8; structural (any covering cell, ignoring score) 7/8; registry has a condition 8/8; a random flagger of the same size expects 3.84/8
- enterprise: recall 6/8 (75.0%, 95% CI 40.9%–92.9%); direct-only 2/8; structural (any covering cell, ignoring score) 7/8; registry has a condition 8/8; a random flagger of the same size expects 5.64/8

**C1 (>= 6/8, feature): BROKEN.** **C1b (high <= 20% of cells): HELD** (15.0%).

## C2 false positives (cockpit, feature high set)

- irrelevant 281/479 (58.7%, 95% CI 54.2%–63.0%); relevant 147; found (a later real finding) 51 = strict precision 10.6%
- conditions contributing most irrelevant cells: C-SENS-EXPOSURE 20/23; C-SENS-PROTECT 20/20; C-AUTH-TENANT 16/16; C-SENS-CLIENT-RESIDUE 16/16; C-AUTH-OBJECT 14/19; C-NET-TLS 14/17; C-AI-HARMFUL 13/13; C-AI-DATA-LEAK 12/15; C-MONEY-REPRESENTATION 12/13; C-NOT-LEAK 12/12

**C2 (irrelevant <= 50%): BROKEN.**

## calc-test

- real: 134 answered content questions + 78 ceremony asks = 212 over 19 stages / 4 phases; answer value {"informative":2,"divergent":42,"default":90,"unanswered":3}
- planner (feature): 15 questions (88.8% fewer content questions); with the stated ceremony model 24 asks in all (88.7% fewer)
- **C3: HELD**
- routing of the real questions by the plan (route of the best cell of the mapped condition): informative {"n":2,"PROPOSE":1,"ASK":1}; divergent {"n":42,"PROPOSE":14,"ASK":5,"ASSUME":8,"unmapped":15}; default {"n":90,"unmapped":52,"no-cell":6,"ASSUME":13,"PROPOSE":18,"ASK":1}
- real questions the registry has no condition for: 67/134
- default-answered real questions the plan would NOT ask (avoided): 89; default-answered ones it WOULD ask: 1
- planner questions that match a real question: 4/15; added (no real question touched that condition): 11
- lost informative questions: 1
  - approval-handoff#Q2 (PROPOSE; C-INTENT-BUDGET,C-INTENT-TEAM): "What resource and budget commitment should authorize Inception?" -> "X -- one-person human team plus AI and no upper limit on cost or budget"
- **C4: BROKEN**

## tinyurl

- real: 79 answered content questions + 48 ceremony asks = 127 over 13 stages / 3 phases; answer value {"informative":3,"divergent":20,"default":56,"unanswered":0}
- planner (feature): 15 questions (81.0% fewer content questions); with the stated ceremony model 22 asks in all (82.7% fewer)
- **C3: HELD**
- routing of the real questions by the plan (route of the best cell of the mapped condition): informative {"n":3,"PROPOSE":1,"ASK":2}; divergent {"n":20,"unmapped":4,"PROPOSE":8,"ASK":5,"ASSUME":3}; default {"n":56,"ASSUME":19,"PROPOSE":15,"unmapped":18,"ASK":4}
- real questions the registry has no condition for: 22/79
- default-answered real questions the plan would NOT ask (avoided): 52; default-answered ones it WOULD ask: 4
- planner questions that match a real question: 6/15; added (no real question touched that condition): 9
- lost informative questions: 1
  - feasibility#Q7 (PROPOSE; C-INTENT-PLATFORM,C-INTENT-INTEGRATIONS): "Which AWS environment constraints are already fixed? (select all that apply)" -> "A -- Use existing non-production and production accounts in `us-west-2`, subject to organization lan"
- **C4: BROKEN**

## C5

divergent real questions routed to ASK, pooled: 10/62 (16.1%, 95% CI 9.0%–27.2%). **C5 (>= 50%): BROKEN.**

