# Watchdesk Sidebar

See coding agents across projects, open finished replies and respond to questions without changing the rest of your Herdr layout.

![Three sidebar states with sample tasks](preview.png)

## What you see

One resizable left column, 300 px wide (212–600 px). The header switches between Spaces, Agents, Inbox and Teams. A filter sits above a tree of projects, tasks, panes and helpers. Use 13 px foreground text, 11 px muted details, colored branch guides and the theme's selected background. Keep the active task highlighted when hovering elsewhere. Space and task creation sit at the bottom.

## How it behaves

Use a spinner for working agents, a blocked marker for pending requests and a Done badge for unread replies. Idle agents have no working animation. Collapse branches to summarize the pending replies. Click Done to focus the agent, not to terminate it. Inbox collects requests across projects. Right-click a row for actions, press B to capture an idea and ? for shortcuts. Hidden spaces can be restored without restarting their tasks.

## Built from

Add `mods/herdr-watchdesk` as a `block` with ID `sidebar` in a row. No props are required. Use `spaces()`, `panes()`, `terminals()` and `agents()` for the tree, `layoutOptions()` for preferences and local storage for saved state. Use the same mod with dialog props for secondary views. Use Herdr commands for focus and task actions. The mod can launch agent CLIs and run Git, shell tools, hc and Python helpers for project lookup, session management and optional history. It needs no custom tab strip or Git panel.

## Watch out

Mount only one sidebar. Reuse the same mod folder when switching layouts. The host layout controls its options and native close keys. Do not bind Watchdesk close commands without the full layout's listener. Transcript access and terminal previews are opt-in; archives are plaintext. Check identities and pending work before closing a terminal. Never close sessions automatically during cleanup.

## Done when

Verify the sidebar loads in a layout with no other Watchdesk mods. Check that a folded project reports unread replies, Done focuses the correct task, Inbox reveals a pending question, and cancelling a close leaves the original pane running.
