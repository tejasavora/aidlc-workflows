---
slug: v0-prototype-clickable
name: Clickable Prototype (v0)
plugin: v0-prototype
phase: ideation
execution: CONDITIONAL
condition: Execute when user-facing UI is part of the initiative and Rough Mockups produced wireframes and a user flow. Skip for API-only, non-UI, or infrastructure-only initiatives.
lead_agent: aidlc-design-agent
support_agents:
  - aidlc-product-agent
mode: inline
summary_confirmation: required
produces:
  - v0-prototype-questions
  - v0-prototype-prototype
  - v0-prototype-findings
consumes:
  - artifact: wireframes
    required: true
  - artifact: user-flow
    required: true
  - artifact: intent-statement
    required: false
  - artifact: scope-document
    required: false
requires_stage:
  - rough-mockups
sensors:
  - required-sections
  - upstream-coverage
scopes:
  - enterprise
  - feature
  - mvp
inputs: Wireframes and user flow from Rough Mockups, the product owner's Figma frame links, intent statement and scope
outputs: v0-prototype-questions.md, v0-prototype-prototype.md, v0-prototype-findings.md (under this stage's record dir, engine-resolved)
---

# Clickable Prototype (v0)

MANDATORY: Follow stage-protocol.md for approval gates, question format, and completion messages.

This stage turns the product owner's Figma screens into a working, clickable
prototype in v0 (Vercel), so the product owner can try the flows before
Requirements Analysis. The prototype is a deliverable of this stage, next to the
documents. The product owner's click-through findings are the stage's real
output: Requirements Analysis and Refined Mockups read them.

v0 is a third-party service. Every call to it is made only after the person
says yes, in a private chat, through the v0 MCP tools of this session.

## Steps

### Step 1: Load Prior Context

- Read the wireframes and the user flow from `<record>/ideation/rough-mockups/`.
- Read the intent statement and scope when present (`<record>/ideation/intent-capture/`, `<record>/ideation/scope-definition/`).
- List the screens and the flows the wireframes and user flow describe. This
  list is what the prototype must cover.

### Step 2: Generate Clarifying Questions

Create `<record>/ideation/v0-prototype-clickable/v0-prototype-questions.md` with questions:

- The Figma frame link for each screen (one link per frame, or the file link
  plus the frame names). Map each link to a screen from Step 1 and list the
  screens that have no frame.
- Which flows must click through end to end (propose the flows from Step 1;
  the person keeps, drops, or adds).
- Which states must be reachable (empty, error, validation, no permission,
  loading, and so on), as listed in the wireframes.
- An existing v0 chat to continue, if any (its chat link or id), or a new chat.
- Who clicks through the prototype and writes the findings (the product owner by name).
- Whether anything in the screens or the request must not be sent to v0
  (a third-party service). Default: made-up data only.

Follow stage-protocol.md question flow.

### Step 3: Check the v0 Connection

- Confirm this session has the v0 MCP tools (`chats_createAsync`, `messages_sendAsync`,
  `messages_list`, `chats_getUrl`, `chats_getPreview`). If they are missing, or
  only an `authenticate` tool is offered (the sign-in expired), stop and tell the
  person how to connect: `claude mcp add --transport http v0 https://v0.app/api/mcp`
  if it is not configured, then `/mcp`, sign in, and pick the v0 team. Never ask
  for or store a v0 API key.
- v0 reads Figma links through the Figma connection of the signed-in v0 account.
  Tell the person that account must be able to open the Figma file.

### Step 4: Ask Before Calling v0

Show the person, in one message, exactly what will be sent:

- the frames (links) and the screen each one stands for,
- the flows and states to make clickable,
- the rules to build in (validation messages, who sees what),
- model `v0-pro`, privacy `private`, new chat or the existing chat.

Say that the call spends v0 credits. Call v0 only after an explicit yes. A
change request means: adjust and ask again.

### Step 5: Build the Prototype in v0

- New chat: call `chats_createAsync` with `privacy: "private"`,
  `modelConfiguration.modelId: "v0-pro"`, a title from the intent, and the
  message below. Existing chat: call `messages_sendAsync` on that chat with the
  same message. Use the async calls: a many-screen build runs for minutes and a
  blocking call can time out. Then poll `chats_getPreview` (about every 30
  seconds) until it returns a preview, and read the last assistant message with
  `messages_list` for what v0 reports it built. Always read the NEWEST
  assistant message (`messages_list` with a small limit), never a message id
  saved earlier: a later turn (for example after the person clicks Continue in
  v0) supersedes it. v0 responses run to 150 KB or more, so extract only
  `updatedAt`, `finishReason`, the final text and `usage.creditsCost.total`.
  Report credits as the sum over every assistant turn of this build.
- While polling, check the last assistant message with `messages_list`. When
  it stopped to ask for a permission (for example to use its Figma tool) or a
  question (`finishReason` `tool-calls` with no further progress), tell the
  person exactly what v0 asks. They approve it in the v0 chat, or say yes here
  and you pass that answer with `messages_resolveAsync`. Never approve on the
  person's behalf.
- Message: the frame links with their screen names; "Recreate these screens as
  one clickable app. Every flow below must click through end to end." followed
  by the flows; the states, each reachable from the app (add a small state
  switcher when a state cannot be reached by clicking); the rules; "Use only
  made-up data. No sign-in to real services."
- Call `chats_getUrl` and record the chat link it returns. Never build a chat link by hand.
- Optionally call `chats_getPreview`. Its link expires (about 4 hours), so record it as temporary.
- Do not publish or deploy, do not create a Vercel project, and do not change the chat's privacy.

### Step 6: Write the Prototype Record

Create `<record>/ideation/v0-prototype-clickable/v0-prototype-prototype.md`:

- **Prototype**: chat link, model, date, new or continued chat, credits the call reported.
- **Screens**: each screen, its Figma frame link, and whether v0 built it.
- **Flows**: each flow requested and how to click through it.
- **States**: each state and how to reach it.
- **Known gaps**: anything v0 reported it could not build, and screens with no frame.

### Step 7: Prepare the Findings for the Product Owner

Create `<record>/ideation/v0-prototype-clickable/v0-prototype-findings.md` with:

- **How to review**: open the chat link, click through each flow, write one row per finding.
- **Findings**: a table with columns `ID` (P1, P2, ...), `Screen or flow`, `What I did`,
  `What I expected`, `What happened`, `Keep / Change / Add`, `Severity`.
- **Decisions**: choices the product owner made while clicking (for example a
  rule they settled).

Ask the product owner to click through and fill in the findings, or to paste
them in the chat. Write pasted findings in the product owner's own words. Never
invent, rephrase into new meaning, or pre-fill a finding.

### Step 8: Collect the Findings

Wait until the findings table has at least one row from the product owner, or
the product owner says there are no findings (record that sentence and the name).
A request to change the prototype goes back to Step 4 with the change; the
earlier findings stay.

### Step 9: Completion Handoff

Run `bun {{HARNESS_DIR}}/tools/aidlc-orchestrate.ts report --stage v0-prototype-clickable --result awaiting-approval`.
That `report` call owns every lifecycle transition and advancement; never perform one in prose, and never narrate this bookkeeping to the user.

### Step 10: Present Completion & Request Approval

Completion emoji: :point_up_2:
Review path: `<record>/ideation/v0-prototype-clickable/`
Summary: the chat link, the screens and flows built, the number of findings by
`Keep / Change / Add`, and that Requirements Analysis will read the findings.
Standard approval gate (Approve / Request Changes).

## Sensors

This stage's outputs are markdown artefacts under `<record>/ideation/v0-prototype-clickable/`.

Imports: `required-sections`, `upstream-coverage`.

Upstream targets: `wireframes`, `user-flow`.

## Learn

When `directive.protocol_modules` lists `learnings`, follow
`stage-protocol-learnings.md`: keep the diary at `directive.memory_path` while
working and run the ritual before the approval gate, applying its bootstrap,
`single: true`, per-unit, and gate-revision exemptions. When the module is absent,
skip both the diary and the ritual.
