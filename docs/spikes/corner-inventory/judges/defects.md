# Ground-truth defects (AIDLC Cockpit, found 2026-09-30 .. 2026-10-01 by running against real data)

D1. Option labels that contain commas were split apart, because AI-DLC's audit log records a question's options as ONE comma-joined string (`**Options**: A,B,C`) and the cockpit split it on ",". A label like "Keep restore-and-History interpretation, then X" became two options. (CHANGELOG 0.2.0: "Comma-containing option labels from the conversation are rejoined".)

D2. A board card remounted itself in a loop (flickered, torn down and rebuilt every few tens of ms) in the Grouped layout when the run's session was paused on a host tool approval: the card bounced between the "Needs you" and "In progress" sections because the attention classification read the approval state only once the card was mounted, and mounting moved it. (0.3.1)

D3. Runs were missing from the board: the `maxDepth` discovery cap was counted down to the folder holding `aidlc-state.md`, but an AI-DLC v2 run always nests five levels below its project (`aidlc/spaces/<space>/intents/<intent>/`), so the default depth only reached projects two folders below a scan root. 11 runs were hidden. (0.3.2)

D4. `~/Code` is a symlink to `~/Documents/AWS/Code`, and `~/code` is a case variant on a case-insensitive volume, so the same tree was walked three times; runs and roots are now deduplicated by inode; later (0.4.2) a run started through a symlinked or case-variant path was not matched to its board folder (credits went to Overhead, the card could not drive the session). (0.3.2, 0.4.2)

D5. Preparing an AI-DLC release failed in CI: CI ran Debian's Python 3.11.2 (GitLab `node:22` image) while development used Python 3.14; `tarfile`'s `data` extraction filter needs 3.11.4+. (0.2.0)

D6. The conversation's offered chips were worded differently from the options AI-DLC logged in its audit, so an answer recorded a label that was never offered, and the card could not match the answer to an option. (design note; 0.2.0 Ask model)

D7. When the gateway lost read access to run folders (e.g. macOS revoking ~/Documents access), the board crashed instead of reporting it; now "Couldn't read N runs (permission denied)" and each unreadable card says why. (0.4.2)

D8. Usage (Kiro credits) that could not be attributed to any run/intent: rows went to no intent (or to "Overhead") because sessions were matched to folders by path string and by the wrong rule; now attributed by AI-DLC's own session binding, and a card with nothing attributed says "folder · not attributed to an intent". (0.4.1, 0.4.2)
