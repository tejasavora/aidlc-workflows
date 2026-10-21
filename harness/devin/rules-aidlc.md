---
description: AI-DLC standing practices for this workspace
trigger: always_on
---

<!--
  .devin/rules/aidlc.md — the always-on AIDLC method pointer (a READ
  instruction, not a copy). The AI-DLC method is authored ONCE at the
  workspace root under aidlc/spaces/<space>/memory/ — the single hand-editable
  source of truth, identical on every harness.

  Devin rules do not expand @-import lines (measured: `devin rules show`
  prints the literal @-line), so this rule names the method files and the
  agent reads them. `.devin/rules/*.md` with `trigger: always_on` loads on
  Devin CLI and Devin Local (measured with `devin rules list`, which reports it
  as "[Devin] always-on"; `devin rules paths` omits the directory, a reporting
  gap only). The paths name aidlc/active-memory/, AI-DLC's git-ignored copy
  of the ACTIVE space's memory files, which the engine writes at session
  start, on a space switch, and with each step whose rules it sends; so this
  rule file is the same for every teammate and never changes after install.
  AIDLC's own stage resolver reads aidlc/spaces/<space>/memory/ directly, so
  stage correctness does not depend on this file.

  Edit the METHOD at aidlc/spaces/<space>/memory/*, never here and never in
  the copy.
-->

This workspace uses the AI-DLC method. Its standing practices are the layered
files listed below (org -> team -> project; strict-additive). Read them before
acting on AIDLC work, and honour them in casual chat that touches process,
practices, or workflow questions:

- aidlc/active-memory/org.md
- aidlc/active-memory/team.md
- aidlc/active-memory/project.md

When a workflow is in a phase, also read that phase's practices:

- aidlc/active-memory/phases/ideation.md
- aidlc/active-memory/phases/inception.md
- aidlc/active-memory/phases/construction.md
- aidlc/active-memory/phases/operation.md
