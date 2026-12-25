# Herdr Watchdesk

Supervise coding agents and review their changes in Herdr. Open a diff beside the agent sidebar, ask a question about a line, then commit only the files you choose.

[Download v1.6.0](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v1.6.0/Herdr-Watchdesk.zip) · [Git review demo (MP4, 20 seconds)](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v1.6.0/Herdr-Watchdesk.mp4) · [Full guide](GUIDE.md)

![Reviewing a checkout change: switch to a split diff, draft an inline question, inspect review scopes and select three files for a commit.](demo.gif)

- **[Git review](GUIDE.md#review-a-change)** opens in the Git panel by default. The demo shows the reusable Review tab enabled by [Watchdesk close shortcuts](GUIDE.md#install). Compare staged and unstaged changes, expand context, and mark files reviewed without staging them.
- **Independent review** sends a previewed snapshot to your chosen Pi, Claude Code or Codex reviewer. You decide which findings to send to an implementing agent. AI review is optional and can incur provider charges.

- **Tasks** keep a single conversation on one row. Split the pane or name the task to show the group. The active pane stays highlighted in its space’s color, even when you hover elsewhere.

- **[Ideas](GUIDE.md#ideas)** keeps a local list per repository across linked worktrees. Press **B** in the sidebar to capture an idea, then use the lightbulb to start an agent task.
- **Spaces** lets you drag running local tasks and panes between projects, pin important work, and color or fold groups.
- **[Keep spaces open](GUIDE.md#keep-spaces-open)** starts a fresh terminal when you close the last task in Watchdesk. Spaces sharing a folder appear separately by default. Click **×** on the space row to close the whole space.
- **Agents** shows who’s working, waiting or finished. A **Done** badge marks finished work you haven’t read and clears when Herdr marks it as seen. Click it to open the agent.
- **[Detached agents](GUIDE.md#detached-agents)** shows agents running without a pane. Peek at their output, pin them, reattach them in a new task or review them before termination.
- **Teams** lets you build a group of agents with roles, programs and instructions, then start them together in any space.
- **[Review idle agents](GUIDE.md#review-idle-agents)** lists eligible local Claude Code, Codex and Pi panes, including hidden spaces. You decide which terminals to close, one at a time.
- **Graceful Pi close** on macOS lets verified idle Pi sessions exit before their terminals close. Keep working while Herdr shows progress, or click the notification to cancel the remaining steps.

## Install

1. Open [Herdr](https://herdr.dev/) once, then quit it.
2. Extract the ZIP. In the extracted folder, run `python3 install.py --check` with a maintained Python 3 release (minimum 3.9). This checks runtime locations without starting agents.
3. For a fresh install, run `python3 install.py`. Already using Watchdesk? Read the [upgrade and rollback instructions](GUIDE.md#upgrade-watchdesk) before running `python3 install.py --upgrade`.
4. Reopen Herdr, select **Settings → Look → Herdr Watchdesk** and open **Git** in a trusted checkout. Pick a changed file. Use **Esc** to return to the terminal.

[Optional shortcuts and removal](GUIDE.md#install) · [Optional Pi companion for verified delivery and inline replies](GUIDE.md#optional-pi-companion) · [Git review guide](prototypes/review/README.md).

## Make it yours

In **Settings → Look**, choose **Minimal**, **Watchdesk** (default) or **Detailed**. Toggle horizontal tasks, nested agents, status counters and notifications. Choose English or French for the sidebar.

In **Spaces**, right-click a row for its actions. The letters shown there, such as **R** to rename or **P** to pin, work while the menu is open or when the sidebar has the keyboard. Press **?** for the full list.

Watchdesk keeps just the latest reply bookmark per agent. Upgrading removes older bookmark details without a backup, retaining a warning for older unread replies. CLI transcripts and manual archives are unaffected.

Terminal previews and local conversation access are off by default. Archives are stored locally as unencrypted JSON. [What Watchdesk accesses](GUIDE.md#what-it-accesses) · [Apache 2.0](LICENSE)
