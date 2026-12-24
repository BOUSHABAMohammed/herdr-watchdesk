# Herdr Watchdesk

See which coding agents need you across all your projects. Reply from **Inbox** without switching tasks, then return to the work you were watching.

[Download v1.5.1](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v1.5.1/Herdr-Watchdesk.zip) · [Download the sidebar demo (MP4, 20 seconds)](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v1.5.1/Herdr-Watchdesk.mp4) · [Full guide](GUIDE.md)

![A single conversation expands into a named task. A colored bar marks the active pane, and two Done badges become one count when the task folds.](demo.gif)

- **Tasks** keep a single conversation on one row. Split the pane or name the task to show the group. The active pane stays highlighted in its space’s color, even when you hover elsewhere.

- **Spaces** lets you drag running local tasks and panes between projects, pin important work, and color or fold groups.
- **[Keep spaces open](GUIDE.md#keep-spaces-open)** starts a fresh terminal when you close the last task in Watchdesk. Spaces sharing a folder appear separately by default. Click **×** on the space row to close the whole space.
- **Agents** shows who’s working, waiting or finished. A **Done** badge marks finished work you haven’t read and clears when Herdr marks it as seen. Click it to open the agent.
- **[Detached agents](GUIDE.md#detached-agents)** shows agents running without a pane. Peek at their output, pin them, reattach them in a new task or review them before termination.
- **Teams** lets you build a group of agents with roles, programs and instructions, then start them together in any space.
- **[Review idle agents](GUIDE.md#review-idle-agents)** lists eligible local Claude Code, Codex and Pi panes, including hidden spaces. You decide which terminals to close, one at a time.
- **Graceful Pi close** on macOS lets verified idle Pi sessions exit before their terminals close. Keep working while Herdr shows progress, or click the notification to cancel the remaining steps.

## Install

1. Open [Herdr](https://herdr.dev/) once, then quit it.
2. Extract the release ZIP. In the extracted folder, run `python3 install.py` with Python 3.9 or later.
3. Reopen Herdr and select **Settings → Look → Herdr Watchdesk**.

**Integrated Git build (this checkout):** Run `python3 install.py --check` before installation. It checks app folders and runtime locations without starting agents. The [Pi companion](GUIDE.md#optional-pi-companion) is a separate opt-in for verified delivery and inline replies. [Upgrade](GUIDE.md#upgrade-watchdesk) a verified copy with `python3 install.py --upgrade`. This preserves existing shortcuts. For fresh installs, see the [installation guide](GUIDE.md#install) for `--keys`, manual setup and removal. Older release ZIPs have different installers.

Open **Git** on the right and pick a changed file to open the review tab. Use **Esc** to return. [Review changes, comment, and commit selected files](prototypes/review/README.md).

## Make it yours

In **Settings → Look**, choose **Minimal**, **Watchdesk** (default) or **Detailed**. Toggle horizontal tasks, nested agents, status counters and notifications. Choose English or French for the sidebar.

In **Spaces**, right-click a row for its actions. The letters shown there, such as **R** to rename or **P** to pin, work while the menu is open or when the sidebar has the keyboard. Press **?** for the full list.

Watchdesk keeps just the latest reply bookmark per agent. Upgrading removes older bookmark details without a backup, retaining a warning for older unread replies. CLI transcripts and manual archives are unaffected.

Terminal previews and local conversation access are off by default. Archives are stored locally as unencrypted JSON. [What Watchdesk accesses](GUIDE.md#what-it-accesses) · [Apache 2.0](LICENSE)
