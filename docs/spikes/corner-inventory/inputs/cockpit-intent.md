# AIDLC Cockpit - Intent

## Purpose

AIDLC Cockpit is a Kiro Crew App-Kit application that serves as a full observe + drive control plane for AI-DLC v2 projects. It discovers every AI-DLC run on disk, shows each run's gate and stage state, cost and audit history, and lets an operator drive runs (answer gates, approve, answer questions and decisions, start new runs and new intents, run stages and reports, browse artifacts) for many projects from one board. It is built as a Crew App Kit app (not a fork, not bespoke), so an AI-DLC run is a Crew session and the app adds a governed control surface on top. It is feature-complete for a single operator.

## Users

- A single operator running AI-DLC projects through a local Kiro Crew gateway, observing and driving many projects from one board.
- Role-based viewers who filter a run's stages to their persona: BA-PM, Developer, QA, System-Infra, Architect (or All).
- Teams and SAs who install the app from a Kiro Crew federated registry on their own gateway.
- Developers maintaining the app (build, reinstall, test, restart workflow).

## Project discovery

The cockpit walks configurable scan roots to find AI-DLC projects and builds one board card per intent (one per `aidlc-state.md`).

- Supports both layouts: flat `aidlc-docs/aidlc-state.md` and V2 `aidlc/spaces/<space>/intents/<intent>/aidlc-state.md`.
- Scan is governed by `scanRoots` (env `AIDLC_COCKPIT_ROOTS`, colon-separated), `maxDepth` and `excludeDirs`; `/add-scan-root` adds a root idempotently.
- Discovery is the only slow path (~5-6 s on a broad tree, often disk/iCloud latency). It is served stale-while-revalidate: an in-memory cache plus a disk snapshot `discover-cache.json` (survives restart) are returned instantly, and a background thread re-walks when data is older than the 120 s TTL.
- Only the very first walk (no snapshot) is synchronous; `/projects?fresh=1`, Fold and config changes force a fresh walk.
- Existing v1 projects are still observed on the board.

## Run state and stage display

State is read from `aidlc-state.md` verbatim and never re-derived.

- Gate-aware stage states: `[ ]` not-started, `[-]` in-progress, `[?]` gate-open, `[R]` rejected, `[x]` done, `[S]` skipped.
- Each card shows "Needs you" actionability, current status, and an audit timeline parsed from `audit/*.md`.
- Phases in the drawer are collapsible, each with a progress bar and `done/total · N%`; skipped stages are excluded from the denominator (`(+N skipped)`), and an all-skipped phase says "skipped". The current phase, and any phase with a gate or in-progress stage, starts expanded; finished and not-started phases start collapsed; Expand all / Collapse all is available.
- Finished runs (`## Current Status` -> `Status: Completed`, read verbatim) show a Completed badge, phase label "Complete", no Resume, and collapsed phases.
- A card shows "active intent / not the active intent" when its folder holds more than one intent.

## Activity panel

The drawer contains an Activity panel built from the run's audit events.

- A "Now" line: the stage in progress (latest `STAGE_STARTED` with no `STAGE_COMPLETED` after it) and since when, or "awaiting approval since ...", plus the last completed/approved stage and when.
- Events newest-first, collapsed to 8 rows with Show all (N) / Collapse; each row has an icon with an accessible label (started, completed/approved/phase, awaiting, human turn, decision/answer, sensor, artifact, session, failed/blocked/error, other) and a short detail (sensor id and findings, decision asked, answer, error, file).
- Consecutive `SENSOR_FIRED`/`SENSOR_PASSED` events fold into one expandable "N sensors passed" line; a `SENSOR_FAILED` is never folded. Artifact runs fold likewise ("2 artifacts written", "1 created, 1 updated").
- Layout: one fixed grid of time, icon, humanized label, stage chip (nowrap, ellipsis, full slug on hover) and one-line detail (ellipsis, full text on hover). Times are relative ("4m ago") with exact timestamp on hover; rows are grouped under day headers (Today / Yesterday / date).
- `/detail` returns the run plus its last 200 audit events, each with a short `detail`, and `gateOpenedAt`.

