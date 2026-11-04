# Spike 1 metrics (e1)

## C1 recall on the cockpit ground truth

| Defect | covering cells (direct/indirect) | best covering rank | express | feature | enterprise | registry has a condition |
|---|---|---|---|---|---|---|
| D1 | 1/3 | 308 | low | **high** | **high** | C-FMT-ESCAPING, C-INTG-OUTPUT, C-SYNC-ROUNDTRIP |
| D2 | 0/2 | 174 | low | **high** | **high** | C-A11Y-MOTION, C-UI-CONSISTENCY |
| D3 | 0/0 | – | no cell | no cell | no cell | C-NUM-BOUNDARY |
| D4 | 5/3 | 1010 | low | low | low | C-FS-CASE, C-ID-ALIAS, C-FS-SYMLINK |
| D5 | 2/4 | 1231 | low | low | low | C-DEP-PARITY, C-DEP-RUNTIME, C-CFG-PARITY |
| D6 | 2/3 | 62 | **high** | **high** | **high** | C-SYNC-SOURCE-OF-TRUTH, C-UI-CONSISTENCY, C-ID-ALIAS |
| D7 | 2/4 | 222 | low | **high** | **high** | C-FS-PERM, C-COLL-PARTIAL, C-UI-ERROR |
| D8 | 1/4 | 387 | low | **high** | **high** | C-ID-UNOWNED, C-MONEY-RECONCILE, C-COLL-GROUP-SUM, C-SYNC-SOURCE-OF-TRUTH, C-FS-CASE |

- recall counting only cells inside an asked question (route ASK, after the question cap): express 0/8, feature 1/8, enterprise 5/8

cells: 3191; high (feature): 479 = 15.0% of cells

- express: recall 1/8 (12.5%, 95% CI 2.2%–47.1%); direct-only 1/8; structural (any covering cell, ignoring score) 7/8; registry has a condition 8/8; a random flagger of the same size expects 1.61/8
- feature: recall 5/8 (62.5%, 95% CI 30.6%–86.3%); direct-only 2/8; structural (any covering cell, ignoring score) 7/8; registry has a condition 8/8; a random flagger of the same size expects 3.84/8
- enterprise: recall 5/8 (62.5%, 95% CI 30.6%–86.3%); direct-only 2/8; structural (any covering cell, ignoring score) 7/8; registry has a condition 8/8; a random flagger of the same size expects 5.64/8

**C1 (>= 6/8, feature): BROKEN.** **C1b (high <= 20% of cells): HELD** (15.0%).

## C2 false positives (cockpit, feature high set)

- irrelevant 127/479 (26.5%, 95% CI 22.8%–30.6%); relevant 229; found (a later real finding) 123 = strict precision 25.7%
- conditions contributing most irrelevant cells: C-SENS-EXPOSURE 17/20; C-AUTH-TENANT 16/16; C-UI-DESTRUCTIVE 9/14; C-AI-GROUNDING 7/7; C-OBS-HEALTH 7/17; C-SENS-PROTECT 7/7; C-OBS-AUDIT 5/12; C-MONEY-DUPLICATE 5/8; C-OBS-SENSITIVE-LOGS 4/7; C-DB-LOST-UPDATE 4/10

**C2 (irrelevant <= 50%): HELD.**

## calc-test

- real: 134 answered content questions + 78 ceremony asks = 212 over 19 stages / 4 phases; answer value {"informative":2,"divergent":42,"default":90,"unanswered":3}
- planner (feature): 15 questions (88.8% fewer content questions); with the stated ceremony model 24 asks in all (88.7% fewer)
- **C3: HELD**
- routing of the real questions by the plan (route of the best cell of the mapped condition): informative {"n":2,"ASSUME":1,"ASK":1}; divergent {"n":42,"PROPOSE":8,"ASK":8,"ASSUME":11,"unmapped":15}; default {"n":90,"unmapped":52,"no-cell":6,"PROPOSE":10,"ASSUME":21,"ASK":1}
- real questions the registry has no condition for: 67/134
- default-answered real questions the plan would NOT ask (avoided): 89; default-answered ones it WOULD ask: 1
- planner questions that match a real question: 5/15; added (no real question touched that condition): 10
- lost informative questions: 1
  - approval-handoff#Q2 (ASSUME; C-INTENT-BUDGET,C-INTENT-TEAM): "What resource and budget commitment should authorize Inception?" -> "X -- one-person human team plus AI and no upper limit on cost or budget"
- **C4: BROKEN**

## tinyurl

- real: 79 answered content questions + 48 ceremony asks = 127 over 13 stages / 3 phases; answer value {"informative":3,"divergent":20,"default":56,"unanswered":0}
- planner (feature): 15 questions (81.0% fewer content questions); with the stated ceremony model 22 asks in all (82.7% fewer)
- **C3: HELD**
- routing of the real questions by the plan (route of the best cell of the mapped condition): informative {"n":3,"PROPOSE":2,"ASK":1}; divergent {"n":20,"unmapped":4,"PROPOSE":10,"ASSUME":3,"ASK":3}; default {"n":56,"ASSUME":14,"PROPOSE":20,"unmapped":18,"ASK":4}
- real questions the registry has no condition for: 22/79
- default-answered real questions the plan would NOT ask (avoided): 52; default-answered ones it WOULD ask: 4
- planner questions that match a real question: 3/15; added (no real question touched that condition): 12
- lost informative questions: 2
  - feasibility#Q7 (PROPOSE; C-INTENT-PLATFORM,C-INTENT-INTEGRATIONS): "Which AWS environment constraints are already fixed? (select all that apply)" -> "A -- Use existing non-production and production accounts in `us-west-2`, subject to organization lan"
  - feasibility#Q13 (PROPOSE; C-INTENT-DATA,C-SENS-MINIMIZE): "Which single data-retention posture should govern the launch?" -> "X -- Collect full click-level events, retain aggregate non-identifiable analytics long term, and ret"
- **C4: BROKEN**

## C5

divergent real questions routed to ASK, pooled: 11/62 (17.7%, 95% CI 10.2%–29.0%). **C5 (>= 50%): BROKEN.**

