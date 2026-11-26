---
target: practices-discovery
plugin: flex-practices
fragments:
  - anchor: after-step:5
    order: 100
  - anchor: after-step:7
    order: 100
---

## fragment: after-step:5

### Step 5b (flex-practices): Rule ids and supersedes

Run `{{INVOKE}} flex-practices ids` and `{{INVOKE}} flex-practices check --draft <record>/inception/practices-discovery/discovered-rules.md`. Show each rule's id at the gate. When a drafted rule replaces a rule already in `project.md`, add an indented `supersedes: <id>[, <id>...]` line under it, and name each rule it retires (id, text, affirmed date) at the gate. For each retired rule that was affirmed before, print the exact line `check` gives under "the person must type exactly" (for example `supersede M-abc123 with M-def456`) and ask the person to type that line in chat. `check` records the challenge (use `{{INVOKE}} flex-practices challenge --rule <id>` for a plain removal); only a line typed after the challenge was issued counts, once. A bare Approve does not retire an affirmed rule, and a line you write yourself does not count. Flag a draft rule the check reports as restoring a retired rule; do not re-add it silently. Under `ask_at_gate`, show both wordings that `check` prints for a near-duplicate and take the person's pick.

## fragment: after-step:7

### Step 7b (flex-practices): Apply supersedes

After promotion succeeds, for each `supersedes:` line the person approved: Do not run supersede or remove until the person has typed the exact line `check` printed, and it is in the chat as their own turn. Then run `{{INVOKE}} flex-practices supersede --old <id> --new <id> --reason "<why>" --typed-line "<the line, copied exactly as the person typed it>" --draft <record>/inception/practices-discovery/discovered-rules.md`. The command finds the person's turn in the audit and refuses when none matches (a host turn, a peer turn or your own text); it also refuses a turn younger than 120 s (so host turns can be settled): wait and run it again. When it refuses for any other reason, ask the person to type the line, and do not retry with a different line. A rule never affirmed needs no typed line. Reason and approver names must be one plain line. Then run `{{INVOKE}} flex-practices dedupe` and `{{INVOKE}} flex-practices lint`.