## Live refresh

The board stays current by polling, because on KiroCrew 0.8.0-insider.1 app-published events never reach an app UI.

- The board polls `GET /changes` every 5 s while the page is visible and refetches `/projects` only when the board version differs.
- The board version changes when a run's state file, newest audit shard, active stage's docs dir or questions file, Stop-hook block record or `aidlc/` dir changes, or a run appears/disappears. The backend re-expands each active stage's `*question*.md` glob on every `/changes`.
- Polling of board, open drawer and Files panel pauses while the page is hidden and refreshes immediately on visibility or focus; the Cost tab refetches on activation; an "updated Ns ago" indicator shows freshness.
- The open drawer re-reads `/detail` as soon as the board's `/changes` poll sees the run's watch signature move (not only on its 8 s poll).
- When drawer and board copies of a run conflict, the copy carrying the board's watch signature, or the one received last, wins.

## Active-intent scoping

A folder has one drive slot, so only the card that is the folder's active intent drives it.

- The active intent comes from the engine's cursor `aidlc/spaces/<space>/intents/active-intent` (backend `isActiveIntent`).
- Conversation offers, tool approvals and drive panels (gate, decision, questions, compose, continue, stalled) render only on the active intent's card.
- A non-active card with its own open gate or decision shows "not the active intent" plus the `$aidlc intent <dir>` switch instead of answer buttons, and never reads the shared session.
- A completed card never shows conversation offers (history and Actions only).
- With no cursor, or a flat layout, the card drives as before (`ui/src/intentScope.ts`).

## Drive sessions and the stale-session guard

Driving uses Crew's sanctioned `openChat` and embedded chat; an app can never steer the host chat directly. The cockpit opens or reuses one embedded session per run folder, launched as the project agent.

