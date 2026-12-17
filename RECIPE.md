# Herdr Watchdesk

Supervise coding agents across projects from a single sidebar. Find questions, inspect a helper and return to a folded tab without losing your place. This preview shows three of the sidebar pages together with sample projects.

![Herdr Watchdesk](preview.png)

## What you see

The left column is 300 px wide and resizes between 212 and 600 px. The responsive header switches between Spaces, Agents, Inbox and Teams; brackets also reach a fifth page, Hidden Spaces. Settings and collapse controls sit on the right. A 30 px attention strip appears for waiting or failed agents. Below it sit search, optional filters, a scrollable tree and a 40 px footer for creating spaces and tabs.

The tree uses 13 px theme text (`foreground`), 11 px details in `muted`, 14 px program icons, 1.5 px rounded elbows, `hover` and `selected` row backgrounds and 6 px gaps around the tab block. Status colors are theme tokens: `working` for the spinner, `blocked` for questions, `ansi3` for approvals and waits, `ansi1` for failures, `done` for replies, `dim` for idle and `muted` for unknown. Reply pills use `accent` on `accent_foreground`. A 46 px horizontal tab strip sits above the terminal workspace. Files and Changes can open beside the panes.

## How it behaves

Spaces lists each space separately. Enable Group spaces by folder to combine matching folders on the same machine. Expand projects, tabs, panes and helpers. A rotating `working`-colored marker means working. A `blocked`-colored dot means a question, an `ansi3` diamond identifies a wait or approval, and an `ansi1` exclamation point signals failure. A new reply gets a pill. The underlying agent returns to idle as Herdr marks it seen. Ended sessions and unreviewed replies have separate controls.

The arrow toggles a branch. Selecting a tab reveals its focused pane. Clicking the already active tab also works. The tree remembers unrelated folds. An explicit reveal can include a live archived tab temporarily. Clicking a pane focuses it and clicking a helper opens a peek. Hover a title for details after 450 ms. Right-click for roles, pins, templates, per-project muting, filtering and close actions.

Agents groups current state. Inbox groups pending events across all spaces, including hidden projects. Questions precede permissions when cycling with N. Snooze lasts ten minutes unless the request changes. Activity summarizes changes since last opened. A project filter limits Spaces while global attention stays visible. Search and saved filters support status, roles and pinned agents.

Cmd Shift I, J and E (installed only with `install.py --keys`) open Inbox, the next request and the active tab. A zero-size listener handles `herdr-watchdesk.close-tab` and `herdr-watchdesk.close-pane` even when the sidebar is hidden. With Keep spaces open enabled, confirm the final close, create a background shell in that space, then revalidate the target and replacement before closing. Use brackets for views, arrows for rows, Space for folding, Enter to activate, Esc to cancel, I for detail, Shift F10 for menus, P to pin, T to add a tab, V to split, X to close, H for history and Shift R to review all replies. R renames in Spaces and Hidden Spaces or reviews an individual reply. Z toggles a project and Shift Z toggles all visible projects. Use the space menu for colors.

Alt Up and Down reorder spaces or sibling tabs within their pin group. Drag or press M to move local terminal panes and terminal-only tabs across spaces. Save identity and origin before parking. After detachment use hc label and hc keep, verify attachment and keep status and stop on failure. Preserve unresolved moves and their replies across reloads. A park timeout can still be followed by detachment.

Settings → Look lists 29 options in this order with these defaults: Group spaces by folder off, Keep spaces open on, Watchdesk profile `watchdesk`, Horizontal tabs on, Team rows `auto`, Tree guides on, Status counters on, Show unreviewed replies on, Regular terminals on, Nested agents without panes on, Show ended sessions off, Sub-agent history on, Empty spaces on, Row actions `hover`, Sidebar language `en`, Reveal active terminal on, Remember expanded branches on, Remember sidebar tab on, Attention banner on, Warn before closing tabs from Watchdesk on, Activity reminder `15`, Watchdesk attention toasts off, Watchdesk attention sound off, macOS desktop notifications off, Private notifications on, Activity log on, Terminal preview off, Local conversations off, Pane gaps `off`.

## Built from

The root row of `layouts/herdr-watchdesk.json` contains the `sidebar` block running `herdr-watchdesk` and a work column. The work column combines `herdr-watchdesk-tabs`, the active tab with the Watchdesk pane header, and an optional Files or Changes stack. The companion `layouts/herdr-watchdesk.svg` is the Settings preview. It relies on these shipped mods: `pane` and `workspace-chrome` (icons, spinner), `tabs` (window button icons), `new-menu` (+ button), `files` and `changes`.

