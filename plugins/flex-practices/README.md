# flex-practices - practices memory without duplicates, with supersede and remove

An AI-DLC plugin that adds rule ids, supersede, remove and a rule history to practices. `practices-promote` only appends; this
plugin adds stable rule ids, near-duplicate handling, supersede and remove with
a typed-line approval, a rule history outside `memory/`, `MEMORY_EDIT` audit
notes, and a practices lint. It edits no core file.

## Command

`aidlc flex-practices <subcommand>` (`bun <harness-dir>/tools/aidlc.ts flex-practices ...` on a copy install).

| Subcommand | What it does |
|---|---|
| `ids` | List the rules under project.md `## Mandated` and `## Forbidden` with id, affirmed date and text (`--json` available). |
| `check --draft <file>` | Preview a `discovered-rules.md` draft: new, held (exact or near-duplicate, naming the held rule), restores a retired rule, and each `supersedes:` target with the line to type. Writes only the challenge records for affirmed `supersedes:` targets (under `aidlc/.aidlc-sessions/`). |
| `dedupe` | Collapse rules that share a key under one heading. `keep_earliest`: keep the earliest-affirmed copy. `ask_at_gate`: print the wordings and exit 2 without writing; re-run with `--choose <id>=<n>`. Each removed copy goes to the rule history and gets a note. |
| `supersede --old <id> --new <id> --reason <text> --typed-line <line> [--draft <file> \| --since <iso>]` | Retire a rule that a held rule replaces. |
| `remove --rule <id> --reason <text> --typed-line <line> [--draft <file> \| --since <iso>]` | Retire a rule with no replacement. |
| `challenge --rule <id>` or `--old <id> --new <id>` | Issue the line a person must type to retire an affirmed rule (`check` issues it for each affirmed `supersedes:` target). |
| `lint` | Four read-only checks, also shipped as the doctor check. Prints `legacy:` warnings that do not fail. |

Exit codes: 0 done, 1 refused or failed, 2 a wording choice is needed, 64 usage.

`check` also prints, for each affirmed rule a draft supersedes, the exact line the person must type (`supersede M-abc123 with M-def456`). Under `ask_at_gate` it prints both wordings of a near-duplicate before promotion. `--space` and `aidlc/active-space` must be `[A-Za-z0-9._-]+`, not `.` or `..`, and resolve under `aidlc/spaces` (a symlinked space directory is refused).

### Rule identity