- The cockpit creates its own slot (`POST /api/chat/slots {name, agent}`), binds the run dir (`POST /api/chat/slots/{slot}/project`), then sends the seed. AI-DLC's hooks are agent-scoped (`.kiro/agents/aidlc.json`) and need cwd = the run dir.
- Only a slot the cockpit just created (or adopted, history-less) is bound; a usable slot is never re-bound.
- Before every send (Actions, New run, Resume, Continue, gate/decision/question answers, conversation chips; also view/pop-out of a missing slot) the cockpit reads `GET /api/chat/slots` and paged `GET /api/sessions` to assess the slot (`ui/src/driveSession.ts`, one path for every send).
- Stale = agent differs from the run's agent, unbound, bound to another folder, backing-session agent differs, or missing while its old session still exists (or the session list is unreadable).
- A stale slot is never reused or overwritten: the backend rotates the folder to a new generation `<slot>-g<N>` (`POST /drive-slot/rotate`, compare-and-swap), persisted in `~/.kiro/crew/aidlc-cockpit/drive-slots.json`. The new slot is created agent-less, bound to the folder, then given the agent (`POST /api/chat/slots/{slot}/agent`), and re-read to verify agent, binding and Crew's `effective_agent` before the seed.
- A key with no history is adopted instead of rotated, so failed sends do not burn generations. Generation 0 is the old key, so existing healthy sessions keep working.
- A send carries `meta.sendId`; it is reported Sent only when that user row appears in `GET /api/chat/slots/{slot}` (or Queued when in the slot's queue), polled for up to 15 s; otherwise the error says why. Crew's error text is shown verbatim as "`<error>` (`<code>`, HTTP `<status>`)".
- The drive note says which session a send will use: reused, previous session stale (with reason) so a new one opens, or no session yet.
- `GET /drive-slot` returns the folder's current slot `{slot, generation, base, slots, realRoot, headless:{spawnId, live}}`.

## Drive observability

Every drive attempt is recorded and send results are made visible and durable.

- `ui/src/driveLog.ts` records each step (method, path, HTTP status, Crew error text and raw body, first 200 chars) and each decision (assess, rotated, create-refused, verify, send-dispatched, confirm), shipped to `POST /drive-log`.
- The log is appended to `~/.kiro/crew/aidlc-cockpit/drive-log.jsonl` (strings at most 200 chars, secret-looking keys dropped, rotates at 2 MB keeping one `.1`); `GET /drive-log?limit=` (1-500, default 50) `&projectRoot=` reads newest attempts, oldest first.
- A send's result on the card and Actions row is sticky (`ui/src/sticky.ts`, keyed by project root) across live refresh, panel close/reopen and remount until dismissed.
- `GET /build` returns the build id baked into the installed `ui/dist/index.mjs`; a tab whose baked id differs refuses to drive ("reload the page... Nothing was sent") and shows a banner.

## Gates

Gate handling offers the stage's real choices and sends them exactly.

- Approve / Request changes / Discuss, plus any stage-specific gate choice declared in the installed stage file (e.g. Reject Initiative), and question-by-question option buttons parsed from the gate's questions artifact.
- Choices are read from `<harness dir>/aidlc-common/stages/<phase>/<slug>.md` via `/artifact` (`ui/src/gateChoices.ts`), covering the known gate-line formats (`Approval gate: ...`, `Standard approval gate (...)`, `Standard 2-option approval (...)`, `Structured approval question with options: ...` inline or sub-bullets, a `question` fence with `header: Approval`).
- Gate buttons send the exact choice, never framed. A parenthetical note is shown as a description, never sent; a conditional choice says "only if ..."; a choice that ends the work asks to confirm first. Unreadable or undeclared falls back to Approve / Request Changes.
- The panel shows the reviewer verdict and findings first; Approve confirms when there are Major findings; "No review ran" is stated.
- Discuss / Open conversation / Pop-out are view-only.

## Questions, decisions and learnings

"Waiting on you" mirrors AI-DLC's own Stop-hook signals and lets the operator answer on the card.

- Signals: gate (`[?]`/`[R]`); open stage questions (`## Qn` with a blank `[Answer]:`); a logged decision (last `DECISION_RECORDED` for the stage after its latest `STAGE_STARTED`/`STAGE_AWAITING_APPROVAL`, not yet closed by `QUESTION_ANSWERED` / `SUMMARY_CONFIRMATION_RECORDED` / ...); an in-flight compose proposal (`aidlc/.aidlc-compose-pending`).
- Answer questions panel: radios vs checkboxes per question; Submit enabled only when every question is answered; sends the answers only. Answered questions collapse; Change sends `Revise Qn: was ... -> now ...` (locked at a gate).
- Decision replies use AI-DLC's format (exact label; `Qn: A, C`; multi-select `1, 3`; Other as text), framed as an answer: first line `Answer to "<logged question>":` then the body byte-identical (`ui/src/decisionReply.ts`). Gate buttons, conversation chips and free chat are not framed.
- When the pending decision is the answer-mode menu for a stage whose questions file is open, the decision panel and "Questions pending" merge; "Answer here on the card" sends the logged `Chat` label (framed) followed by the answers in one message. The card never writes the questions file.
- Guided questions recover option text and multi-select from the questions file.
- The learnings candidate chooser is inferred as multi-select: checkboxes, an exclusive "Keep no ... learning" sentinel, "Describe another ... learning" opens a text box (sent as `<label>: <text>`), at least one pick required, reply is the kept labels verbatim one per line (`ui/src/learnings.ts`). Follow-up and per-candidate Keep/Promote/Skip stay single-select.
- Candidate text comes from `GET /learnings` (AI-DLC's read-only `engine learnings surface`, 20 s timeout, falling back to parsing the stage's `memory.md`; cached by `memory.md` mtime+size). Generic labels show candidate N's summary and context; a diary written after the ask is flagged ("numbers may not line up").
- Answer sent, awaiting record: after a confirmed send to a pending decision, open gate or questions file, the ask shows "Answer sent at HH:MM - waiting for AI-DLC to record it" with options disabled (sticky across refresh), clearing when the ask leaves the card or a new ask replaces it; after 5 min it offers "open the conversation · Re-enable answers".
- Long-pending asks show "waiting N days".

## Conversation offers, Continue and stalled sessions

The cockpit surfaces asks AI-DLC never records and nudges idle runs.

- Offered in the conversation: the card reads the session's recent messages (`GET /api/chat/slots/{slot}?limit=12`) and shows pending options exactly as the chat does via the host SDK's `deriveFollowUpOptions` (an older host without it shows no panel). Hidden while the agent runs, once replied, or when it is the same ask as a pending logged decision or open gate.
- Continue: on Crew's interactive runtime AI-DLC's Stop-hook "continue" is dropped, so a run idles at stage boundaries; the card shows Continue when `.aidlc-stop-hook/block-count.json` is newer than the state file.
- Stalled-session signal ("No reply to the last message" + Continue) shows only when the session is idle with a non-assistant last row for over 2 min, the card is the active intent, the workflow is not complete, no headless run is live, and the drive slot is usable as-is (`ui/src/stall.ts`).

## Tool approvals

When the run's current drive slot is paused on a per-tool approval, the card handles it with Crew's own verbs.

- The card shows Approval (counted in Needs you and the nav badge, sorted first); the drawer shows "Waiting for tool approval - <tool>: <summary>".
- Verbs: Allow once (`approved`), Trust "<cmd>" (`trust_command`, pattern = Crew's `full_command`, only when `trust_command_grantable`), Trust read-only commands (`trust_reads`, only when `is_read_only`), Reject (`rejected`). Never `trust`, `yolo` or `trust_base`.
- A decision POSTs `/api/chat/slots/{slot}/approve {action, request_id[, pattern]}` then polls until Crew marks the row `resolved`; a sticky result and a drive-log entry (`kind: approval`) follow. Several pending are listed.
- Stale ids (404/409, stale trust proof 400) are refreshed and said; slots the app may not control, a missing `sessionApproval` grant (403), or coordinator/background approvals are explained with Open conversation.
- Only on the folder's active intent card (`ui/src/approvals.ts`).

## Start a new run

The New-run form creates a project folder, installs AI-DLC into it, and starts a run.

- Pick an AI-DLC source (Latest release, Latest main, Local repo, optional Pinned), each labelled with its measured version; the chosen source's own scopes fill the scope list.
- Inputs: vision, scope, target dir (browse via `/dirs`, OS-native picker via `/pick-dir`, or manual), optional input-file upload (`/upload`, base64, contained). `/ensure-dir` creates the target dir.
- The cockpit installs the chosen source through AI-DLC's own installer (`aidlc config`, default harness `kiro`), then either Start run (interactive Crew chat) or Start headless (unattended via the `aidlc-runner` agent).
- Seeds: `$aidlc --scope <scope> <vision>` for a folder with no intent; `$aidlc --new-intent --scope <scope> <vision>` for a folder that has one (decided from `GET /intents`; if unknown, `--new-intent`).
- Existing folder with the drive harness installed: install skipped. AI-DLC under another harness only: add-harness flow instead. A copied folder: install skipped, the note points at Adopt.
- Git bootstrap: for a folder not inside any git work tree, after install it runs `git init -b main`, `git add -A` and one commit `chore: install AI-DLC <version> (AIDLC Cockpit new run)` (as the user when `user.email` is configured, else as "AIDLC Cockpit <aidlc-cockpit@localhost>"). Existing repos are untouched; the result is shown on the form.
- v1 is not offered for new runs.

## Actions menu

The drawer's Actions menu is derived from the folder's own install via `GET /actions`, nothing hardcoded.

- Sources: `<harness dir>/skills/*/SKILL.md` frontmatter, `tools/data/scope-grid.json`, `tools/data/stage-graph.json`, `scopes/aidlc-<s>.md`.
- Groups: Start new work (every scope in the grid), Let AI-DLC plan it (`$aidlc-compose <task>`), Run one stage (`$aidlc --stage <x> --single`, grouped by phase, labelled "does not advance the workflow"), Reports (read-only: replay, session-cost, outcomes-pack), Knowledge (`$aidlc-knowledge [args]`), Other skills (e.g. `$aidlc-init`).
- Each item shows its SKILL.md description; the role lens puts that role's stages first. Available on finished and in-progress runs; on an in-progress run new work / compose warn and confirm ("creates a second, parallel intent").
- Every send is the exact command alone. Start new work and compose always open a fresh session; stage, report and knowledge actions reuse the current usable session.
- The panel names the active intent, lists the folder's intents when several, and warns when the card is not the active intent.
- No drive harness: the Add-harness flow instead.

## Start new work and the new-intent flow

New work in a folder that already has an intent creates a new intent rather than re-scoping the existing one.

- Start new work form (`ui/src/newWork.ts`): one "Describe the work" box plus a Scope picker (install's order; default `feature` if present). Shows the scope's description, depth and EXECUTE-stage count, previews the command, and uses scope-specific placeholders; text survives a scope switch.
- "Not sure which scope? -> Let AI-DLC plan it" carries the description into an empty compose box and focuses it; hidden when the install has no composer.
- A folder with an intent sends `--new-intent --scope <s>`; a folder with none keeps `--scope`.
- Let AI-DLC plan it with an intent: `$aidlc --new-intent --scope <starting plan> <task>` (default the widest scope in the grid, ties to lightest depth), then `$aidlc-compose <task>` in the fresh session.
- Step 2, begin in a fresh session: the card detects the new intent as not begun (active, not finished, only initialization stages done, in-progress stage dir empty) and shows "Not begun" + "Begin in a fresh session", which rotates to a fresh session and sends bare `$aidlc` (or `$aidlc-compose <task>`). Never in the session that created the intent; Resume is hidden on a not-begun card.
- Auto-begin (setting `autoBeginNewIntent`, default on): the card performs step 2 by itself exactly once (`claimBegin`) for intents this browser started (localStorage, 2 h TTL); the Actions panel says so and offers Cancel auto-begin.
- The open conversation on any card of the folder follows the begin to the fresh slot.
- The creating session is renamed via `PATCH /api/chat/slots/{slot}/title` to "Created <intent> - continued in a new session" (best-effort; a refusal is only recorded in the drive log as `kind: label-creator`).

## Autonomy and model governance

The operator controls tool-approval mode and model per run.

- Autonomy dial (Interactive / Trust / Autonomous) sets the run's real tool-approval mode via `POST /api/chat/mode`; requires `permissions.sessionApproval`, enabled from the dashboard (CLI-enable is refused). `yolo` is denied to apps.
- Model/effort governance via a role-to-agent map (`driveAgent` / `roleAgents`; agents pin model and effort), advisory `driveModel` / `driveEffort` seeded into prompts.
- Per-run model set live via `POST /api/chat/slots/{slot}/model` (the "Model (this run)" dropdown fed by `/api/models`) once the session exists.

## Headless runs and the one-runner guard

Runs can be driven unattended, with a guard so only one runner works a project at a time.

- Run headless spawns the bundled `aidlc-runner` agent via `ctx.spawn` (`POST /spawn`), auto-approved with a full read/write/shell tool surface, bounded by `spawnDailyCap` per day (default 10) and an explicit confirm. Needs `permissions.spawn` plus dashboard enable.
- While a headless run is live, the detail panel shows Steer (injects into its live turn), Stop and the runner's live output (from `GET /api/spawn/{id}`) instead of a competing chat session.
- Headless start is refused (before the confirm, and by `POST /spawn` with 409 `runner-busy` before the budget is spent) while the attended slot is running, paused on approval, has queued messages, or was active within `headlessQuietMinutes` (default 30), while another headless spawn is live, or while any intent of the folder waits on a human.
- While a headless spawn is live, every attended send and Action is refused with a "Stop headless run" link.
- `/run-guard` (GET/POST) performs the same check without spawning, returning blockers with codes `headless-live`, `attended-running`, `attended-approval`, `attended-queue`, `attended-recent`, `attended-recent-send`, `pending-human`.
- Liveness comes from the host's spawn done-probe; without one, only the card's `GET /api/spawn/{id}` poll decides.

## Tokenomics

The Cost tab shows spend per project, per intent, and across dimensions.

- Per-project and overall cost / credits / tokens via `/tokenomics`.
- Crew per-turn usage rows (`~/.kiro/crew/usage/tokens/*.jsonl`, always on) attributed per project via the deterministic slot, summed over every drive-slot generation of the folder.
- Cross-harness USD from the AI-DLC Platform `central.db` rollup, once run ledgers are folded; "Fold now" (`/fold`) re-runs the platform ledger bridge (from `platformRepo`) over discovered runs, idempotently.
- Cost per run (intent) on tile and drawer header for the active intent only (`ui/src/runCost.ts`): USD when available, else Kiro credits; folders with several intents also show a Folder total and the unattributed part. Attribution (`intent_costs` in `backend/app.py`) uses drive-log begin and `--new-intent` entries.
- Cost by team / by person via `~/.aidlc-platform/identity.json` (`teamByUser` > `teamByProject` > `defaultTeam`); re-fold after editing.
- Cost by stage / by model drill-downs from the platform ledger.

## Notifications

- Sidebar badge with the count of runs needing the operator.
- Toast when a run newly opens a gate.

## File browser and artifacts

- Contained artifact tree per run (`/tree`, bounded) with expand-all / collapse-all.
- Markdown artifact viewer reading one `.md` artifact (`/artifact`, scan-root contained).

## Safe install and harness management

All installs go through AI-DLC's ownership-aware installer; v2 never copies.

- Install and add-harness run `bun <dist>/<harness-dir>/tools/aidlc.ts config --harness <h> --from <dist>/<h> --project-dir <dir> --json` with cwd = the project: `--dry-run` first, then apply (`--yes --plan-token <token>`) only when the plan has 0 conflicts. Never `--force`.
- Harness detection per harness dir: stamp `<dir>/tools/data/aidlc-stamp.json` and ownership record `<dir>/tools/data/aidlc-manifest.json`; classified `aidlc-config`, `unowned-copy` or `unknown`; `needsHarness` when the drive harness is missing.
- Add harness (`/harness/plan`, `/harness/add`): plan, plain-language summary, confirm, add. Refused on conflicts (except the cli.json case), on `unowned-copy` or `unknown` siblings, on siblings predating shared onboarding, and on Kiro CLI + Kiro IDE together.
- Adopt a hand-copied install: dry-run only with a source at the copy's own version; outcomes include `needs-matching-release` (with "Prepare verified release v<v>"), `no-matching-release`, `release-check-failed`, `version-mismatch`. `unknown` is not adoptable.
- Upgrade to <version>: a separate labelled action; reports `fromVersion`, `distVersion`, counts, and `midRun` / `activeWorkflows` / `midRunWarning`. A mid-run upgrade needs an explicit tick and `acknowledgeMidRun:true` (else 409). AI-DLC's own refusal while workflows are active is surfaced as `workflow-active`.
- Crew's `.kiro/settings/cli.json`: when it is the only conflict and doesn't name `aidlc`, `resolveCrewCliJson` backs it up to `~/.kiro/crew/aidlc-cockpit/backups/<ts>-<slug>-cli.json`, re-plans, applies, then merges back Crew's `chat.modelDefaults` for models AI-DLC doesn't set; restored if the apply fails.
- UI: a card lacking the drive harness shows "+ <Kiro CLI> harness"; the detail panel lists installed harnesses (version + ownership).

## AI-DLC sources

`/distributions` lists New-run sources with measured labels, status (ready, needs-prepare, preparing, checking, unconfigured, error), prepare progress and shipped scopes; `/sources/prepare` starts background preparation.

- Latest release (default): newest GitHub release of `releaseRepo` (optionally including previews via `includePreviews`), resolved from the releases API (cached 15 min). Prepare downloads the copy runtime archive, `.sha256`, `version.json` and `aidlc-release.intoto.jsonl`, checks the checksum and `version.json`, and verifies the attestation with `gh attestation verify`; a failure keeps nothing. Installs via `config --download` when the installer supports it, else `--from` the verified runtime. Offline uses the newest already-prepared release.
- Latest main: a cockpit-managed clean checkout at `~/.kiro/crew/aidlc-cockpit/sources/main` (shallow clone of `mainRepoUrl`; prepare = fetch, reset, clean, `bun install --frozen-lockfile`, `bun scripts/package.ts`), labelled as unreleased.
- Local repo (`localRepo`): a picked aidlc-workflows checkout (must have `scripts/package.ts` and `core/tools/aidlc-version.ts`), labelled with name, version, branch and clean/dirty. Build is explicit and writes into that repo; later edits mark it "needs build".
- Pinned (optional): config `distributions: [{id, label, repo}]` uses the repo's committed `dist/<h>` as-is; v1 entries ignored.
- Heavy work runs in a background thread with timeouts; Start stays disabled until the chosen source is ready. Add harness uses the first ready source (release first).

## Role lens and capabilities panel

- Role lens (All / BA-PM / Developer / QA / System-Infra / Architect) filters each run's stages to a persona; selection persists as `defaultRole`.
- Capabilities / parity panel: an explicit implemented / degraded / planned / deliberately-absent-with-reason contract.

## Configuration and settings

Config persists at `~/.kiro/crew/aidlc-cockpit/config.json` (survives reinstall); precedence env override > config file > shipped defaults. Read/patched via `/settings`.

- Keys: `scanRoots`, `maxDepth`, `excludeDirs`, `defaultRole`, `driveAgent` / `roleAgents`, `driveModel` / `driveEffort`, `scopes` (overrides `/scopes` catalog), `platformRepo`, `spawnDailyCap`, `headlessQuietMinutes`, `aidlcHarness` (default `kiro`), `includePreviews`, `autoBeginNewIntent`, `localRepo`, `releaseRepo` / `mainRepoUrl` (default `awslabs/aidlc-workflows`), `distributions`.

## Installation and distribution

- Direct install: `kirocrew app install <path>`, trust the app alone via `agent.apps_trusted`, then `kirocrew app enable aidlc-cockpit`; opened from the dashboard sidebar. Trusting it alone keeps `agent.apps_allow_third_party` off.
- Registry install: the repo is its own Kiro Crew federated registry (`app-registry.json`); teammates add the registry, refresh, install from the App Store, then trust and enable. The registry `repo` URL must be byte-identical to the app entry's `gitUrl` (same-repo carve-out for private GitLab with the operator's SSH credentials).
- The committed `ui/dist/index.mjs` means no build at install time. After every reinstall the Crew tab must be reloaded.
- App icon: `assets/icon.png` / `assets/icon-dark.png` (512x512 opaque) and `ui/sidebar-icon.svg`, all rendered from `assets/icon.svg` by `scripts/render_icon.py` (`--check` drift guard).

## Restart safety

`scripts/safe_restart.py` decides whether `kirocrew restart` is safe, since a restart interrupts every running turn and sub-agent in the gateway.

- Checks every session in `GET /api/sessions` (paged, fail-closed on inconsistencies) plus every live slot in `GET /api/chat/slots`; options `--cockpit-only`, `--slot <slot>`, `--quiet-minutes` (default 5), `--restart` (restarts only if all SAFE).
- A slot is SAFE only if its live flags (`running`, `stopping`, `orchestrating`, `pending_approval`, `subagents_running`) are false, `queue_depth` is 0, and its history is empty-idle or ends in an assistant message or settled stop card with nothing newer than the quiet window.
- Prints one verdict and reason per slot; exit 0 all safe, 1 unsafe, 2 could not check. Env `KIROCREW_GATEWAY` (default `http://localhost:5476`), `KIROCREW_TOKEN`.

## Quality gate

- `./verify.sh` runs backend unittest, UI typecheck, eslint, vitest and build; it must be green. CI (`.gitlab-ci.yml`) blocks red MRs and main once a runner is attached.
- Rule for org distribution: every change and feature ships with unit and integration tests.
- Backend tests use stdlib `unittest` with env seams (`AIDLC_COCKPIT_ROOTS`, `AIDLC_PLATFORM_DB`, `KIROCREW_HOME`) against temp dirs; frontend tests use vitest + jsdom against a recording SDK mock.

## Environment and constraints

- Runs as a Kiro Crew App-Kit app on a Crew gateway (verified on Crew `kas`, KiroCrew 0.8.0-insider.1). UI: React 18 + Vite SPA using the host-provided `@kirocrew/app-sdk` (`useAppApi`, `useChatLauncher`, `ChatEmbed`, `useNavBadge`, `useNotify`, `useAppEvents`). Backend: in-gateway Python hooks, stdlib only (`backend/app.py` handlers, `backend/routes.py` Crew routes), mounted at `/api/apps/aidlc-cockpit/`.
- The backend runs inside the Crew gateway process with full filesystem access, unsandboxed with gateway privileges, so it requires trust. It reads run state/artifacts, aggregates usage, writes uploaded files and pops the OS-native folder dialog.
- Uses gateway endpoints `/api/status`, `/api/sessions`, `/api/usage`, `/api/chat`, `/api/chat/slots`, declared in `app.json` `permissions.api`.
- Targets AI-DLC v2 (measured against 2.10.0 and 2.8.2 installs); depends on AI-DLC's engine, installer, hooks, audit and state files.
- Backend `.py` changes need `kirocrew restart` (only when no agent turn is in flight); frontend-only changes need reinstall plus tab reload.
- App-owned data under `~/.kiro/crew/aidlc-cockpit/`: `config.json`, `drive-slots.json`, `drive-log.jsonl`, `backups/`, `sources/`; plus `discover-cache.json`.
- Known limits stated by the product:
  - System folder picker is local-gateway only (macOS `osascript`, Linux `zenity`); on a remote/headless gateway it returns "unsupported".
  - No chat-attachment API: New-run input files are written into the target dir and referenced by absolute path in the seed.
  - Cannot steer an existing host chat (403 by design); drive always uses a seeded session.
  - `openChat` has no model param, so role-to-agent pinning and the advisory seed choose a model before the session starts.
  - Kiro backend bills in credits (USD/tokens show 0 for kiro-cli turns); Claude/Bedrock turns fill USD and tokens.
  - Latest release / Latest main need network; without `gh` the attestation is reported "unavailable" and only the checksum binds it.
  - Installing needs `bun` on the gateway host (`PATH`, then `~/.bun/bin/bun`); without it a v2 install is refused, never copied.
  - Several intents in one folder share one session; per-intent cost attribution does not see an `$aidlc intent <dir>` switch inside one session.
  - App-published events never reach an app UI on KiroCrew 0.8.0-insider.1, hence polling.
  - Full-autonomous cannot be forced by an app (`yolo` denied).
  - The app adds a surface, never intervenes in other apps' surfaces, and makes no forward-compatibility promise on app seams.
