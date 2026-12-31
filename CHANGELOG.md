# Changelog

## v0.2.0

- Separate projects from tasks with tinted folder headers. Keep the active task, pane and guides in the project color. Use **+**, **×** and **⋯** for project actions.
- Choose Classic, Compact, Balanced, Spacious or Custom headers. Return to the active task with **↩**. Sticky project context is experimental and off by default.
- Choose from 32 swatches or enter a custom HEX color. New projects get distinct colors automatically where possible. Existing projects keep their choices.
- Fix grouped projects appearing to lose their color when an uncolored space rejoins. Keep assignments while hidden and during temporary disconnects.
- Update the standalone sidebar, illustrated previews and silent demo. See [Project headers and colors](GUIDE.md#project-headers-and-colors) and [upgrade instructions](GUIDE.md#upgrade-watchdesk).

## v0.1.1

- When Codex signals **Action Required** in its terminal title while continuing to work, the sidebar now shows **Needs input** instead of **Working**. Folded counts reflect the wait, and Inbox shows the request even if the project is hidden.
- Both phases of the blinking title count as one request, so the alert doesn’t repeat. When Codex clears the marker, the sidebar returns to the reported status. This applies to both the full layout and the standalone sidebar.

## v0.1.0

First public release of Herdr Watchdesk.

- Follow tasks across projects, open unread replies and manage agent teams from the sidebar.
- Browse files and read Markdown or source without editing the checkout.
- Compare Git changes, draft line comments and commit selected files. AI review is optional.
- Use the complete layout or add just the sidebar to an existing layout.

See the [upgrade and rollback notes](GUIDE.md#upgrade-watchdesk) before replacing an existing installation.
