# Changelog

## v1.2.0

- Add a **Detached** section to Agents for live agents without a pane. It shows the project, status, inactivity and memory, and recognizes Herdr pins. Peek, reattach, pin or terminate each agent. Termination warns about unreviewed replies, work in progress, pins and sub-agents, and rechecks the agent before ending it.
- Close any attached agent pane from **Agents** with **×** or X, whatever its program or state. The confirmation warns about working and waiting agents, unreviewed replies and pins. Idle local Claude Code and Codex panes keep their stricter check.

## v1.1.0

- Use the **New reply** badge and Inbox for unread replies. Remove the separate reply list, review counters, setting and manual acknowledgements. Preserve saved bookmarks and close warnings.
- Start **+ Space** in the local home folder, even when viewing a remote project.
- Show same-folder spaces separately by default and add a space close button with native confirmation. Folder grouping is optional under Settings → Look.
- Keep spaces open by default when closing or moving the final tab or pane in Watchdesk. Close a space explicitly from its menu.
- Optional Watchdesk shortcuts route Cmd W and Cmd Shift W through the same checks.
- Review idle local Claude Code and Codex panes in visible and hidden spaces from Watchdesk settings or the command palette.
- Return to the list after each decision until it is empty. Hover over idle agents to close a pane directly, even when pinned or focused. The confirmation warns about unreviewed replies.
- Confirm one terminal at a time. Watchdesk checks for session changes before closing and keeps busy, waiting, pinned and unreviewed agents off the list.
- Added French sidebar and review list labels, keyboard navigation and regression tests for idle review, space management and shortcuts.

## v1.0.1

Renamed the layout to Herdr Watchdesk and added the workflow preview.

## v1.0.0

Released the original Herdr Supervisor layout.
