---
target: requirements-analysis
plugin: v0-prototype
adds:
  consumes:
    - artifact: v0-prototype-findings
      required: false
    - artifact: v0-prototype-prototype
      required: false
fragments:
  - anchor: after-step:1
    order: 100
---

## fragment: after-step:1

### Step 1b (v0-prototype): Read the Prototype Findings

When `<record>/ideation/v0-prototype-clickable/v0-prototype-findings.md` exists:

- Read every finding and decision the product owner recorded, and the prototype
  record (`v0-prototype-prototype.md`) for the chat link and the screens built.
- Treat each `Change` or `Add` finding as a requirement candidate, and each
  `Keep` finding as confirmation of the behaviour shown. A finding that leaves a
  rule open becomes a clarifying question in Step 6, not an assumed answer.
- Keep the finding IDs (P1, P2, ...) next to the requirements they produce, so
  every finding can be traced to a requirement, a question, or an explicit
  "out of scope" with the reason.
- Never add findings the product owner did not record.
