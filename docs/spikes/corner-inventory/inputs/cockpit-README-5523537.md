# AIDLC Cockpit

A [Kiro Crew](https://gitlab.aws.dev) App-Kit application that is a full
**observe + drive control plane** for [AI-DLC](https://github.com/awslabs/aidlc-workflows)
v2 projects. It discovers every AI-DLC run on disk, shows gate/stage state, cost,
and audit history, and lets you drive runs (answer gates, approve, start new runs,
browse artifacts) — for many projects from one board.

> Status: feature-complete for a single operator. Built as a Crew **App Kit** app
> (not a fork, not bespoke), so an AI-DLC run *is* a Crew session and the app adds
> a governed control surface on top.

---

## What it does

**Observe**
- Discovers AI-DLC projects under configurable scan roots (both `aidlc-docs/aidlc-state.md`
  flat and `aidlc/spaces/<space>/intents/<intent>/aidlc-state.md` V2 layouts).
- Reads `aidlc-state.md` **verbatim** — never re-derives state.
- Gate-aware stage states (`[ ]` not-started, `[-]` in-progress, `[?]` gate-open,
  `[R]` rejected, `[x]` done, `[S]` skipped), "Needs you" actionability, current
  status, and an audit timeline parsed from `audit/*.md`.
- **Activity panel** (drawer): a **Now** line — the stage in progress (latest `STAGE_STARTED`
  with no `STAGE_COMPLETED` after it) + since when, or "awaiting approval since …", and the last
  completed/approved stage + when; then the events newest-first, **collapsed to 8 rows**
  (**Show all (N)** / **Collapse**), each with an icon + accessible label (▶ started, ✓
  completed/approved/phase, ⏳ awaiting, 👤 human turn, ❓ decision/answer, 🔍 sensor, 📄
  artifact, ▶/⏸ session, ⚠ failed/blocked/error, • other) and a short detail (sensor id +
  findings, the decision asked, the answer, the error, the file). Consecutive
  `SENSOR_FIRED`/`SENSOR_PASSED` fold into one expandable line "🔍 N sensors passed" (a
  `SENSOR_FAILED` is never folded); artifact runs fold likewise. `/detail` now returns the last
  200 events (was 25 — on calc-test the current stage's start sat behind 45 events of noise).
- **Activity list layout**: one fixed grid for event rows, fold rows and open-fold items —
  time | icon | humanized label ("Decision recorded", "Stage started", "Gate approved"…) | stage
  chip (nowrap, ellipsis, full slug on hover) | one-line detail (ellipsis, full text on hover).
  Times are relative ("4m ago") with the exact timestamp on hover; rows are grouped under day
  headers (Today / Yesterday / date); fold rows read "2 artifacts written" + "1 created, 1
  updated" in the same columns. Measured bug fixed (tinyurl): "market-/research" wrapped
  mid-word and details sat in a misaligned column.
- **Answer sent, awaiting record**: after a CONFIRMED send (Sent/Queued) of an answer to a
  pending decision, an open gate or the questions file, that ask (keyed by stage + question +
  `DECISION_RECORDED` time, or gate stage + `gateOpenedAt` = its `STAGE_AWAITING_APPROVAL`
  time) shows "✓ Answer sent at HH:MM — waiting for AI-DLC to record it" with its options
  disabled (sticky across refresh). It clears when the ask leaves the card (the closer landed:
  the backend's awaiting detector) or a new ask replaces it; after 5 min: "Not recorded yet —
  open the conversation · Re-enable answers". The open drawer re-reads `/detail` as soon as the
  board's `/changes` poll sees the run's watch signature move (not only on its 8 s poll).
  Measured on tinyurl: answer at 23:07:43, recorded at 23:09:20 — the card looked stuck.
- **One folder, one conversation — only the ACTIVE intent's card drives it.** The board is one
  card per intent, but a folder has one drive slot. Conversation offers (💬 Offered in the
  conversation), tool approvals and the drive panels (gate, decision, questions, compose,
  continue, stalled) render only on the card that is the folder's **active intent** (the engine's
  cursor `aidlc/spaces/<space>/intents/active-intent`, backend `isActiveIntent`); a non-active
  card with its own open gate/decision shows "○ … — not the active intent" + the
  `$aidlc intent <dir>` switch instead of answer buttons, and never reads the shared session. A
  **completed** card never shows conversation offers (history + Actions only). No cursor at all /
  flat layouts: the card drives, as before (`ui/src/intentScope.ts`). Measured bug fixed: on
  tinyurl the completed 260916 card showed the new intent 260929's learnings chips.
- **Stalled-session signal (⚠ No reply to the last message + ▶ Continue)** shows only when the
  session is idle with a non-assistant last row for > 2 min AND the card is the folder's active
  intent AND the workflow is not complete AND no headless run is live AND the drive slot is
  usable as-is (`staleReason` from `driveSession.ts` over the board's `GET /api/chat/slots` row;
  unknown until that list is read — never guessed) — `ui/src/stall.ts`. The note beside the
  drive buttons says which session a send will use: "sends into this run's session (reused)",
  "previous session is stale (<reason>) — the next send opens a new one", or "no session yet —
  the next send opens a new one". Measured bug fixed: the COMPLETED tinyurl 260916 card showed
  "No reply … (21 h)" because the folder's old slot ended in a Crew stop_event.
- **Phases in the drawer** are collapsible, each with a progress bar + `done/total · N%` where
  SKIPPED stages are excluded from the denominator (`(+N skipped)`; an all-skipped phase says
  "skipped"). The current phase (and any phase with a gate / in-progress stage) starts expanded;
  finished and not-started phases start collapsed; Expand all / Collapse all.
- **Finished runs** (`## Current Status` → `Status: Completed`, verbatim): **✓ Completed** badge,
  phase label "Complete" (not derived), no ▶ Resume, phases collapsed. Measured bug fixed: a
  `Skipped` phase counted as unfinished, so tinyurl (express-plus, Ideation + Operation skipped,
  Status Completed) read "Ideation *".
- **Role lens** (All / BA-PM / Developer / QA / System-Infra / Architect) filters
  each run's stages to a persona.
- **Capabilities / parity** panel — an explicit "implemented / degraded / planned /
  deliberately-absent-with-reason" contract.
- **Live refresh.** The board polls `GET /changes` every 5 s while the page is visible and
  refetches `/projects` only when the board version differs; the version changes when a run's
  state file, **newest audit shard** (a new `DECISION_RECORDED` does not touch the state file),
  active stage's docs dir / questions file, Stop-hook block record or `aidlc/` dir changes, or a
  run appears/disappears. Polling (board, open drawer, Files panel) pauses while the page is
  hidden and refreshes immediately when it becomes visible or focused; the Cost tab refetches on
  activation; an "updated Ns ago" indicator shows freshness. Why polling: on KiroCrew
  0.8.0-insider.1 an app-published event never reaches an app UI — the SDK's `useAppEvents`
  listens for `mc:app:<event>` window events and the host dispatches none (only `mc:app:badge`;
  checked in the KiroCrew source and the running dashboard bundle), and `ctx.events` is not in
  the App-Kit docs.
- **The newest read wins (drawer vs board).** A card's panels can depend on several files at
  once (the answer-mode merge needs the stage's questions file AND the logged decision); the
  state file's mtime cannot order the drawer's `/detail` copy against the board's copy because
  questions files and audit shards change without touching it. On a tie the copy carrying the
  board's watch signature — or the one received last — wins, so a failed/late drawer re-read never
  pins an older copy; the drawer still re-reads `/detail` the moment the board's watch signature
  moves. The backend's signature re-expands each active stage's `*question*.md` glob at every
  `/changes` (a file created in the describe race, or created empty and filled, is seen on the
  next poll). Measured on tinyurl 260929: questions file 23:50:23, decision 23:50:43, and "📝 Answer
  here on the card" appeared only after a manual refresh.

**Drive** (via Crew's sanctioned `openChat` + embedded chat — an app can never steer
the host chat directly)
- Open/reuse **one embedded session per run folder** (deterministic slot, rotated to a fresh
  generation when it goes stale — see *Stale-session guard* below).
- **Tool approvals on the card.** When the run's CURRENT drive slot is paused on a per-tool
  approval, the card shows **🔐 Approval** (counted in *Needs you* + the nav badge, sorted first)
  and the drawer shows **🔐 Waiting for tool approval — <tool>: <summary>** with Crew's own
  verbs: **Allow once** (`approved`), **Trust “<cmd>”** (`trust_command`, pattern = Crew's
  server-derived `full_command`, only when `trust_command_grantable`), **Trust read-only
  commands** (`trust_reads`, only when `is_read_only`), **Reject** (`rejected`). Never `trust`
  (trust all tools), `yolo` (process-global, denied to apps) or `trust_base`. A decision POSTs
  `/api/chat/slots/{slot}/approve {action, request_id[, pattern]}`, then polls the slot until Crew
  marks the row `resolved` (else "still shows it pending" — never a false success); the sticky
  result + a drive-log attempt (`kind: approval`, outcome `resolved`/`error`) follow. Several
  pending → listed. Stale id (404/409, stale trust proof 400) → refreshed + said. A slot the app
  may not control (another app's, a cron/channel/member session — predicted from the slot row's
  `app`/`origin`/`mode`, and Crew's own 404 `slot_not_found`), a missing `sessionApproval` grant
  (403), or a coordinator/background approval (flag with no transcript row) → explained + 💬 Open
  conversation. Only on the folder's active intent card. Shapes read from the KiroCrew source —
  see `ui/src/approvals.ts`. The board reads `GET /api/chat/slots` on each refresh + `/changes`
  poll.
- **Start a new run**: pick an **AI-DLC source** — every label carries the version the cockpit
  MEASURED (see *AI-DLC sources* below): **Latest release** (default, optional previews),
  **Latest main** (unreleased) or **Local repo** (your checkout: version · branch · dirty). The
  chosen source's own scopes fill the scope list. Plus vision + scope + target dir (browse /
  OS-native picker / manual) + optional input-file upload. The cockpit creates the dir, **installs
  the chosen source into it** through AI-DLC's own installer (`aidlc config`, default
  harness `kiro` — verified that Crew's `kas` backend invokes the `$aidlc` skill from a `kiro`
  install; see *Safe install* below), then either **▶ Start
  run** (interactive Crew chat you watch) or **🚀 Start headless** (unattended via the
  `aidlc-runner` agent — no approval stalls).
- Gate handling: **Approve / Request changes / Discuss** plus any stage-specific
  gate choice the installed stage file declares (e.g. **Reject Initiative**), and
  **question-by-question option buttons** parsed from the gate's questions artifact.
- **File browser** (contained tree, expand-all / collapse-all) + markdown artifact viewer.
- **⚡ Actions menu** (drawer), DERIVED from the folder's own install via `GET /actions` —
  `<harness dir>/skills/*/SKILL.md` frontmatter, `tools/data/scope-grid.json`,
  `tools/data/stage-graph.json`, `scopes/aidlc-<s>.md`; nothing hardcoded. Groups: **Start new
  work** (every scope in scope-grid → `$aidlc --scope <s> <description>` in a folder with no
  intent yet, `$aidlc --new-intent --scope <s> <description>` once it has ANY — see *New work in a
  folder that already has an intent*; the scope runner skill, `generated-by: aidlc-runner-gen` +
  "scope baked in", is named), **Let AI-DLC plan it** (`$aidlc-compose <task>`; with an intent: a
  new intent from a chosen starting plan, then the composer in the fresh session), **Run one stage** (each stage runner's own packaged command, parsed
  from its description — `$aidlc --stage <x> --single`, grouped by stage-graph phase, labelled
  "does not advance the workflow"; the 3 initialization stages ship no runner), **Reports**
  (`classification: read-only`: replay, session-cost, outcomes-pack), **Knowledge**
  (`$aidlc-knowledge [args]`), **Other skills** (e.g. `$aidlc-init`). Each item shows its SKILL.md
  description; the role lens puts that role's stages first. Available on finished and in-progress
  runs; on an in-progress run new work / compose warn and confirm ("creates a second, parallel
  intent"). Every send is the exact command alone, into the run's own session (slot created as
  `aidlc`, bound and verified — see *Stale-session guard*). **Start new work** / **compose**
  always open a FRESH session (each new intent is a clean conversation); stage / report /
  knowledge actions reuse the run's current usable session. The panel says **Sent** only once
  the message is seen in the session ("Sending … checking the session" until then; otherwise
  "Not sent — <reason>"). No drive harness → the Add-harness flow instead. Measured
  identical command syntax on a 2.10.0 (tinyurl) and a 2.8.2 (calc-test) install: 42 skills,
  11 scopes, 30 stage runners, 3 reports.
- **Start new work form** (`ui/src/newWork.ts`): ONE "Describe the work" box + a **Scope** picker
  (the install's scopes in its own order; default `feature` when the install has it, else the
  first) instead of one input per scope. The picked scope's own SKILL/scope description, depth
  and EXECUTE-stage count show as help, its own command is previewed and sent (new-intent form
  and fresh-session hand-off unchanged). Placeholder per scope: bugfix "What's broken?",
  security-patch "Which CVE or issue?", refactor "What should be cleaned up?", infra "What
  infrastructure change?", anything else "What should be built?". The text survives a scope
  switch. **Not sure which scope? → Let AI-DLC plan it** carries the description into the
  compose box (only if that box is empty) and focuses it; it sends nothing by itself. Hidden
  when the install has no composer.
- **New work in a folder that already has an intent** — measured on the AI-DLC 2.10.0 engine
  (scratch copy of tinyurl-express-plus, `AIDLC_UNATTENDED=1`, 2026-09-29):
  `next --scope feature "<desc>"` (what `$aidlc --scope feature <desc>` becomes — the kiro SKILL
  passes `$ARGUMENTS` to the first `next` verbatim) on a folder with ANY intent, even a completed
  one, prints "Run `engine scope change --scope feature`" — it **re-scopes the existing intent in
  place**. `next --new-intent --scope feature "<desc>"` prints "Run `engine intent create --scope
  feature --request <id> --label …` … Then STOP, do NOT re-run `next` in this session … start a
  fresh session … then invoke its AI-DLC entry skill"; after the create the new intent is the
  active intent (`active-intent` cursor), Running, init stages `[x]` + intent-capture `[-]` with no
  artifacts, and a fresh session's bare `next` returns load-steering → run-stage intent-capture.
  `next compose "<task>"` with any intent is the IN-FLIGHT composer (re-shapes the active intent,
  even a completed one); `--new-intent compose` / `compose --new-intent` have no new-intent
  meaning. So:
  - **Start new work**, **New run** (and a headless new run) into a folder with an intent send
    `--new-intent --scope <s>`; a folder with none keeps `--scope` (first intent: create, continue).
    New run asks `GET /intents` first; if the backend can't say, it uses `--new-intent` (it also
    works in an empty folder — measured).
  - **Let AI-DLC plan it** with an intent: `$aidlc --new-intent --scope <starting plan> <task>`
    (default = the widest scope in the install's grid, ties → lightest depth, so the composer
    trims), then **`$aidlc-compose <task>`** in the fresh session — it re-shapes the new, active
    intent, whose post-init stages are all pending.
  - **Step 2 — begin in a fresh session.** The card detects the new intent (discovery: the new
    `aidlc-state.md`; `notStarted` = active intent, not finished, only initialization stages
    done, the in-progress stage's dir has no file — the engine's run-stage writes
    `<phase>/<stage>/memory.md`, measured) and shows **🆕 Not begun** + **▶ Begin in a fresh
    session**: rotate to a FRESH session (created agent-less → bound → agent `aidlc` → verified)
    and send bare `$aidlc` (or `$aidlc-compose <task>`). Never in the session that created the
    intent: the hand-off records that slot and `ensureUsableSession({avoid})` never uses it, even
    if it looks pristine; ▶ Resume is hidden on a not-begun card.
  - **Auto-begin (Settings, default ON)**: once the NEW intent (not one that existed at step 1)
    is the active, not-begun intent, the card does step 2 by itself, exactly once
    (`claimBegin`). Why on: step 2 is pure transport — the human decision was the step-1 Send, the
    begin message carries no content, and the first stage (intent-capture) stops at its own
    approval gate, so nothing irreversible happens without a human. The Actions panel says it
    ("Auto-begin is on … [Cancel auto-begin]"); off → only the card button. Only hand-offs this
    browser started chain (localStorage, 2 h TTL); a reload keeps them, another machine's intent
    only gets the button.
  - **The open conversation follows the begin.** Every card of a folder shares the folder's
    current drive slot: when a begin (auto or ▶) moves the folder to the fresh slot, an open
    conversation on ANY card of that folder (e.g. the old intent's card, where Start new work
    opened the creating slot) switches to it. Measured on tinyurl: begin in `…-g5`, the open
    panel stayed on `…-g4`. Open conversation resolves the backend's current generation.
  - **The creating session is labelled**: after the begin is sent, the cockpit renames it via
    Crew's `PATCH /api/chat/slots/{slot}/title {title}` to "Created <intent> — continued in a
    new session" (a manual title is final for Crew's auto-titler). Best-effort: a refusal is only
    recorded in the drive log (`kind: label-creator`), never shown as a failed begin.
  - **Which intent actions target**: the Actions panel names the ACTIVE intent, lists the
    folder's intents when there are several (scope · status · active), and warns when the card is
    not the active intent (stage/report actions would run on the active one — switch with
    `$aidlc intent <dir>`). Each card also shows "● active intent / ○ not the active intent" when
    its folder has more than one. The board was already one card per intent (one per
    `aidlc-state.md`).
- **Autonomy dial** (Interactive / Trust / Autonomous) — sets the run's real
  tool-approval mode via `POST /api/chat/mode` (Trust → auto-approve tools for that
  slot). Requires `permissions.sessionApproval`, which **must be enabled from the
  dashboard** (consent disclosure; CLI-enable is refused). `yolo` (approve
  everywhere) is denied to apps, so full-autonomous still isn't app-forceable.
- **Model/effort governance** via a role→agent map (agents pin model + effort),
  plus a real per-run model set (`setSlotModel`, see below).
- **Run headless (unattended)** — the "🚀 Run headless" button spawns the bundled
  `aidlc-runner` agent via `ctx.spawn` to drive a run to completion with no human in
  the loop. That agent runs **auto-approved with a full read/write/shell tool
  surface** (an operator-chosen scope), bounded by `spawnDailyCap` per day and an
  explicit confirm dialog. Needs `permissions.spawn` + dashboard enable.
- **Headless-aware drive** — when a run is being driven headless and still running,
  the detail panel shows a **Steer** (injects into its live turn) + **Stop** control
  and the runner's **live output** inline (from `GET /api/spawn/{id}`), instead of
  spawning a competing chat session.
- **One runner per project** — measured 2026-09-30 on tinyurl: a headless run launched
  while the attended session was working the same stage collided with it and stopped.
  Now **🚀 Run headless** / **Start headless** is refused (before the confirm, and again
  by `POST /spawn` with 409 `runner-busy`) while the folder's attended drive slot is
  running, paused on a tool approval, has queued messages, or was active within
  `headlessQuietMinutes` (default 30; slot last activity, or a delivered cockpit send
  in the drive log), while another headless spawn is live, or while any intent of the
  folder waits on a human (gate, questions, decision, compose). The other direction:
  while a headless spawn is live every attended send / Action from the card is
  refused with a **⏹ Stop headless run** link, and `GET /drive-slot` carries
  `headless.live` so every send path (`ensureUsableSession`, incl. New run) refuses too.
  Liveness comes from the host's spawn done-probe (`ctx.spawn`); without one it is
  unknown and only the card's own `GET /api/spawn/{id}` poll decides.

**Tokenomics**
- Per-project + overall cost / credits / tokens.
- Crew per-turn usage rows (`~/.kiro/crew/usage/tokens/*.jsonl`, always on — no
  telemetry opt-in needed) attributed per project via the deterministic slot — summed over
  every drive-slot generation the folder has had.
- Cross-harness USD from the AI-DLC Platform `central.db` rollup (lights up once run
  ledgers are folded).
- **Cost per run (intent)** on the board tile and the drawer header, for the folder's ACTIVE
  intent only (`ui/src/runCost.ts`): USD (platform fold / Claude·Bedrock) when available, else
  Kiro credits; the drawer adds USD and tokens when the rows carry them. A folder with several
  intents also shows **Folder total (N intents)** separately, with the part no intent could
  claim. Attribution (`backend/app.py` `intent_costs`, reusing the all-generations sum): each new
  intent is created in a fresh session and begun in another, both recorded in the drive log —
  the `begin` session goes to the intent it began (the entry's `intent`, logged from this build;
  an older entry without it = the active intent if it is the folder's last begin), the
  `--new-intent` session before it counts from that send on; a one-intent folder gets
  everything; the rest stays in the folder total only. Measured on tinyurl (2026-09-30):
  260929-enterprise-tinyurl 659.1 credits, folder 674.7, 15.6 unattributed (g4's two re-scope
  turns before the new intent existed). Limit: an `$aidlc intent <dir>` switch inside one
  session is not seen.
- **Cost by team / by person** — the platform rollup attributes cost to team and
  user via `~/.aidlc-platform/identity.json` (`teamByUser` > `teamByProject` >
  `defaultTeam`). Re-fold ledgers after editing the identity map.
- **Fold now** — a Cost-tab button re-runs the platform ledger bridge over
  discovered runs to refresh cross-harness $ (idempotent; adds only new buckets).
- **Cost by stage / by model** — drill-down rollups from the platform ledger
  (which carries stage × model), for spotting where spend concentrates.

**Notifications** — sidebar badge (count of runs needing you) + toast when a run
newly opens a gate.

---

### How a run is driven (and why) — verified live on Crew `kas`, 2026-09-27
- **One session per project folder, launched AS the project agent.** The cockpit
  creates its own slot (`POST /api/chat/slots {name, agent}` — no turn yet), binds
  the run dir (`POST /api/chat/slots/{slot}/project`), then sends the seed. AI-DLC's
  hooks are agent-scoped (`.kiro/agents/aidlc.json`) and need cwd = the run dir;
  a session launched as the host default (`kirocrew`) or unbound can't record a
  human answer (`HUMAN_TURN`) and the gate refuses it. Only a slot the cockpit just
  created (or adopted, history-less) is bound (a re-bind resets a live session); a usable slot
  is never re-bound.
- **Stale-session guard (`ui/src/driveSession.ts`, one path for every send).** Measured
  2026-09-29 (tinyurl-express-plus): the folder's slot `aidlc-cockpit-1c1gt9a` had an old
  session behind it (`dashboard_<slot>`, run as `default`, unbound, with history). A session
  outlives its slot, so re-creating the slot under the same key REVIVED that session; the old
  code trusted a localStorage "already bound" flag, skipped create + bind, and the card said
  "Sent" though the message never reached the history. Now, before every send (Actions, New
  run, ▶ Resume, ▶ Continue, gate / decision / question answers, conversation chips; also
  view / pop-out of a missing slot) the cockpit reads `GET /api/chat/slots` (the slot's
  `agent` + `project`) and the paged `GET /api/sessions` (`dashboard_<slot>`'s `agent`).
  **Stale** = agent ≠ the run's agent, unbound, bound to another folder, backing-session
  agent ≠ the run's agent, or missing while its old session still exists (or the session
  list is unreadable). A stale slot is **never reused or overwritten**: the backend rotates
  the folder to a new generation `<slot>-g<N>` (`POST /drive-slot/rotate`, compare-and-swap,
  persisted in `~/.kiro/crew/aidlc-cockpit/drive-slots.json`, so the card, New run and every
  later send share it), the cockpit creates it **agent-less**, binds the folder, **then** sets
  the agent (`POST /api/chat/slots/{slot}/agent`), and re-reads it to **verify** agent +
  binding + Crew's own `effective_agent` claim before the seed (else "Send failed: <reason>",
  nothing sent). Why agent-less (measured 2026-09-29, Crew 0.8.0-insider.1): `aidlc` is a
  PROJECT agent (`<folder>/.kiro/agents/aidlc.json`, not in Crew's roster); a create that
  names it has no folder yet, so Crew falls back to the default member binding and refuses
  AFTER publishing the slot — `503 {"error": "memory store 'default' is unavailable:
  Execution memory is unavailable: member identity is missing or ambiguous; Global was not
  used", "code": "store_unavailable"}` (the old create path only ever worked on the prior
  Crew build). Set after the bind, the name resolves in the folder's `.kiro` scope. A key
  with **no history** — no slot, or a slot with 0 messages and no backing session (what a
  refused create leaves) — is adopted instead of rotated, so failed Sends never burn
  generations (tinyurl went 0 → 4 on four). Crew's error text is shown verbatim as
  "`<error>` (`<code>`, HTTP `<status>`)". A send carries `meta.sendId`; it is reported **Sent**
  only when that user row appears in `GET /api/chat/slots/{slot}` (or **Queued** when it is
  in the slot's queue — a busy session), polled for up to 15 s; otherwise the error says why.
  Generation 0 is the old key, so existing healthy sessions keep working unchanged.
- **Drive observability (measured 2026-09-29, installed 0930c21).** A Send "flickered and did
  nothing": the tab was still running the pre-reinstall bundle (see Install — reload), and every
  cockpit error notice was invisible — the app passed `text=` to the host's `ErrorNotice`, which
  renders `message` and returns nothing without it (`types/kirocrew.d.ts` now types the host
  contract; the test mock throws on `text`). Now: every drive attempt records each step (method,
  path, HTTP status, Crew's error text + raw body, first 200 chars) and each decision (assess,
  rotated, create-refused, verify, send-dispatched, confirm) in `ui/src/driveLog.ts` and ships it
  to `POST /drive-log` (`GET /drive-log?limit=` reads it back); a send's result on the card and
  on the Actions row is **sticky** (`ui/src/sticky.ts`, keyed by project root — survives the
  live refresh, the panel being closed/re-opened, the card remounting) until dismissed (✕); and
  a tab whose baked build id differs from the installed bundle's (`GET /build`) refuses to drive
  ("reload the page… Nothing was sent") and shows a banner.
- **Start:** `$aidlc --scope <scope> <vision>` (a folder with no intent) / `$aidlc --new-intent
  --scope <scope> <vision>` (a folder that has one — see above) — the scope is passed to the engine,
  so the plan menu isn't re-asked (a chip reply there created a scope-only
  placeholder intent). The session opens immediately; `POST /api/chat` streams the
  whole turn, so sends are dispatched, never awaited.
- **Gate buttons send the exact choice** (`Approve` / `Request Changes: …` /
  `Reject Initiative` …), never framed; the panel shows the reviewer verdict +
  findings first, and Approve confirms when there are Major findings. The choices
  are read from the run's installed stage file
  (`<harness dir>/aidlc-common/stages/<phase>/<slug>.md` via `/artifact`;
  `ui/src/gateChoices.ts`) — every gate-line format in calc-test and upstream
  main (`Approval gate: A (note) / B / C (note).`, `Standard approval gate (…)`,
  `Standard 2-option approval (…)`, `Structured approval question with options: …`
  inline or as sub-bullets, a ` ```question ` fence with `header: Approval`).
  The parenthetical note is shown as a description, never sent; a conditional
  choice ("Add Units Generation (if it was skipped …)") says "only if …"; a choice
  that ends the work (Reject / end workflow / abandon …) asks to confirm first.
  Unreadable or undeclared → the protocol default Approve / Request Changes.
  Discuss / Open conversation / Pop-out are view-only.
- **Answer questions** (card panel): radios vs checkboxes per question, Submit
  enabled only when every question is answered, sends the answers only.
- **Waiting on you — mirrors AI-DLC's own Stop-hook signals:** gate (`[?]`/`[R]`),
  open stage questions (`## Qn` with a blank `[Answer]:`), a **logged decision**
  (the last `DECISION_RECORDED` for the stage after its latest `STAGE_STARTED` /
  `STAGE_AWAITING_APPROVAL`, not yet closed by `QUESTION_ANSWERED` /
  `SUMMARY_CONFIRMATION_RECORDED` / …), and an in-flight compose proposal
  (`aidlc/.aidlc-compose-pending`). Decisions cover the answer-mode menu, guided
  questions, the summary confirmation and learnings; the card replies in AI-DLC's
  format (exact label; `Qn: A, C`; multi-select → `1, 3`; Other → text), **framed as
  an answer**: first line `Answer to "<logged question>":`, then that body
  byte-identical (labels one per line); Other → `Answer to "<question>": <text>`
  (`ui/src/decisionReply.ts`). Measured: bare labels were sometimes forwarded by the
  conductor to `engine orchestrate next '<text>'`, which asked a new-work-routing
  question; the frame tells it this answers the logged `DECISION_RECORDED`, so it
  goes through `aidlc-log answer --details "<exact choice>"`. Gate buttons,
  conversation chips and free chat are NOT framed. When the pending decision is the
  **answer-mode menu** for the stage whose questions file is open, the decision
  panel and "Questions pending" merge into one: the logged modes plus **Answer
  here on the card**, whose submit sends the logged `Chat` label (framed) followed
  by the answers in ONE message — §3 Step 3c Chat mode (the conductor writes the
  `[Answer]:` tags with `**Mode:** chat`, then runs the summary confirmation). Not
  "I'll edit the file": the card never writes the file. No `Chat` option logged →
  the two panels stay separate. Guided
  questions recover option text + multi-select from the questions file (the audit
  row drops both). The **§13 learnings candidate chooser** (e.g. "Approval & Handoff
  learning candidates", "Which … learnings should be kept…", "… learnings to keep",
  or any learnings question offering "Keep no … learning" / "Nothing to keep") is
  inferred as multi-select — the audit carries no `multiSelect` flag: checkboxes
  ("Choose any"), the "Keep no … learning" sentinel is exclusive, "Describe another …
  learning" opens a text box (sent as `<label>: <text>`), ≥1 pick required, and the
  reply is the kept labels verbatim, one per line. The follow-up "Anything to add for
  next time?" (Nothing to add / Add a note) and the per-candidate Keep/Promote/Skip
  stay single-select (`ui/src/learnings.ts`). **Candidate text:** the chooser reads the
  stage's candidates from `GET /learnings` (AI-DLC's read-only `engine learnings surface`,
  falling back to the same parse of the stage's `memory.md`). Generic labels ("Keep
  learning N" / "Keep N" / "Learning N", measured on tinyurl market-research 2026-09-30)
  show candidate N's summary (bold) + context (muted) under the checkbox; a label that
  already carries text shows the context of the ONE candidate whose summary contains it
  (ambiguous → nothing). The reply still sends the exact logged label; a diary written
  after the ask is flagged ("numbers may not line up"). Answered questions collapse; **Change** sends
  `Revise Qn: was … → now …` (locked at a gate). "No review ran" is stated.
- **Offered in the conversation:** for asks AI-DLC never records (e.g. the
  engine's new-work routing menu), the card reads the run session's recent
  messages (`GET /api/chat/slots/{slot}?limit=12`) and shows the pending options
  exactly as the chat does, via the host SDK's `deriveFollowUpOptions` (namespace
  import — an older host without it simply shows no panel). Hidden while the agent
  runs, once you've replied, or when it is the SAME ask as a pending logged
  decision or an open gate — the decision was logged at/after the offering message,
  or an offered label equals a logged option / gate choice — so you answer with the
  recorded labels (a reworded offer is noted inside the decision panel). An older
  decision with no shared label leaves the offer showing (it is the live ask, e.g.
  new-work routing).
  Long-pending asks show "waiting N days".
- **Continue:** on Crew's interactive runtime AI-DLC's Stop-hook "continue" is
  dropped, so a run idles at stage boundaries. The card shows **▶ Continue** when
  `.aidlc-stop-hook/block-count.json` is newer than the state file.
- **Credits:** several intents in one folder share one session; its cost is shown
  on the most recent run only and counted once in totals.

### Safe install (AI-DLC's ownership-aware installer) — measured against AI-DLC 2.10.0
- **v2 never copies.** Install and add-harness run `bun <dist>/<harness-dir>/tools/aidlc.ts
  config --harness <h> --from <dist>/<h> --project-dir <dir> --json` with cwd = the project:
  `--dry-run` first, then apply (`--yes --plan-token <token>`) only when the plan has **0
  conflicts** — the token makes AI-DLC refuse if the project changed since the plan. Never
  `--force`. (A copytree used to overwrite AGENTS.md, harness trees and `.kiro/settings/cli.json`.)
- **Harness detection** (`harnesses` on every project/detail): per harness dir, the stamp
  (`<dir>/tools/data/aidlc-stamp.json` → name, version) and the ownership record `aidlc config`
  writes (`<dir>/tools/data/aidlc-manifest.json`, not in the dist): `aidlc-config` = both,
  `unowned-copy` = stamp only (a hand copy), `unknown` = AI-DLC files, no stamp. `driveHarness`
  = `aidlcHarness`; `needsHarness` when it isn't installed.
- **Add harness** (detail panel): plan → plain-language summary → confirm → add. Refused:
  any conflict except the one below; a sibling that is `unowned-copy` (→ "Adopt it first", the
  adopt flow inline — never adopted as a side effect of adding another harness) or `unknown`; a
  sibling that predates shared onboarding ("refresh it first"); Kiro CLI + Kiro IDE (both `.kiro/`).
- **Adopt a hand-copied install** (`unowned-copy`, detail panel → **⤵ Adopt this <harness>
  <version> install**): `POST /harness/plan {…, adopt:true}` runs AI-DLC's own dry-run for that
  harness **only with a source at the copy's OWN version** (its stamp's `frameworkVersion`).
  Measured on calc-test (2026-09-29): a hand-copied 2.8.2 tree was offered Adopt with the
  prepared 2.10.0 source — that is an in-place UPGRADE mid-run, not an adopt; now refused as such.
  - No matching source prepared → `refusal.kind: needs-matching-release` + `matchingRelease
    {version, distId: "release@<v>", exists, status}` → **⬇ Prepare verified release v<v>**
    (`POST /sources/prepare {distId:"release@<v>"}`: the same fetch + checksum + `gh attestation
    verify` as Latest release, into `sources/release/<v>/`; the card re-plans until ready).
    Pre-2.9 releases (e.g. v2.8.2) ship no copy runtime: `aidlc-runtime-<v>.tar.gz`, checked
    against `checksums.txt` AND `version.json` `assets[]`; its attestation verifies (measured).
  - The version has no GitHub release (fork/unreleased builds, e.g. 2.5.x) → *No matching
    release; adopt unavailable* (`no-matching-release`); GitHub unreachable → `release-check-failed`.
  - An explicit `distId` at another version → `version-mismatch` ("use Upgrade").
  - Measured on 2.8.2 (scratch copies, `~/wt/logs/adopt-scratch/`): a pristine hand copy of the
    2.8.2 release plans **0 conflicts** (preserve=300) and applies (ownership record written).
    calc-test's own 2.8.2 tree is NOT the released build (18 conflicts, e.g. hooks/tools differ)
    → refused with AI-DLC's list + branch-and-reinstall steps (`git switch -c aidlc-reinstall`,
    move the files aside, `aidlc config --harness <h>`, re-apply edits). `unknown` (no stamp) is
    not adoptable. New run on a copied folder: install skipped, the note points at Adopt.
- **Upgrade to <version>** (a separate, labelled action — **⇧ Upgrade <harness> <from> to <to>**):
  offered for an installed harness (owned or a copy) when the first prepared source is at another
  version. `POST /harness/plan {…, upgrade:true, distId}` → `fromVersion`, `distVersion`, counts;
  `midRun` + `activeWorkflows` + `midRunWarning` when a workflow is not Completed (a mirror of
  AI-DLC's own `activeWorkflowDescriptions`: registry status not complete/archived and state
  `Status` not Completed/Archived). A mid-run upgrade needs an explicit tick in the card and
  `acknowledgeMidRun:true` on `/harness/add` (else 409). Measured: an UNOWNED 2.8.2 copy +
  2.10.0 = 158 conflicts → refused "Adopt it at 2.8.2 first"; the same copy adopted at 2.8.2
  then plans update=198 conflict=0. AI-DLC itself refuses both adopt and upgrade while a
  workflow is active ("refusing to refresh while 2 workflow(s) are active" on calc-test) →
  `refusal.kind: workflow-active`, explained.
- **Crew's cli.json.** Crew writes `.kiro/settings/cli.json` into any dir a session opens in,
  which conflicts with AI-DLC's (it sets `chat.defaultAgent: "aidlc"`). When that is the ONLY
  conflict and the file doesn't name `aidlc`, the add offers **resolveCrewCliJson**: back it up
  to `~/.kiro/crew/aidlc-cockpit/backups/<ts>-<slug>-cli.json`, re-plan (must differ only by
  cli.json + the ownership record), apply, then merge back the Crew file's
  `chat.modelDefaults` for models AI-DLC doesn't set (AI-DLC's value is kept on a clash; other
  Crew keys are reported, not merged). Reported exactly; restored if the apply fails.
- **UI:** a card whose folder lacks the drive harness shows **＋ <Kiro CLI> harness**; the
  detail panel lists installed harnesses (version + ownership) and runs **Add harness** as
  plan → plain-language plan/conflicts → Confirm (with the cli.json option when offered).
- **Git bootstrap (new run):** after the cockpit installs AI-DLC into a folder that is not
  inside any git work tree, it runs `git init -b main` + `git add -A` (honours the `.gitignore`
  AI-DLC merged) + ONE commit `chore: install AI-DLC <version> (AIDLC Cockpit new run)` — as you
  when `user.email` is configured, else as "AIDLC Cockpit <aidlc-cockpit@localhost>" (said so).
  Measured why: calc-test had no repo → practices-discovery "found no Git commit to bind", and
  Construction's Bolt worktrees need git. Already a repo, or inside a parent repo → untouched
  (no nested repo, no commit). A skipped/failed install, and the drawer's Add harness, never
  touch git; the New-run form's add-harness path does (`initGit:true`). Result shown on the form
  (`git` in the `/install-aidlc` result).
- **New run on an existing folder:** drive harness installed → install skipped, just
  `$aidlc --new-intent --scope <s> <vision>` when it already has an intent (plain `--scope` would
  re-scope that intent), `$aidlc --scope <s> <vision>` when it has none; AI-DLC under another harness only → the
  add-harness flow instead of installing. v1 is no longer offered (see below).

### AI-DLC sources for a new run — measured 2026-09-29
The old defaults lied: "v2-git" pointed at a fork branch (vl-native-b = 2.5.11) and "v2-release"
at a checkout on another branch (sap-plugin-on-latest-upstream = 2.8.2), while the real latest
release was **v2.10.0** (2026-09-24) with daily previews `v2.10.1-preview.YYYYMMDD.N`. Now:
- **Latest release** (default) — the newest GitHub release of `releaseRepo` (stable, or newest
  incl. previews with **include previews**), resolved from the releases API (cached 15 min,
  refreshed in the background). **Prepare** (automatic when picked) downloads that release's
  `aidlc-copy-runtime-<v>.tar.gz` + `.sha256` + `version.json` + `aidlc-release.intoto.jsonl`,
  checks the sidecar checksum, that `version.json` names the release, and — with `gh` — the
  attestation exactly as AI-DLC does (`gh attestation verify <archive> --bundle … --repo …
  --signer-workflow …/release.yml|preview-release.yml --source-ref … --source-digest …`); a
  failure keeps nothing. Then it installs through that release's own installer: **`config
  --download`** when the installer has it (AI-DLC downloads + verifies the release again itself;
  measured on 2.10.1-preview.20260928.1), else **`--from` the verified runtime** — measured: the
  released **2.10.0** installer rejects `--download` ("unknown config option --download"; the flag
  is on main after 2.10.0). The label says which. Offline → the newest already-prepared release.
- **Latest main** — a cockpit-managed clean checkout at
  `~/.kiro/crew/aidlc-cockpit/sources/main` (shallow clone of `mainRepoUrl`; Prepare = `git fetch
  --depth 1 origin main` + `reset --hard` + `clean`, `bun install --frozen-lockfile`, `bun
  scripts/package.ts`), installed `--from` its `dist/<h>`. Labelled `Latest main — <version> @
  <sha> (unreleased, may be ahead of release)`.
- **Local repo** — a folder you pick (path / 🖥 Choose); must have `scripts/package.ts` +
  `core/tools/aidlc-version.ts`. Label `Local repo — <name> · <version> · <branch|detached @ sha> ·
  clean|dirty (N)`. **Build** is explicit (it writes into that repo): `bun install
  --frozen-lockfile` only if `node_modules/` is missing, then `package.ts --check`; `dist/` is
  rebuilt only on drift. Any later edit (HEAD, porcelain, or a dirty file's mtime/size) marks it
  "needs build" again.
- **Pinned** (optional) — config `distributions: [{id, label, repo}]` uses that repo's committed
  `dist/<h>` as-is.
- **v1 is not offered** for new runs (prompt rules — no engine, hooks or gates, so the drive
  features don't apply); existing v1 projects are still observed on the board.
- Every install still goes through the safe `aidlc config` path (dry-run → 0 conflicts → apply
  pinned by plan token; never copytree, never `--force`). Heavy work runs in a background thread
  with timeouts; the form polls `/distributions` while a source prepares, and Start stays disabled
  until the chosen source is ready. Add harness (drawer) uses the first ready source (release first)
  and says so if none is prepared.

## Architecture

```
┌─ ui/ ─ React 18 + Vite SPA (one file: src/App.tsx)
│   • @kirocrew/app-sdk (host-provided): useAppApi, useChatLauncher, ChatEmbed,
│     useNavBadge, useNotify, useAppEvents
│   • Builds to dist/index.mjs (COMMITTED — the installer copies it verbatim)
│
└─ backend/ ─ in-gateway Python hooks (stdlib only)
    • app.py    — transport-free handlers  fn(query, body) -> (status, dict)
    • routes.py — adapts them to Crew AppRoute(method, path, handler)
    • Mounted at /api/apps/aidlc-cockpit/  (22 table routes + the ctx-aware /spawn)
```

Discovery (walking the scan roots) is the only slow path (~5-6s on a broad tree;
often disk/iCloud latency, not dir count). It is served **stale-while-revalidate**:
an in-memory cache PLUS a disk snapshot (`discover-cache.json`, survives restart)
are returned instantly, and a background thread re-walks when the data is older
than the 120s TTL. Only the very first walk (no snapshot yet) is synchronous;
`/projects?fresh=1`, Fold, and config changes force a fresh walk.

The backend runs **inside the Crew gateway process** with full filesystem access.
It reads run state/artifacts, aggregates usage, and (for the New-run flow) writes
uploaded files and pops the OS-native folder dialog.

### Backend endpoints (`/api/apps/aidlc-cockpit/`)

| Route | Method | Purpose |
|-------|--------|---------|
| `/health` | GET | Liveness + version |
| `/projects` | GET | Discovered runs with gate/stage state (+ `boardVersion`) |
| `/changes` | GET | Cheap change signal: `{boardVersion, runs:{id: watchSig}}` — same stat pass as `/projects`, tiny payload; the UI polls it every 5 s |
| `/detail` | GET | One run + its last 200 audit events (each with a short `detail`) + `gateOpenedAt` |
| `/learnings` | GET | `?path=<state file>&stage=<slug>` → the stage's §13 candidates `{source: aidlc\|memory.md\|none, candidates:[{id, source_heading, ts, summary, context}], parked, memoryPath, mtime, fallbackReason?}` — AI-DLC's read-only `bun <harness>/tools/aidlc.ts engine learnings surface --slug <stage>` (20 s timeout, off the gateway loop), used only when it answers for THIS card's intent + stage; otherwise the same `parseMemoryEntries` rules over the card's `memory.md`. Known state files only (contained like `/detail`); cached by `memory.md` mtime+size |
| `/artifact` | GET | Read one `.md` artifact (scan-root contained) |
| `/tree` | GET | A run's artifact tree (contained, bounded) |
| `/actions` | GET | `?projectRoot=` → the run's Actions menu derived from its own install (skills / scope-grid / stage-graph) + `hasIntent`, `intents`, `activeIntent` (new-work items carry `newIntent`, `beginCommand`; compose with an intent carries `scopeArg`); `available:false, needsHarness` without the drive harness |
| `/intents` | GET | `?projectRoot=` → `{hasIntent, intents:[{space, dir, slug, scope, status, active}], activeIntent:{space, dir, source: cursor\|only-record}}` (a missing folder = none) — New run decides `--scope` vs `--new-intent` from it |
| `/dirs` | GET | Directory browser for New-run (contained, no upward escape) |
| `/upload` | POST | Write New-run input files into the target dir (base64, contained) |
| `/pick-dir` | POST | OS-native folder dialog → absolute path (local gateway only) |
| `/add-scan-root` | POST | Add a directory to scan roots (idempotent) |
| `/ensure-dir` | POST | Create the New-run target dir (so a run doesn't hang on an interactive mkdir approval) |
| `/distributions` | GET | New-run AI-DLC sources (release / main / local / pinned) with measured labels, `status` (ready · needs-prepare · preparing · checking · unconfigured · error), prepare progress, and the scopes each dist ships |
| `/sources/prepare` | POST | `{distId: release\|main\|local\|release@<version>}` → start the background prepare (release fetch + verify, main fetch + build, local build); 202 + progress |
| `/install-aidlc` | POST | Install the chosen source into a run's dir so `$aidlc` works — via AI-DLC's own `aidlc config` (skips when the drive harness is already installed; 409 → add-harness flow otherwise; 409 `needsPrepare` when the source isn't ready; `git` = the git bootstrap result) |
| `/harness/plan` | POST | `{projectRoot, harness, adopt? \| upgrade?+distId}` → dry-run `aidlc config`: counts, conflicts, `decision` (`ready` / `resolvable-cli-json` / `refused` / `already-installed`), plain-language explanation |
| `/harness/add` | POST | `{projectRoot, harness, confirm:true, planToken?, resolveCrewCliJson?, adopt?, upgrade?+distId, acknowledgeMidRun?}` → apply a safe plan (never `--force`) |
| `/scopes` | GET | Selectable AI-DLC scope catalog (config-overridable) |
| `/fold` | POST | Re-run the platform ledger bridge over discovered runs to refresh cross-harness $ (idempotent) |
| `/spawn` | POST | Launch an unattended run via the bundled `aidlc-runner` agent (`ctx.spawn`; needs `permissions.spawn`; per-day capped). Refused 409 `{code: runner-busy, blockers}` BEFORE the budget is spent when the one-runner guard fails (body may carry the card's `attended` slot evidence + `headlessLive`) |
| `/run-guard` | GET/POST | `?projectRoot=` or `{projectRoot, attended?, headlessLive?}` → `{headless:{spawnId, live}, blockers:[{code, reason}], refusal, quietMinutes}` — the same check `/spawn` enforces, without spawning (codes: `headless-live`, `attended-running`, `attended-approval`, `attended-queue`, `attended-recent`, `attended-recent-send`, `pending-human`) |
| `/tokenomics` | GET | Per-project + overall cost/credits/tokens (Crew usage summed over every drive-slot generation of the folder; `slot` = current, `slots` = all); per card `intent` (this intent's attributed usage, null = none), `folder`, `folderUnattributed`, `folderIntentCount`, `folderPlatform` |
| `/drive-slot` | GET | `?projectRoot=` → the folder's CURRENT drive slot `{slot, generation, base, slots, realRoot, headless:{spawnId, live}}` (generation 0 = `slot_for_run`; `headless.live` true = an attended send is refused) |
| `/drive-slot/rotate` | POST | `{projectRoot, from, reason}` → advance to a fresh generation `<base>-g<N>`; compare-and-swap on `from` (a second caller gets the already-rotated slot, `rotated:false`) |
| `/drive-log` | POST | One drive attempt (UI `driveLog.ts`: every step's method/path/HTTP status/Crew error body + decisions) → appended to `~/.kiro/crew/aidlc-cockpit/drive-log.jsonl` (strings ≤200 chars, secret-looking keys dropped, rotates at 2 MB keeping one `.1`) |
| `/drive-log` | GET | `?limit=` (1–500, default 50) `&projectRoot=` → the newest attempts, oldest first |
| `/build` | GET | `{buildId}` baked into the INSTALLED `ui/dist/index.mjs` (`cockpit-build:<hash of UI sources>`); the UI refuses to drive when its own id differs (tab running a replaced bundle — reload) |
| `/settings` | GET/POST | Read / patch app config |

Uses these gateway endpoints (declared in `app.json` `permissions.api`):
`/api/status`, `/api/sessions`, `/api/usage`, `/api/chat`, `/api/chat/slots`.

---

## Install

```bash
kirocrew app install /path/to/aidlc-cockpit
kirocrew config set agent.apps_trusted '["aidlc-cockpit"]'   # trust THIS app alone
kirocrew app enable aidlc-cockpit
```

Then open the dashboard (`kirocrew token` prints the URL) → sidebar **AIDLC Cockpit**.

The app runs unsandboxed with gateway privileges, so it requires trust. Trusting it
alone via `agent.apps_trusted` keeps `agent.apps_allow_third_party` off (least
privilege).

## Install via registry (teams / SAs)

This repo is also its own **Kiro Crew federated registry** (`app-registry.json`
at the root lists the app), so a teammate can one-click install it from their own
gateway's App Store instead of cloning manually.

1. Add the registry (via the dashboard **Apps → Sources**, or `PUT /api/apps/registries`):
   ```json
   { "registries": [
     { "name": "tvora-aidlc", "repo": "git@ssh.gitlab.aws.dev:tvora/aidlc-cockpit-kirocrew-app.git", "branch": "main" }
   ] }
   ```
   The `repo` URL **must be byte-identical** to the app entry's `gitUrl`. This is
   the private-forge **same-repo carve-out**: apps in an external registry are
   otherwise cloned credential-free (which fails on a private GitLab), but when
   the entry's `gitUrl` equals the configured registry `repo`, the gateway clones
   (and fetches icons) with the operator's own SSH credentials.
2. Refresh (`POST /api/apps/registries/refresh`) → **AIDLC Cockpit** appears in the
   App Store → Install.
3. Trust it (executable backend code is off by default):
   `kirocrew config set agent.apps_trusted '["aidlc-cockpit"]'`, then Enable.

The committed `ui/dist/index.mjs` means no build runs at install time. To grow
into a multi-app registry later, move apps under `apps/<name>/` in a dedicated
registry repo (the same carve-out applies as long as apps stay in that repo).

## Configuration

Config persists at a **stable path** (`~/.kiro/crew/aidlc-cockpit/config.json`)
that survives reinstall. Precedence: env override > config file > shipped defaults.

| Key | Meaning |
|-----|---------|
| `scanRoots` | Directories scanned for AI-DLC projects (env: `AIDLC_COCKPIT_ROOTS`, colon-separated) |
| `maxDepth` | Walk depth under each root |
| `excludeDirs` | Directory names pruned during the scan |
| `defaultRole` | Persisted role-lens selection |
| `driveAgent` / `roleAgents` | Which Crew agent drives (globally / per role) — the model/effort governance lever |
| `driveModel` / `driveEffort` | Advisory model/effort seeded into drive prompts |
| `scopes` | Override the New-run scope catalog |
| `platformRepo` | AI-DLC Platform repo path (holds the ledger-ingest bridge for "Fold now") |
| `spawnDailyCap` | Max unattended headless runs per calendar day (default 10) |
| `headlessQuietMinutes` | One runner per project: minutes the attended session must be quiet before a headless run may start (default 30; 0 = only the live checks; also in Settings) |
| `aidlcHarness` | Which dist harness to install into a new run (default `kiro`; kas backend) |
| `includePreviews` | "Latest release" follows previews too (default false) |
| `autoBeginNewIntent` | After a `--new-intent` send, begin the new intent in a fresh session by itself (default true; false = the card's ▶ Begin button only) |
| `localRepo` | The "Local repo" source (validated: an aidlc-workflows checkout) |
| `releaseRepo` / `mainRepoUrl` | Where releases / main come from (default `awslabs/aidlc-workflows`) |
| `distributions` | OPTIONAL extra pinned repos `[{id, label, repo}]` (committed `dist/<h>` used as-is); v1 entries ignored |

## Develop / iterate

```bash
cd ui && npm install --legacy-peer-deps   # @kirocrew/app-sdk is host-provided (404 on registry)
npm run build                              # → dist/index.mjs

# Reinstall loop (uninstall REVOKES trust, so re-trust every time):
kirocrew app uninstall aidlc-cockpit
kirocrew app install "$PWD/.."             # from ui/, point at the app root
kirocrew config set agent.apps_trusted '["aidlc-cockpit"]'
kirocrew app enable aidlc-cockpit
```

**After every reinstall, RELOAD the Crew tab.** The host imports the bundle by a fixed URL and
the browser keeps the already-imported module until a full page reload (only dev-mode apps get
an automatic reload) — measured 2026-09-29: a tab kept running the pre-fix bundle after a
reinstall and its sends failed the old way. Builds from fix/drive-observability on detect this
(`GET /build` vs the id baked into the tab's bundle): a banner, and sends are refused until the
reload.

### Tests — the quality gate (run before every commit/install)

```bash
./verify.sh   # backend unittest + ui typecheck + eslint + vitest + build
```

**Rule for org distribution: every change and feature ships with unit + integration
tests; `verify.sh` must be green; CI (`.gitlab-ci.yml`) blocks red MRs + main.**

> **Enabling CI (one-time):** the pipeline is defined in `.gitlab-ci.yml` and runs
> `verify.sh` on every merge request + `main`. It only executes once a **runner** is
> attached to the GitLab project — GitLab → Settings → CI/CD → Runners (enable a
> shared runner, or register a project runner). No code change needed; the config is
> validated (`npm ci` in sync, build externalizes the host SDK).

- **Backend** (`tests/`, stdlib `unittest`, no deps/venv): state parser + discovery,
  path containment + upload sanitization + add-scan-root, cost rollups
  (project/team/user/stage/model), scopes/distributions/install-aidlc/ensure-dir/
  settings/detail endpoints, safe install (`test_harness_install.py`: every plan/add branch
  against `tests/stub_aidlc.py`, which emits the measured `aidlc config` outputs) +
  `test_harness_real.py` (the REAL 2.10 installer into temp dirs; skips without
  `~/wt/aidlc-main-28f9/dist` or bun — override with `AIDLC_REAL_DIST_REPO`),
  `slot_for_run` djb2 goldens (must match the UI),
  headless task + spawn record, the one-runner guard (`test_run_guard.py`: the measured tinyurl
  timeline refused, quiet period, drive-log outcomes, slot evidence, pending human, the spawn
  route refusing before the budget, and `backend/routes.py` with aiohttp/Crew stubbed), the new-intent rule (`test_new_intent.py`, against VERBATIM
  engine output in `tests/data/new-intent/`: `--new-intent` vs `--scope`, compose starting plan,
  `notStarted`, active intent, `/intents`, `autoBeginNewIntent`), `scripts/safe_restart.py` restart-safety verdicts
  (mutation-checked). Uses env seams (`AIDLC_COCKPIT_ROOTS`,
  `AIDLC_PLATFORM_DB`, `KIROCREW_HOME`) against temp dirs — never touches real state.
- **Frontend** (`ui/`, vitest + jsdom): a mount **smoke test** (catches load/render
  crashes) + **integration tests** driving the real app against a recording SDK mock
  (`tests/kirocrew-mock.tsx`; `__mock.fail()` rejects a POST like the real SDK's
  `ScopedApiError`) — New-run install-before-drive, Add-harness plan/confirm + New-run on an
  existing folder (`Harness.integration.test.tsx`), the learnings chooser + candidate text
  (`Learnings.integration.test.tsx` + classifier/mapping unit `learnings.test.ts`; backend
  `test_learnings.py` pins the Python port to the REAL `learnings surface` output for tinyurl
  market-research in `tests/data/learnings-tinyurl-market-research/`; opt-in live parity:
  `AIDLC_COCKPIT_REAL_LEARNINGS=1`), answer framing +
  one-ask-one-panel + stage-file gate choices + answer-mode merge
  (`Answering.integration.test.tsx`, units `decisionReply.test.ts` / `gateChoices.test.ts` —
  the latter table-driven over verbatim gate lines and, when present locally, every
  stage file in calc-test and `~/wt/aidlc-main-28f9`), Cost rollups + Fold,
  drive/steer + model + autonomy + pop-out, headless start, one runner per project
  (`RunGuard.integration.test.tsx` + unit `runGuard.test.ts`), gate questions, file browser,
  drive observability (`DriveObservability.integration.test.tsx` + unit `driveLog.test.ts`:
  visible + sticky errors, panel re-order, drive-log contents, stale-build gate), the new-intent
  two-step flow (`NewIntent.integration.test.tsx`: `--new-intent` send → auto-begin `$aidlc` in a
  DIFFERENT fresh session exactly once, setting off → ▶ Begin, pre-existing intents never begin,
  compose starting plan → `$aidlc-compose <task>`, active-intent header/list/warning), the
  open conversation following the begin + the creator-slot rename (`NewIntentSlot.integration.test.tsx`),
  adopt-at-the-installed-version + Upgrade (`Adopt.integration.test.tsx`; backend
  `test_adopt.py` / `test_adopt_version.py`), the Activity panel (`Activity.integration.test.tsx` +
  unit `activity.test.ts`, fixture = the parser's output on a trimmed copy of calc-test's real
  audit, sync-checked by `tests/test_activity_events.py`), answered-awaiting-record
  (`Answered.integration.test.tsx`). Mutation checks: `~/wt/logs/mutate_activity_adopt.py`.
- **`tsc` typecheck + `eslint`** (`no-use-before-define` + react-hooks) run in the gate;
  together they've caught several load-crashes that a plain `vite build` shipped green.

**Backend (`.py`) changes also need `kirocrew restart`** — the gateway caches the
module in `sys.modules` and the hot-reconcile reimport is racy. Frontend-only
changes are served from the committed bundle, so reinstall is enough.

**Restart only when no agent turn is in flight** — `kirocrew restart` interrupts
every running turn and sub-agent in the gateway, not only the cockpit's. Check
first (read-only GETs, stdlib only):

```bash
python3 scripts/safe_restart.py                    # every Crew session + every live slot (default)
python3 scripts/safe_restart.py --cockpit-only     # only cockpit-owned aidlc-cockpit-* slots
python3 scripts/safe_restart.py --slot <slot>      # only this slot (repeatable)
python3 scripts/safe_restart.py --quiet-minutes 10 # quiet window (default 5)
python3 scripts/safe_restart.py --restart          # runs `kirocrew restart` ONLY if all SAFE
```

**What is checked.** By default: every session `GET /api/sessions` lists (paged
with `offset`/`limit`; the run fails closed if `total` changes, a key repeats
across pages, `has_more` is missing, or the keys collected don't add up to
`total`) plus every live slot in `GET /api/chat/slots` (a live slot missing from
the session list is still checked). Session key -> slot: `dashboard_<slot>`, or
a live slot's `linked_session_key` folded the way Crew names transcripts
(channel-born slots). A session key that maps to no slot is **UNSAFE**
(its state can't be read), never skipped.

**A slot is SAFE only if** its live-list entry has `running`, `stopping`,
`orchestrating`, `pending_approval` and `subagents_running` exactly `false` and
`queue_depth` `0` — sub-agents are invisible in the history endpoint, and a
restart kills them (measured 2026-09-28: a slot with `running=false`, an idle
assistant-last history and `subagents_running=true`) — AND
`GET /api/chat/slots/{slot}?limit=12` returns 200 with `running` exactly
`false`, `stopping` not set, an empty `queue`, and either:
- **empty, idle**: no messages and history `total` exactly `0` (no turn exists
  to interrupt; still requires the idle flags above), or
- no `streaming` message, a last message with role `assistant` **or a settled
  stop card**, and every message timestamped and none newer than the quiet window.
  A Stop press ends the history with a `system` row whose `cls`/`content` is
  `{"kind": "stop_event", "state": …}` (measured in `~/.kiro/crew/sessions/*.jsonl`);
  only `state` `stopped` / `stop_failed_reset` (Crew's settled states) count as a
  finished turn — `stopping`, an unknown state, or any other `system` row stays UNSAFE.

**Old / unloaded sessions.** A discovered session whose slot is not in the live
list and whose history answers **404** is SAFE ("no live slot; nothing to
interrupt"). That is only sound because the gateway checks auth first — a bad
or missing token gets **403** even for a nonexistent slot (measured), so a 404
means a valid token and no such live slot. 403 stays UNSAFE. An explicit
`--slot` that 404s is UNSAFE (probably a typo — nothing verified). A slot whose
history answers 200 but is absent from the live list is UNSAFE (sub-agent state
unknown).

Anything else missing, unparseable, or failed (HTTP error, malformed list,
nothing found) is UNSAFE. Prints one verdict + reason per slot; exit `0` all
safe, `1` unsafe, `2` could not check. `--slot` and `--cockpit-only` are
mutually exclusive. Env: `KIROCREW_GATEWAY` (default `http://localhost:5476`),
`KIROCREW_TOKEN` (default: a fresh `kirocrew token` per phase). Tokens
(measured): a token that has read `/api/sessions` gets 403 on slot-history
reads, so the session list gets its own token; the live list and every history
read share a second one (one token reads many slots). A single reused
`KIROCREW_TOKEN` therefore fails closed as HTTP 403 on every slot.

Probe routes manually with the dashboard token as a query param:
```bash
T=$(kirocrew token | sed 's/.*token=//')
curl -s "http://localhost:5476/api/apps/aidlc-cockpit/scopes?token=$T"
```

---

## Known limits / deliberate absences

- **System folder picker is local-gateway only** — it pops a GUI on the host where
  the gateway runs (macOS `osascript`, Linux `zenity`). On a remote/headless gateway
  it returns "unsupported"; use Browse or type the path.
- **No chat-attachment API** — Crew's `openChat` is message-only, so New-run input
  files are written into the target dir by the backend and referenced by absolute
  path in the seed (not attached to the chat).
- **Cannot steer an existing host chat** (403 by design) — drive always opens/uses a
  seeded session.
- **Model governance is now real per-run** — a run's model can be set live via
  `POST /api/chat/slots/{slot}/model` (the run panel's "Model (this run)" dropdown,
  fed by `/api/models`), once the run's session exists. `openChat` still has no model
  param, so role→agent pinning + the advisory seed remain the way to choose a model
  *before* the session starts.
- **Kiro backend bills in credits** (USD/tokens show 0 for kiro-cli turns);
  Claude/Bedrock turns fill USD + token counts. Both are surfaced.
- **Latest release / Latest main need network** (GitHub releases API + downloads / a shallow
  clone); without `gh` the attestation is reported "unavailable" and only the checksum binds it.
- **Installing needs `bun` on the gateway host** (AI-DLC's installer is a bun script). The
  cockpit looks on `PATH`, then `~/.bun/bin/bun`; without it a v2 install is refused, never
  copied.
- The app **adds** a surface; it never intervenes in other apps' surfaces, and there
  is no forward-compatibility promise on app seams (stays on the documented App SDK
  / REST).

## Repo layout

```
aidlc-cockpit/
├── app.json              # Crew app manifest (ui, backend hooks, permissions, config schema)
├── backend/{app.py,routes.py}
├── scripts/safe_restart.py # restart-safety check (+ guarded `kirocrew restart`)
├── ui/src/App.tsx        # the whole SPA
├── ui/src/driveSession.ts # ensure-usable-session + confirmed send (+ stale-UI build gate)
├── ui/src/driveLog.ts    # per-attempt step log → POST /drive-log
├── ui/src/sticky.ts      # module-level UI state (sticky send results)
├── ui/dist/index.mjs     # committed build output (installer copies it)
├── agents/               # bundled sample agent
├── skills/               # bundled sample skill
├── assets/icon.svg       # app icon SOURCE (gauge = stage rail + check mark)
├── assets/icon.png       # store icon, light (512x512 opaque RGB) — rendered from icon.svg
├── assets/icon-dark.png  # store icon, dark variant (palette swap) — `python3 scripts/render_icon.py`
├── ui/sidebar-icon.svg    # sidebar glyph (`ui.pages[0].iconUrl`) — generated from icon.svg
├── scripts/render_icon.py # renders both PNGs via rsvg-convert + the sidebar glyph; `--check` = drift guard
├── tasks.md              # roadmap / task tracker
└── README.md             # this file
```

### App icon

`app.json` declares the store art at top level: `iconPath: assets/icon.png` and
`iconPathDark: assets/icon-dark.png` (Crew publishing guide: square 512x512, opaque; the
dark file is optional but ships so the tile reads on dark chrome). Both are rendered from
the single source `assets/icon.svg` — a cockpit gauge whose dial is the AI-DLC stage rail
(five segments, four passed) with a check mark ("gate passed") — by
`python3 scripts/render_icon.py` (needs `rsvg-convert`: `brew install librsvg`; stdlib
only otherwise; it refuses a render that is not fully opaque). Edit the SVG, re-run the
script, commit all three; `tests/test_icon.py` fails when the PNGs are stale (when
`rsvg-convert` is on PATH), not 512x512, or carry alpha.

**Sidebar glyph.** `ui.pages[0].iconUrl: sidebar-icon.svg` (relative to `ui/`; Crew serves
it at `/apps/aidlc-cockpit/ui/sidebar-icon.svg`, a route that allows `.svg`). The rail
draws it as a plain 16 px `<img>` — not tinted, one file for both themes — so it is an
opaque violet tile carrying the store icon's own arcs + check (copied from `icon.svg` by
the same script; the hairline hub ring and base bar are dropped because they vanish at
16 px). `tests/test_icon.py` checks the manifest path, the drift, the shared geometry, the
square opaque tile and the absence of active content. **Which one the rail shows
(measured in Crew 0.8.0-insider.1's bundle and KiroCrew main, `appNav.ts` + the rail in
`App.tsx`):** the top-level `iconPath`/`iconPathDark` art FIRST (served from
`/apps/<name>/art/…`), then `ui.pages[0].iconUrl`, then a builtin lucide name, then the
generic box. So on those hosts the rail already shows `assets/icon.png` (scaled to 16 px)
and `sidebar-icon.svg` is the fallback for hosts without the art-first rule.
`ui.pages[].icon: LayoutDashboard` stays but is never used for an installed app
(builtin-only lucide lookup).

## Maintaining this README

Keep this file current with every user-visible change — new routes, config keys,
features, or limits. When you add/rename/remove a route or config key, update the
tables above in the same commit. `tasks.md` tracks the roadmap; this README tracks
what ships today.
