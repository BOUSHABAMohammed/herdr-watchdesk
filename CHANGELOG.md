# Changelog

## v1.6.0

### Git review

- Open unified or equal-width split diffs in the Git panel, or in a reusable Review tab with verified Watchdesk close shortcuts. Expand context, mark revisions reviewed, save checkpoints and draft questions on selected lines.
- Request a read-only independent review with Pi, Claude Code or Codex. Compare uncommitted changes, selected files, a branch, a commit or changes since a checkpoint. Preview the outgoing context before starting.
- Approve correction requests separately. The optional macOS Pi companion can mirror verified replies and support one authorized follow-up check. Manual verification remains available.
- Fold or unfold all folders and select whole files for local commits. Bulk selection is cancellable. Push requires confirmation and a supported same-name upstream.
- Selecting a task or agent in the sidebar brings its terminal back in front of the center Review tab, even within the same task. The review remains available to reopen.
- Check committed contents and modes before pushing. If hooks change the selection, keep the local commit and stop for review.

### Installation and migration

- The standard installer includes the Git panel. Check dependencies with `--check`, update verified installations with `--upgrade` and restore the previous code with `--rollback`. The Pi companion has a separate installer action.
- **Before opening the new layout:** automatic bookmarks now keep only the latest reply per agent. Older details are discarded without a backup. A warning preserves older unread status. Code rollback cannot recover discarded details. Manual archives and CLI histories are unchanged.

### Sidebar and performance

- Capture **Ideas** with **B** in the sidebar or **Watchdesk · Capture idea** in the command palette. Linked worktrees share a local list. The lightbulb stays in place on hover and disappears when the list is empty.
- Start an agent task from an idea with an editable prompt. Successful handoff removes the idea permanently; there is no Ideas history. Failed drafts can be recovered during the same sidebar session.

- Reduced repeated work when terminal titles change or stored replies are unchanged. Large diffs now wrap styled text only for visible rows.
- Expanded spaces, tasks and teams no longer repeat working, waiting and failed totals. Fold a branch to see its counts. Hidden working helpers still count on their nearest visible parent.
- Added **Done**, **Failed** and **Idle** quick filters. `is:done` now finds unread completions, and `is:idle` excludes them.

## v1.5.0

- Watchdesk now calls tabs **Tasks**. In Spaces, an unnamed task with one live pane normally takes one row. A chat title changes what you see, not the task name. Split the pane or name the task to show the group.
- On a compact row, **V** splits the pane, **P** pins the task and **X** closes the pane with the usual safeguards. Right-click to pin or rename the pane separately.
- Space colors now carry through task labels, tree guides and the active pane. A tinted row and side bar stay visible when you hover over another pane.
- **Done** appears beside the agent with an unread reply. Fold the task or space to see the count on the nearest visible group instead of repeated badges.

## v1.4.1

- The sidebar no longer repeats a working Pi agent’s task below its title, even when the title includes the project folder. Distinct activity updates still appear.

## v1.4.0

- On macOS, Watchdesk asks an eligible idle Pi session to exit and waits for its original shell before closing the terminal. A stale Pi label and reviewed replies no longer cause a false timeout.
- Graceful close runs in the background. Click Herdr’s progress notification to cancel the remaining steps, or **Close paused** to review a problem. Timeouts never trigger a forced close.
- **Settings → Look → Confirm safe closes** is off by default. Turn it on to confirm even ordinary shells and verified idle Pi sessions. Working, waiting, unread and uncertain agents still require review.
- **Review idle agents** now includes Pi. For other known agents, Watchdesk shows manual exit instructions instead of typing into the terminal.

## v1.3.0

- **Teams** opens as a centered dialog where you create, edit, delete and start teams. Choose a program, role and instructions for each agent, and the space to start in. **Save team template** is now **Save as team…** and opens the editor first.
- The dialog shows the folder a team will start in and checks programs on that space’s machine. A refused start reopens with your task and never switches team, space or folder by itself. Names and long texts over the limit are refused, not cut.
- **Save as team…** also keeps team agents that have not reported yet.
- Roles, Move to…, Color…, settings, Activity, the shortcuts list and New discussion also open as centered dialogs instead of inside the sidebar.
- **New discussion** and teams start in the folder shown, including a filesystem root. **Move to…** tells same-named spaces apart and stops if the destination’s folder, or what the move would do, changed since the list opened.
- Tree lines run unbroken from a space to its last tab.
- The unread badge stays in place on hover and opens the unread agent when clicked. Detached agents show **Unread**, also on their heading. Hover shows only **+** and **×** on tree rows. Hide is in the right-click menu.
- Inbox offers **Quick reply** only for questions, **Review** for approvals and **Inspect** for failures. For an ended session, Inspect opens its saved reply or says there is none. Finished agents show **Done** and no button. **New reply** is now **Done**.
- Letters shown in the right-click menu work while it is open. Key hints appear only where the key works, and the selected row is outlined. Press **?** for the list, now with detached-agent keys and French text.
- Nothing folds while a filter is typed.
- Remove saved searches and preset role names. Quick filters stay. Folds of closed tabs are no longer kept forever.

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
