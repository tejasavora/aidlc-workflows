---
target: refined-mockups
plugin: v0-prototype
adds:
  consumes:
    - artifact: v0-prototype-prototype
      required: false
    - artifact: v0-prototype-findings
      required: false
fragments:
  - anchor: after-step:1
    order: 100
---

## fragment: after-step:1

### Step 1b (v0-prototype): Start From the Clickable Prototype

When `<record>/ideation/v0-prototype-clickable/v0-prototype-prototype.md` exists:

- Use the prototype (its chat link and screen list) as the reference the refined
  mockups improve on, not a blank page.
- For every `Change` or `Add` finding in `v0-prototype-findings.md`, show in the
  refined mockups how it is resolved, or mark it deferred with the reason.