`ruleKey(text)` strips the list marker and a terminal run of `(affirmed YYYY-MM-DD)` stamps (as the engine's `practicesRulesToAdd` does; a stamp inside the text is part of the rule), then trims, collapses inner whitespace, drops one final full stop and lower-cases. The id is `M` (Mandated) or `F` (Forbidden), a dash, and the first 6 hex characters of sha256 of the key (`M-3fa9c1`).

Deviations from the engine, which compares text exactly apart from the stamps: the plugin removes zero-width characters (U+200B, U+200C, U+200D, U+2060, U+FEFF), treats a no-break space and other whitespace runs as one space, ignores case and drops one final full stop (`...` becomes `..`, `e.g.` becomes `e.g`). So a rule the engine would add again (a no-break-space or case variant) is held here as a near-duplicate. Only live lines are rules: HTML comment bodies, fenced code, indented lines and sub-bullets are skipped, and a `##` inside a fence does not end a section.

### Supersede and remove

Refused: no `--reason`, an unknown id, an id that is in the history and no longer in project.md (a retired rule that was added again can be retired again), an id held more than once (run `dedupe`), two different rules sharing one id (reported as an id collision; dedupe does not help, reword one), a replacing id not in project.md, and an affirmed rule without a valid, person-typed line. An unaffirmed rule needs no typed line and is still recorded.

**The typed line (T3).** For an affirmed rule `--typed-line` must be, after trimming, collapsing spaces and case-folding, exactly the challenge line and nothing else: `retire M-abc123 in space default` for `remove`, `supersede M-abc123 with M-def456 in space default` for `supersede` (the space is part of the line). A bare "approve", "yes retire it" or a negation ("do not retire M-abc123") is refused. It must also be proven as typed by a person:

1. A challenge for that line was issued (by `check` or `challenge`; a challenge record sits under `aidlc/.aidlc-sessions/flex-practices/challenges/`), is under 24 h old, and is unused. It is deleted when the command succeeds, so the same turn cannot be replayed. `--draft` (the file's modification time) and `--since` can only narrow the window after the issue time, never widen it.
2. The command runs an `engine audit` read first, which makes the engine settle pending host turns (`/loop` ticks, scheduled tasks, peer messages are first written as a person's turn and taken back later), and refuses while any `aidlc/.aidlc-sessions/claude-turns` marker is still pending.
3. The audit holds a `HUMAN_TURN` row (`Origin: person`, `Source: typed`) after the challenge, at least 120 s old (the engine's settle rule: a younger turn is refused, wait and run again), with no `HOST_TURN` naming its `Message Id`, whose stored message (`aidlc/.aidlc-sessions/messages/<id>.json`, source `prompt`) is exactly the challenge line and nothing else (case and spacing free), at most 500 characters, not cut and with no whole-text `<id>.txt` beside it.
4. The plugin reads the Claude Code transcript row of that turn itself (the chat's `aidlc/.aidlc-sessions/<session>.transcript` pointer, or the folder Claude Code derives from the project path (tried under the logical path and its realpath, trailing slash stripped; a path of about 200 characters or more, which Claude Code may hash, is refused rather than guessed); either way the file must be named `<session>.jsonl` and, after realpath, sit under `$CLAUDE_CONFIG_DIR/projects`, default `~/.claude/projects`; nothing is searched for), because the engine's settle compares a cut copy of a long message and misses a scheduled one. Every user row with that text near the message time must be a typed human row, by allowlist: `origin.kind` human with `promptSource` typed; or, for a message typed while the agent was busy, `promptSource` queued on a `user` row with both `origin.kind` and `turnOrigin` human (no `humanTurn` key is needed there), or on a `queued_command` attachment row with `origin.kind` human and the `humanTurn` key. Everything else refuses: peer, coordinator, auto-continuation, task-notification, scheduled, system, sdk, a bare `turnOrigin: human` (a compaction summary has it, with no origin and no promptSource), a row with no marks, and a missing transcript.
5. A `Message Id` that already approved a retirement in any space cannot approve again. Single use is read from the project-wide store `aidlc/.aidlc-sessions/flex-practices/used-messages.txt` and from the structured `**Proof Message Id**` field of `MEMORY_EDIT` notes, never from the free text of `Approved By`.

A picker label, a host or peer turn, or a line only the agent wrote has no such row and is refused. The note records the line's sha256 and the matched `HUMAN_TURN` timestamp and Message Id in `Approved By`; the message store keeps about a day of records.

**Requirements.** A typed line can only be proven on an engine whose `HUMAN_TURN` rows carry `Origin`, `Source` and `Message Id` and that settles host turns: AI-DLC 2.11.4 or later. Only Claude Code transcripts are read, so on other hosts the command fails closed too. On older engines (rows without those fields) the command fails closed: it refuses every affirmed retirement and its message names the missing fields and the minimum version. The doctor row "practices T3 typed line provable" reports whether this install can. The engine itself calls `HUMAN_TURN` "chronological presence evidence, not authenticated decision" evidence: this check proves a person-typed turn was recorded, not who the person is.

**Note fields.** `--reason`, `--approved-by` and ids may not hold a real CR, LF, U+0085, U+2028 or U+2029, or a backslash followed by `n` (the engine turns that into a newline). Rule text read from project.md is escaped instead: a backslash becomes `\u005c` and line-break characters become `\uXXXX`, in the note and in the history.

**Order of writes, under a lock.** The whole read, compute and write holds `aidlc/.aidlc-sessions/flex-practices/<space>.lock` (written to a private file and linked into place, so it is never visible empty; an empty one younger than 5 s counts as held) (created exclusively; a lock whose process is gone, or older than 10 minutes, is taken over; a live holder is waited for up to 20 s, `FLEX_PRACTICES_LOCK_WAIT_MS`). A journal `aidlc/.aidlc-sessions/flex-practices/<space>.journal.json` stands from before the first write until the last step. Then: the rule history, then a check that project.md still hashes as it did when read (if not, nothing is written to it and the history is rolled back), then project.md, then the notes through `engine audit append-raw` (the command is printed). On failure both files are put back and the message says which were; notes already recorded cannot be removed (the audit is append-only) and are named as orphans. A crash leaves the journal: later writes refuse until it is checked and deleted, and `lint` reports it, a history entry with no Corrections pointer (history written, project.md not) and a pointer with no history entry or no note. The lock, journal and challenges live under `aidlc/.aidlc-sessions/`, which an install git-ignores. Every path from the space directory down to project.md, memory/, rule-history/ and its file, and the runtime folder, is checked with lstat and refused if any component is a symlink. The history entry is `S<n>` in `aidlc/spaces/<space>/rule-history/project-rules-superseded.md`; `## Corrections` gets `- <old id> superseded by <new id> on <date> (S<n>), see rule-history/project-rules-superseded.md`.

The note heading is `MEMORY_EDIT project.md <action> <rule-id>`, body fields Action, Rule, Replaced By, Reason, Approved By, History Entry. The `Decision ref` in the history is the time the command computed the change, a second or so before the note's own timestamp.

**Known race.** The engine's `practices-promote` writes project.md with no lock and no rename. A promotion that read project.md before a retirement and wrote after it can bring the retired rule back (and drop the pointer). Lint then reports the history entry as having no Corrections pointer, naming this as the probable cause; fix it by re-running `supersede` or `remove` with a new challenge. Do not run a promotion and a retirement at the same time.

### Trust level

This is a level 1 control: it keeps an agent from retiring an affirmed rule on a bare approval, a host turn, a scheduled or peer turn, or a line it wrote itself. It does not defend against the same operating-system user forging evidence: that user can edit the audit, the message store, the Claude transcript, the used-message store and the challenge records directly, or run `engine audit append-raw`. Each check stops one thing: the exact challenge line (negation, extra words and wrong ids), the challenge record (replay of an older turn and a stale line), the settle and 120 s rule (a host turn recorded first as a person's), the transcript allowlist (host, scheduled, compaction and unmarked rows), the length and cut rule (a long scheduled turn that the engine's settle misses), single use (the same turn approving twice), the lock, journal and hash check (torn and concurrent writes) and the symlink checks (writes through a link). The engine calls `HUMAN_TURN` "chronological presence evidence, not authenticated decision": nothing here authenticates who the person is.

### Lint

1. `duplicate-keys` - no two rules under one heading share a key.
2. `inline-supersede-markers` - no rule line under Mandated or Forbidden, in any memory file, carries `SUPERSEDED` or `(replaced by`. Corrections prose, sub-bullets, code and comments are not checked.
3. `history-pointers` - every Corrections pointer with `(S<n>)` resolves to a history entry; every entry this plugin wrote has a Corrections pointer (superseded or removed) and a `MEMORY_EDIT` note matched by its heading (`MEMORY_EDIT project.md <action> <rule-id>`), the timestamp line right under it and its `History Entry` line; no journal is left. Rule 3 proves a `MEMORY_EDIT` note exists with that heading, not that this plugin wrote it: `append-raw` is open to anyone who can run the engine. A hand-written pointer (no `(S<n>)`) or history entry (not the plugin's format) is a `legacy` warning, not a failure.
4. `rule-history-not-imported` - no file under `memory/` (any type, any depth, case-insensitive; symlinks are not followed but one naming rule-history is a finding) holds a `rule-history` or `project-rules-superseded` token, except the exact pointer line above in `## Corrections`; a plain Corrections bullet that mentions it without any import form is a `legacy` warning. `aidlc/active-memory/` (the rendered rule layers) is scanned the same way. Loader data under `<harness>/tools/data`, `CLAUDE.md`, `AGENTS.md`, `<harness>/CLAUDE.md`, `<harness>/AGENTS.md`, `<harness>/{rules,knowledge,steering}/`, `.kiro/steering/`, `.kiro/knowledge/`, `.cursor/rules/` and `.codex/rules/` are scanned for links, `@` imports, `#[[file:...]]` steering references, include directives and load instructions that name it. rule-history under `memory/` fails.

## Setting `practices.near_duplicate`

The plugin mechanism has no per-plugin settings store (it ships rules and a rules level only), so the setting is read from `aidlc/spaces/<space>/flex-practices.json`:

```json
{ "practices": { "near_duplicate": "keep_earliest" } }
```

Values: `keep_earliest` (default; also used when the file is absent, unreadable or holds another value, with a note) or `ask_at_gate`.

## Stage contribution

`contributions/inception/practices-discovery.md` adds two short steps: show rule ids, `supersedes:` lines and the exact line to type at the gate (after Step 5), and, only once the person has typed that line, run `supersede`, then `dedupe` and `lint` after promotion (after Step 7).

## Environment

The tool reads `AIDLC_PROJECT_DIR`, `AIDLC_HARNESS_DIR`, `CLAUDE_CONFIG_DIR` (where Claude Code keeps its transcripts) and `FLEX_PRACTICES_LOCK_WAIT_MS` (how long to wait for the lock). It reads no other switch from the environment: the clock, the audit engine command and the failure, crash and foreign-edit steps used by the tests are injected only through the exported `runCli(args, {now, engine, failAt, crashAt, touchAt})` (the tests call it through `tests/run-cli.ts`); the shipped entry point passes none.

## Tests

`bun test plugins/flex-practices/tests/plugin.test.ts`; the integration tier discovers it. Content check: `bun core/tools/aidlc-plugin-validate.ts plugins/flex-practices`.