Use `spaces()`, `panes()`, `terminals()`, `agents()` and `machines()` to build the model. Preserve terminal parents and cross-tab aliases. Publish deduplicated order with `setAgentOrder`. Deliver repeated tab clicks through `setShared` and `shared`. Handle palette commands via `nextCommand`. Use `tab.select`, `pane.focus`, `terminal.peek`, `terminal.keep`, `tab.new` and `pane.split` on explicit targets. Store preferences in localStorage under `herdr-watchdesk.v1`, archive visibility in shared state. Dialogs opened with props get their own localStorage, so the sidebar publishes `{rev, records, hiddenSpaces, pins}` as a JSON string in shared key `herdr-watchdesk.dialogState` and the dialogs read that. The Herdr Watchdesk dialog props are `idleReview`, `closeTarget`, `history`, `review` and `discussionSpace`.

`archive.py` runs when History opens, to list, read, save or delete snapshots; with `conversations` not explicitly true it only sees archived snapshots. `transcripts.py` and `codex_answer.py` run only when `conversations` is explicitly true. They read `~/.codex/state_5.sqlite` (read-only) and `~/.codex/sessions/**`, `~/.claude/sessions/<pid>.json` and `~/.claude/projects/*/<session>.jsonl`, and `~/.copilot/session-state/<session>/events.jsonl`, and save immutable snapshots with private permissions under `data/herdr-watchdesk-history/`. The interpreter is `/usr/bin/python3` then `python3` (Windows: `python3`, `python`, `py -3`). Optional desktop alerts use osascript. Team launch resolves installed programs with `knownAgents`, creates the tab as `<team> · starting <nonce>`, binds its ID, accepts each new pane when its launch argv (Herdr's wrapper) or its foreground argv ends with the command it was started with, waits up to 15 s per step, then renames the tab with `tab.rename`. Use program-table icons, the supplied eye SVGs, the native spinner and the cloned tab strip’s foot artwork.

## Idle review

The settings menu and `herdr-watchdesk.idle-review` open the same modal. Use a disposable model of every attached pane, including hidden spaces. Use `AgentInfo.since` and any newer terminal timestamp for the one-hour cutoff. Herdr 0.1.21 can supply a null terminal timestamp. Require a seen turn and no outstanding bookmarks for completed work. Recheck the agent, foreground PID, layout, pins and reply state before dispatching a single native `pane.close`. Cancel is the default. Return to the review list after each decision and dismiss it once empty. Manual close in Agents allows focused, pinned and recently idle panes, with an explicit warning for unreviewed replies. Revalidate process identity, activity and replies before closing. Never schedule cleanup.

## Watch out

Use the local Herdr declarations for the installed version. GPUI consumes an element when it is attached, so add status counters before attaching the text column. A changed scrollback hash means the bookmark is no longer reliable. Match terminal creation stamps and tab ownership before destructive actions. Revalidate close targets in the confirmation dialog. Never derive pending input from a completed message. Keep journal and transcript permissions independent.

Herdr rejects a stored value above 1 MiB. Keep the saved state under a 768 KiB budget. Compact a copy: drop the journal, then ended records without replies, and apply that to memory only after the write succeeds. Never drop replies or their scroll bookmarks, templates, instructions, roles, pins, filters or hidden spaces. If it still does not fit, skip the write and show a notice. Catch `setItem` and `setShared` failures. Do not save on every render: queue one save 250 ms after a render, but save in the same render when the replies change (a count, the newest key or a dismissal), so an open close dialog never misses a reply whose agent exits at once. Save at once before opening the close or history dialog and when the sidebar closes. Rebuild the model only when Herdr's data or the saved records changed (compare their JSON). Cache row labels per model, keyed by item plus role, activity and model name. Each mirror carries a rising `rev`; the sidebar passes its last good revision (or -1 while publishing fails or the mirror is too large) in the close target's props, and the dialog says counts are unknown unless the mirror is at least that new. A too-large mirror is replaced by `{"unavailable":true}`. Filters store eight queries, the journal keeps 100 transitions and a hover preview shows three lines. The quiet threshold defaults to 15 minutes. Timers refresh ages every 30 seconds. Templates store programs, roles, colors and manually entered instructions. Use one positional prompt per supported program, preserving the original launch arguments. Never replay terminal history. Teams counts one current state per agent in its owning tab. Quick reply opens terminal.peek without navigating away. Agent reports, local history formats and installed programs vary by machine.

## Done when

- Both mods pass the Herdr checker and the running window reports no errors.
- Closing a tab with one unreviewed reply from the sidebar shows “1 unreviewed” and a Review choice.
- With Local conversations off or undeclared, no agent history under `~/.codex`, `~/.claude` or `~/.copilot` is read; History lists archived snapshots only.
- A tab with the team's name opened by someone else never receives a role or split.
- A second click on a folded active tab reveals its focused pane without expanding unrelated branches.
- A blocked helper remains reachable in Inbox while its project is hidden. Resolving the question removes the request.
- A working agent with an old reply appears once in Agents. The reply remains available with review enabled.
- Reordering preserves the selected terminal. Canceling a close leaves every pane running.
- Empty filters, narrow layouts, archived tabs, remote identifiers and missing history all have safe behavior.
- Automated fixtures cover team creation, archive deletion, installation, uninstall and loads through 200 agents.
