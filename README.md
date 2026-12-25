# Herdr Watchdesk

Watchdesk is a layout for [Herdr](https://herdr.dev/) that puts your projects, tasks and coding agents in one sidebar. See who’s still working and whose reply is ready without checking every terminal.

[Download v1.6.0](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v1.6.0/Herdr-Watchdesk.zip) · [Watch the workflow (MP4, 36 seconds)](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v1.6.0/Herdr-Watchdesk.mp4) · [Full guide](GUIDE.md)

![Three agents work across projects in the Watchdesk sidebar. Open the checkout agent’s Done reply, review a shipping change, then start a test task with Pi from a saved idea.](workflow.gif)

## From a finished reply to the next task

1. **Find the right agent.** Each colored branch groups a project’s tasks and agents. Click **Done** to open an unread reply in the agent’s pane. The other agents keep working.
2. **[Review the change](GUIDE.md#review-a-change).** Open **Git** beside the sidebar, compare the diff and draft a comment on a line. Saving a draft doesn’t send it. [Watch the Git-only walkthrough](demo.gif).
3. **[Save a follow-up](GUIDE.md#ideas).** Press **B** on a sidebar row to capture an idea for that project. When you’re ready, click the lightbulb, choose an agent and start a new task.

## More ways to manage your work

- **Tasks** keep a single conversation on one row. Split the pane or name the task to show the group. The active pane stays highlighted in its space’s color, even when you hover elsewhere.
- **Spaces** lets you drag running local tasks and panes between projects, pin important work, and color or fold groups.
- **[Keep spaces open](GUIDE.md#keep-spaces-open)** starts a fresh terminal when you close the last task in Watchdesk. Spaces sharing a folder appear separately by default. Click **×** on the space row to close the whole space.
- **Agents** shows who’s working, waiting or finished. **Inbox** collects questions, approvals and failures across projects.
- **Independent review** sends a previewed snapshot to your chosen Pi, Claude Code or Codex reviewer. You decide which findings to send to an implementing agent. AI review is optional and can incur provider charges.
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
