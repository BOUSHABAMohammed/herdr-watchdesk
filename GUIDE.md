# Herdr Watchdesk

Supervise coding-agent teams across projects inside Herdr. It covers the whole loop: find the next decision, answer it, then review and keep what the agents finished. The sidebar runs inside Herdr. The integrated Git panel can also show diffs, send feedback, request an independent review and commit selected files.

[Watch the 24-second workflow](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v0.2.0/Herdr-Watchdesk.mp4). Follow a checkout change from **Done** to a local draft in Git review. The silent demo combines an illustrated sidebar, simulated agent activity and recorded Git review footage. Saving a draft does not send it to the agent. For a closer look at Git, see the [silent walkthrough](demo.gif).

**Why Watchdesk**

- **Reusable teams.** Build a team from the programs you have installed, with a role and instructions for each agent. Start the whole team in one new task and follow it as one mission in the Teams view.
- **Inbox that keeps replies safe.** Questions, approvals and failures from every project sit in one list, helpers included. Quick reply answers a question in place. Finished work shows a **Done** badge instead of a button, and clears when Herdr marks it as seen. Each agent appears once, even after several turns. Closing a task from the sidebar or task strip warns about pending work and can offer to archive it first.
- **Review before sharing.** Inspect diffs without starting an AI review. Preview the files and context before sending them to a reviewer. Reading CLI transcripts for History is off by default.

![Illustrated project headers with a Done reply in Storefront and an active task in Mobile.](preview.png)

## Keep spaces open

**+ Space** opens a fresh terminal in your local home folder. **+ Task** opens a task in the active space. Each space has its own sidebar row by default. Hover over the space name and click **×** to close that space after confirmation. In a narrow sidebar, use the right-click menu. To combine rows again, enable **Settings → Look → Group spaces by folder**.

Tasks start as **Task 1**, **Task 2**, and so on. In Spaces, an unnamed task with a single live terminal shares one row with its pane. A conversation title replaces the number on screen only. Select the row to focus the pane, press V to split, or right-click for **Rename task**, **Rename pane** and other actions. P and the star refer to the task; use the menu to pin the pane separately. X closes the pane with the usual safeguards. Multiple panes, explicit task names, temporary archived views and separate history keep the full hierarchy. Returning to one pane restores the compact row when eligible. No conversation title is saved as a task name.

Watchdesk starts a new default shell in the same space before closing its last task or pane. Closing that shell through Watchdesk repeats the process. A failed replacement leaves the original open. Other splits and tasks close normally. To remove a space, right-click its name in **Spaces**, choose **Close space…** and confirm in Herdr.

This setting is on by default under **Settings → Look → Keep spaces open**. It covers Watchdesk’s sidebar, agent dialogs, task strip, pane headers and context menus. Use `--keys` during installation for **Cmd W** and **Cmd Shift W**. Direct Herdr commands, native palette actions and shell exits bypass Watchdesk and can still remove the space.

**New discussion…** in a space’s right-click menu lists the installed agents and shows the folder the new task will start in.

## Ideas

Press **B** on an outlined project or task, right-click a space → **Capture idea…**, or use **Watchdesk · Capture idea** in the command palette (`herdr-watchdesk.idea` for your own shortcut). Check the selected project, enter a title (200 characters) and optionally a description (4,000). Enter in the title saves. Click the lightbulb count on a project to edit, delete or start an idea. Empty projects show no bulb.

Ideas stay in local Watchdesk storage, not the repository. Repository detection uses Git 2.31 or newer on the destination machine (`env` on Unix, Windows PowerShell on Windows). Linked Git worktrees share a list on the same machine; separate clones and non-Git folders have separate lists. The project follows the folder shown for the space. Moving the folder can disconnect it from its saved list. Each list is limited to 768 KiB; existing ideas are never evicted to make room.

**Settings → Ideas · Launch prompt…** defaults to `{{idea}}` (title, then description after a blank line). Use that placeholder once. **Start…** lets you choose an installed direct Pi, Claude Code or Codex launcher and edit the resolved prompt for this launch only. Commands and skills depend on the chosen agent. The prompt is a process argument on the selected machine; don't include secrets.

If a save fails, Watchdesk restores the draft. If another dialog is already open, use **Capture idea** again to recover it before reloading the sidebar. Unsaved drafts are held only in memory. Check the destination again if a project moved. If an idea changed or was launched while you were editing, you can save the edit as a new idea instead of overwriting anything.

A verified new agent task removes the idea permanently, not when the agent finishes. This verifies the launch command, not authentication, skill activation or a model response. If the launch is uncertain, check the task before retrying. Cancel keeps the idea; manual deletion requires confirmation. There is no Ideas history.

## Hide and restore spaces

Right-click a space and choose **Hide from Spaces**. This hides the sidebar row without closing tasks or stopping agents. A grouped row hides all its spaces together. Agents and Inbox still include hidden spaces.

Click the **N hidden** count below search, or open **Settings → Hidden Spaces**. Click the eye beside a space to restore it, then return to **Spaces**. Restoring a space outside the focused project clears project focus. The count includes unavailable spaces, which stay hidden if they reconnect. **Show all hidden spaces** clears the entire hidden list, including unavailable spaces, and returns to Spaces. It does not reopen closed spaces.

## Review idle agents

Hiding a space leaves its terminals running. To free memory, open **Watchdesk settings → Review idle agents…** or find **Watchdesk · Review idle agents** in the command palette.

1. Check the space, task and terminal ID. The oldest eligible local Claude Code, Codex and Pi panes appear first. Hidden spaces are labeled.
2. Click **Review…**, or use ↑ and ↓ followed by Enter. Check the consequences in the confirmation dialog. Press Esc to cancel. Cancel is selected by default.
3. Choose **Close gracefully** when available. Use **Force close** or **Close anyway** only if you are finished with that terminal. Unsaved input is lost and history is not saved automatically. Other split panes stay open. Closing the last pane removes its task. By default a fresh terminal keeps the space open.

A graceful close dismisses the dialog and runs in the background. Otherwise, after you confirm or cancel, the list refreshes and closes when no eligible agents remain. Press Esc from the list to leave early.

To close an agent pane directly, hover over its row in **Agents** and click **×**, or select it and press X. Turn on **Settings → Look → Confirm safe closes** to ask even for safe closes. Working, waiting, unread, pinned or uncertain agents still require a decision. Cancel is selected by default. Watchdesk checks the target and activity again before acting.

On macOS, Watchdesk can ask an idle local Pi to quit when it recognizes the standard empty editor and the Pi process running under its original shell. It uses Python 3 to send Pi a single SIGTERM (Pi’s [session shutdown handler](https://pi.dev/docs/extensions)), observes process exit, then waits for Herdr to report the original shell before closing. You can keep working. Click Herdr’s **Closing gracefully…** notification to cancel the remaining steps. This cannot undo an exit or replacement already requested. Click **Close paused** to review a problem. A timeout never forces a close.

When Watchdesk cannot verify a safe exit, cancel and quit manually at an empty agent prompt. Use `/quit` for Pi, Codex or Gemini CLI, and `/exit` for Claude Code, OpenCode or Copilot CLI (each open session). For detached agents, reattach first. Watchdesk never types into your terminal. **Force close** can interrupt work and lose unsaved input. Native Herdr actions outside Watchdesk are unchanged.

The one-hour cutoff uses the last reported state change. Reading a completed reply can leave that timestamp unchanged. Keyboard activity and memory usage are not measured. Watchdesk never closes a terminal automatically.

In **Review idle agents**, focused, pinned, working, waiting and unreviewed sessions stay off the list. So do helpers, parents with live children, archived tasks, remote sessions, detached terminals and sessions whose identity or state cannot be verified. If the target changes, cancel and reopen the list.

## Upgrade Watchdesk

**Before upgrading:** the first time you open this layout, Watchdesk keeps only the latest automatic bookmark per agent and an older-unread warning where needed. Older bookmark details are discarded without a backup. Rolling back the code cannot bring them back. CLI conversations and manual archives are unaffected.

Use the installer from the new distribution for upgrades and the matching installer for removal. Quit Herdr first. From the **new** distribution, run `python3 install.py --upgrade` with the same `--home` as before. Do not uninstall first. The installer checks the previous receipt and code, backs up the mods, layout, preview and receipt under the app home, and installs all four mods. It does not change shortcuts, settings, sessions or history. Do not run another installer or edit files during this operation.

Only unmodified installations with a recognized installer receipt can be upgraded. A missing receipt, edited files or an unrelated mod at a target path stop the upgrade. For manual or unsupported copies, save your customizations and move only the Watchdesk mod folders, layout, preview and any old installer receipt aside before a fresh install. Preserve unrelated files and existing bindings. Reconcile customizations by hand.

**Rollback:** quit Herdr, then run `python3 install.py --rollback` from the same new distribution. This restores the verified previous code and receipt, not user data. If an interruption leaves `.herdr-watchdesk-pending`, do not delete it or retry blindly. Inspect that folder, the active files and the newest `herdr-watchdesk-backup-*` together before manually restoring a complete set.

## Detached agents

**Agents** ends with a **Detached** section: live agents with no pane anywhere, such as agents started with `hc run --bg`, parked terminals and helpers whose parent has ended. Helpers of an agent with a pane stay under that agent. Live helpers of a detached agent are listed under it. A detached agent has only one row, in this section. Each row shows the project (the parent's space, else the deepest space folder containing its folder, else the folder name), status, how long it has been inactive and its resident memory. Memory sums the process and its descendants, sampled with `ps` at most every 30 seconds per machine, only for rows on screen. A newly listed agent shows its memory after the next sample. Agents pinned in Herdr show ★ and come first, then waiting and failed agents and agents with unreviewed replies, then the longest inactive. `is:pinned` matches native pins here.

- Click a row or press Enter to peek without changing the layout.
- An **Unread** badge marks an agent with unreviewed replies. The count on the **Detached** heading works the same way. Click either to peek.
- Press K, or hover and click **↗**, to reattach it in a new task.
- Press P to pin or unpin it in Herdr. Every Herdr client sees the pin.
- Press X, or hover and click **×**, to terminate it. The confirmation warns about unreviewed replies (Herdr's read receipt or a saved bookmark), working and waiting agents, native pins on the agent or its sub-agents, and the sub-agents that will also stop. Nothing is terminated while Watchdesk is moving one of them. If the sidebar could not share its saved state, the dialog offers only **Review** and **Cancel**. Cancel is selected by default and **Review** peeks instead. If anything changed after the dialog opened, including a replaced process, nothing is terminated. Every action first checks that the agent is still the same process and still runs the same agent program, that it is still detached and not being moved, and that its machine is connected.

Rows appear only once the machine's layout has loaded, and never for a terminal Watchdesk is moving. Watchdesk never terminates an agent automatically.

## What it accesses

Read this before installing. Herdr mods are trusted code.

| | What | When |
| --- | --- | --- |
| Network | Configured Git remotes, agent CLIs and their providers | Fetch target, push, agent requests, model discovery and reviews. A correction batch can authorize one follow-up review. Provider costs and policies apply. |
| Git | Repository state, files, patches and history; Git and Python helpers | Opening Git and refreshing the visible panel reads repository data. Commit writes selected whole files; push also sends earlier unpushed commits. Use trusted repositories: Git configuration, filters and hooks can run programs. |
| Files panel | Lists the focused folder and expanded subfolders with `sh` or PowerShell; uses Git for status marks and Herdr for read-only text previews | Folder and status refreshes follow Herdr's Files behavior. Open trusted repositories. File contents are not read to choose icons. |
| Review data | Paths, drafts, conversations, findings and settings in app state; plaintext checkpoints, review inputs and verification snapshots in the app cache | When using Git review. Other trusted mods can see shared state. Inline Pi replies are separate from the History setting. See [review privacy and limits](prototypes/review/README.md). |
| Programs run | Herdr core commands `hc label`, `hc keep` and `hc get --json` | To place helpers, move local terminals and recover interrupted moves |
| | `/usr/bin/python3`, then `python3` (Windows: `python3`, `python`, `py -3`) running the bundled `archive.py` | When you open History, to list, read, save or delete your own snapshots in `data/herdr-watchdesk-history/`. With **Local conversations** off it touches nothing else |
| | The same Python running `transcripts.py` and `codex_answer.py` to read agent histories | Only with **Local conversations** on |
| | Python 3 running `quit_pi.py`, `/bin/ps` and `/usr/bin/pgrep` to check the foreground process, request shutdown with SIGTERM and observe exit | Only for graceful Pi close on macOS |
| | `ps -Ao pid=,ppid=,rss=` on the agent's machine | While Agents lists detached agents, at most every 30 seconds |
| | `/usr/bin/osascript` with the alert text as an argument | Only with **Desktop notifications** on (macOS) |
| | Herdr's `knownAgents` check of installed agents, then the agents you start | When you open Teams, start a team or open New discussion |
| Files read | `~/.codex/state_5.sqlite` (read-only), `~/.codex/sessions/**`, `~/.claude/sessions/<pid>.json`, `~/.claude/projects/*/<session>.jsonl`, `~/.copilot/session-state/<session>/events.jsonl` | Only with **Local conversations** on, for the agents involved |
| | Terminal rows from Herdr (up to 3 hashed rows per bookmark; up to 3 shown lines with **Hover previews**) | Bookmarks always; previews only when enabled |
| | Up to 128 terminal rows to check for an empty Pi editor, without saving the text | When checking whether a graceful close is safe |
| Files written | A temporary per-process lock recording the process start time to prevent duplicate signals | During graceful Pi close; a timeout can leave the lock for a retry |
| | `data/herdr-watchdesk-history/` in the Herdr home: archive snapshots (private permissions) and short-lived `.request` files | Only when you save an archive or search history |
| | Herdr's localStorage for this mod (bookmarks, roles, pins, teams, folds) | Always |
| | Herdr's shared state (`shared.json`): reply titles, terminal and task IDs, saved scroll positions, hidden-space IDs, pins and the terminals being moved, so the close and history dialogs can read them. Other mods can read shared state | Always, while the sidebar runs |

## Install

Built against Herdr app 0.1.21. Open Herdr once so its bundled mods are present, then close the app before copying files.

From the extracted integrated distribution, use a maintained, security-patched Python (minimum 3.9). Run the check first:

```sh
python3 install.py --check
```

The check compares shell locations with an estimated minimal macOS GUI PATH, probes Apple developer tools, and locates optional reviewers without starting them. Use the same `--home PATH` for the check and install. Missing app folders or required tools produce a nonzero exit; optional agent availability and version advisories are informational. It does not test logins, Apple backports, model access or a running Herdr process. Do not share the output without redacting local paths.

If the shell and app differ, updating shell tools alone may not update Herdr. Check Apple Command Line Tools for `/usr/bin/git` and `/usr/bin/python3`; do not replace system executables or bypass Pi peer checks. For Pi, use its managed Node, Homebrew or an exact NVM default such as `v22.3.4` (format example, not a version recommendation). Use current patched CLI releases. Reviewers are optional. Nothing is downloaded by the installer.

For a fresh install:

```sh
python3 install.py
```

This copies the sidebar, tabs, Files and Git mods, the layout and its preview. The optional Pi companion is not installed. [Git review guide](prototypes/review/README.md). It does not touch `keys.json`. Use `--home PATH` if your Herdr home differs from `~/.config/herdr-app`, or set `HERDR_APP_HOME`. The installer refuses existing destinations.

Optional shortcuts: `python3 install.py --keys` also adds Cmd Shift I, J and E to `keys.json`, plus Watchdesk overrides for the default Cmd W and Cmd Shift W close commands. Custom bindings are preserved. Herdr then treats `keys.json` as yours and stops adding new default shortcuts to it on upgrades. The installer refuses a missing or symlinked `keys.json`. You can instead bind `herdr-watchdesk.inbox`, `herdr-watchdesk.next` and `herdr-watchdesk.reveal` by hand.

For manual installation, copy all four folders under `mods` and both files under `layouts` into the corresponding Herdr directories. By default, diffs open in the Git panel so the terminal stays visible. Use **Back** or **Esc**. For the center Reader, Review tab and **Expand**, bind Cmd W to `herdr-watchdesk.close-tab` and Cmd Shift W to `herdr-watchdesk.close-pane` in `layout:herdr-watchdesk`, as in `keys.json`. Watchdesk falls back to the panel if it cannot verify both shortcuts or detects conflicting native close bindings. Close the preview before editing bindings. Direct native close commands can still end a terminal; Watchdesk does not intercept them.

Restart Herdr and choose **Herdr Watchdesk** in Settings → Look. To verify from the Herdr home, run

```sh
herdr-app check mods/herdr-watchdesk
herdr-app check mods/herdr-watchdesk-tabs
herdr-app check mods/herdr-watchdesk-git
herdr-app check mods/herdr-watchdesk-files
herdr-app do layout.switch --name herdr-watchdesk
herdr-app status
```

For removal, switch to another layout and close Herdr. Run `python3 install.py --uninstall` with the same home. It moves the installed files, including any you edited, to a timestamped backup and removes only unchanged shortcuts installed by this tool. It preserves history, local preferences, visibility markers, review conversations and caches. Checkpoints, drafts and reviewer files may contain plaintext code. Uninstall is not a data eraser and does not remove a separately installed Pi companion. Manual installs require moving the same six paths aside and removing the bindings you added.

On macOS without the Command Line Tools, `/usr/bin/python3` is only an installer stub. Graceful Pi close, history and archives then stay unavailable until you install them (`xcode-select --install`). The sidebar works without Python.

## Optional Pi companion

Skip this for ordinary Git review, independent reviewers or manual **Copy & go to Pi**. Install only if you want verified delivery to a working Pi conversation, inline replies or correlated one-shot verification. The extension runs with Pi’s permissions and loads globally for that agent directory. Review the [companion code](prototypes/review/watchdesk-review/) first. Tested on macOS with Pi 1.11.0, the standard `/Applications/Herdr.app` and Apple Git and Python.

Wait for pending replies and verifications before restarting Pi. From the new distribution, choose **one** action and specify your existing Pi agent directory, not its `extensions` subfolder. These commands are separate from `--home` and never part of a Herdr upgrade.

```sh
python3 install.py --pi install --pi-agent-dir "$HOME/.pi/agent"
```

Replace `install` with `upgrade`, `rollback` or `uninstall` as needed. Start a new Pi terminal in Herdr in a Git checkout, or use `/reload` when idle, then **Recheck** in the review dialog. Only interactive Pi sessions in Herdr worktrees activate the bridge. No prompt is sent by installation. If a delivery is uncertain, inspect the original conversation before reloading or retrying.

The installer refuses unmanaged or edited copies. If installed manually, keep managing it manually or move the existing `watchdesk-review` completely outside `extensions` before a fresh install. A renamed folder there can still load. Code backups and `.watchdesk-review-install.json` stay in the agent directory outside discovery. If you manually moved a managed folder, restore the original unmodified folder before running the installer. If it is gone and there is no pending operation, move the orphaned receipt to a safe location outside the agent directory before reinstalling. This starts a new rollback history; old backups remain on disk but are no longer managed. If `.watchdesk-review-pending` remains after an interruption, inspect it alongside the current extension and `watchdesk-review-backup-*` before recovering manually. Uninstall does not touch CLI transcripts, preferences or Watchdesk conversations.

## Read a file

Open **Files** and select a text file. With the [Watchdesk close shortcuts](#install) enabled, it opens in a single read-only Reader tab beside the task. Selecting another file replaces the document. Click the task to return to your terminal, then the filename tab to resume reading. **↻** reloads from disk; the Reader does not watch the document.

Markdown (`.md`, `.markdown`, `.mdx`) opens in **Preview**. Select text, read tables and task lists, or click a web link to open it in your browser. Images and HTML appear as text. In the center Reader, follow relative links to Markdown files inside the current Files folder. Links like `#install` or `GUIDE.md#install` open a matching heading when it appears in the preview. Linked files require a POSIX shell on the project machine; symlinks are rejected. Choose **Source** for the original syntax, including literal image examples. Switching views does not reread the file.

The header shows the folder and file. Use **←** and **→** to revisit up to 20 files in this task and folder. Each visit rereads the file from disk and starts at the linked heading or the top. Opening another file after going back replaces forward history. Closing the Reader clears history.

- **☰ Contents** lists `#` through `######` headings outside fenced code. Picking one shows the preview from that heading onward. Use **↑** to see the full preview again. Heading jumps in the same file do not reread it.
- **⧉ Copy** offers the relative or absolute path, selected text, and complete fenced code blocks in the preview, labeled by language and starting line. In Source, copy the cursor line or selected range as a reference such as `src/state.js:42-68`. **Esc** dismisses the open menu first.

To keep large documents responsive, Preview shows up to 65,536 UTF-16 units or 1,600 lines, whichever comes first. A **Partial preview** notice points you to Source, which displays up to 400,000 UTF-16 units. Herdr's 1 MiB read limit still applies.

**Esc**, the Reader's **×**, Cmd W or Cmd Shift W dismiss the visible Reader without closing the terminal. If the close shortcuts are missing or conflict with native shortcuts, files open in the sidebar instead. Use **←** there to return to the tree. Herdr reads UTF-8 text up to 1 MiB; Watchdesk truncates the displayed source after 400,000 UTF-16 units.

## Review a change

![Git review with an illustrated sidebar: a question drafted on the new side of a split diff and six changed files.](git-review.png)

1. In a trusted checkout, open **Git** and click a file name, not its checkbox. The side panel starts in **Unified**. Choose **Split** for a side-by-side comparison. The center Review tab and its expanded view share a separate preference. Click the unchanged-lines row for context. In the center Review tab, **E** expands the diff. **N** and **P** move between changes, and **Esc** returns or cancels an editor.
2. Click or drag across lines on one side. Type a question such as “Should express delivery still cost $12 on orders over $50?” and choose **Save draft**. Use **Drafts** to check the recipient and preview the message. A shared worktree does not prove which agent made the change.
3. For a second opinion, choose **AI review…**, check the scope, reviewer and outgoing diff, then decide whether to start. Accepting a finding does not authorize edits. Sending a correction request requires separate approval. [Reviewer setup, scopes and verification](prototypes/review/README.md).
4. **Mark reviewed** tracks this version; it does not select it for commit. Use checkboxes for whole files, including both staged and unstaged edits. A folder checkbox covers its direct files. Folding does not deselect anything. Inspect the selected count before committing.
5. **Commit** is local. **Commit and Push** requires a supported same-name upstream and can include earlier unpushed commits. Check the remote if its push URL differs from its fetch URL. Filters or line-ending conversions may require a local commit instead. If the resulting commit differs from the selected contents or modes, Watchdesk skips the push. Inspect `git show <commit>` before acknowledging the warning. Acknowledging does not push. If the outcome is unknown, wait for hooks to finish, then check `git log -1` and `git status` before retrying.

## Project headers and colors

Open **Watchdesk settings → Watchdesk options in Look… → Project headers**. Balanced separates projects with 8 px gaps. Compact and Spacious adjust header density without changing tasks. Classic brings back the original tree. For finer control, choose Custom, then open **Watchdesk settings → Custom project headers…**. Adjust spacing, minimum height, corner radius, active accent width and background intensity. Choose **Reset → Apply** to restore Balanced dimensions.

Hover a project or move keyboard focus to it for **+** (new task), **×** (close) and **⋯** (menu). In a narrow sidebar use **⋯ → New task**. Grouped projects keep close in the menu. When the active project scrolls out of view, **↩** beside Settings returns to the active task. **Sticky project context** is experimental and off by default. It shows the current project name above the list when the header scrolls away.

Right-click a project → **Color…** to choose a theme color, an extended shade, a recent custom color or **Custom HEX…** (`#RRGGBB`). **Choose a distinct color** applies a suggestion that accounts for hidden assignments. **No color** keeps the project neutral. Automatic coloring applies to new projects after the first loaded snapshot on each machine. Turn it off in Look to assign colors manually.

Hiding a project preserves its assignment. A grouped header uses the first colored member in space order. Choosing a color on the group applies it to all visible members.

## Moving work

Drag a space or task to reorder it. Drag a local task or pane to another space to create a task there. Drop a pane onto a task in another space to add a split. Moving the last task out leaves a terminal in its original space when Keep spaces open is enabled. Split arrangements can change. Use the space menu to set or clear a color. In the Spaces sidebar, the space name, task names and tree guides share that color. Section headers and the current task are semibold. The active pane has a tinted background, a semibold title and a solid left bar, even while you hover over another row. With no space color, the theme accent marks the active path. A separate outline shows which row receives keyboard commands.

In the Watchdesk look, use the arrow on the left to fold a branch. If the branch contains the active pane, the bar stays on the folded row without the tinted background. A folded task previews its selected pane, but clicking **2 done** opens the oldest unread reply in that task. The **Done** badge replaces the extra “Turn complete” line on the agent’s own row.

**Move to…** (M) lists the destinations. Spaces with the same name also show their folder. If a destination’s folder changed while the list was open, nothing moves. The same applies when the move would now do more or less than its warning said, such as closing the space. The list then reopens with the new warnings.

Watchdesk saves pending move IDs, names and original locations locally. If a move times out, leave Watchdesk open for recovery. It also checks unresolved moves when the layout reopens. If Herdr reports a terminal is still detached, check its ID with `hc get --json ID` and verify that keep is enabled.

## A first review

1. Open a project and split a task into agent panes. Right-click each agent in Spaces, choose **Role or alias…**, give it a role and select a color. Press P on a selected row to pin it.
2. Right-click a project and choose **Start team…**, or open **Teams** and click **Start or edit teams…**. See [Teams](#teams) to create one. Pick a team, choose the space, add an optional prompt and click **Start team**. It opens fresh programs together in one new task. The task is called “<team> · starting …” until each pane is checked against the command it was started with, then it takes the team name. If anything else appears in the task, the launch stops and the toast names the task left open. Each prompted agent gets its role, instructions and shared task. Agents work independently. A partial launch leaves started panes open.
3. Collapse the project and click its horizontal task, including the currently active one. Herdr Watchdesk expands the path and scrolls to the focused pane. Click the triangle to fold without selecting. While a filter is typed, results stay open and folding is off. Use **Reveal active task** to locate a live archived task temporarily. A hidden project remains hidden and is located in Hidden Spaces.
4. Open **Agents** to see each live agent once by current state. Open **Inbox** to handle questions, permissions, failures and pending replies. Click the item to enter its pane or peek at a helper. A question offers **Quick reply**, an approval **Review**, and a failure or unclear wait **Inspect** (↩ on narrow screens). Each opens the live terminal over the current task. For a failed session that already ended, **Inspect** opens its saved reply when one is linked, otherwise a note that there is none. Finished agents have no button because they need nothing from you. In **Spaces**, each agent shows its own status. Fold a branch to see counts for working, waiting, failed and unread agents on that row. Hidden working helpers count toward their nearest visible parent. Click the **Done** count to open the oldest unread agent. Close the overlay when finished. N cycles through unsnoozed requests.
5. Use **Activity** for the latest change per agent grouped by team since you last opened Activity and up to 100 recent changes observed while Herdr Watchdesk was running. **History** opens snapshots and optional local transcript search. The status log and the conversation archive are separate.
6. Open the filter menu for quick filters, or type a query. Try `is:working`, `is:waiting`, `is:done`, `is:failed`, `is:idle`, `is:quiet`, `is:pinned` or `role:reviewer`. Combine them with a project name to narrow the results. **Done** finds unread completions; **Idle** finds live idle agents without an unread completion. Detached agents with unread replies appear under **Done** only when idle. Quick filters search every project in Agents. The quiet indicator measures time since a change in reported activity, title, turn or status. It cannot establish that work has stalled.

## Teams

The **Teams** dialog opens in the middle of the window from **Start or edit teams…** on the Teams page or **Start team…** on a space.

- Choose the space under **Start in**. **Starts in** shows the folder the new task will use. Programs are checked on that space’s machine.
- **New team** asks for a name, then one card per agent, up to eight. When your spaces are on several machines, pick one to list its programs. **Try again** repeats a failed check. Choose an installed program and optionally add a role name and instructions. Names hold 60 characters, instructions and the task 20,000. Longer text is refused, never cut.
- **Edit** changes a saved team. **Delete** asks for a second click.
- Right-click a task with agents and choose **Save as team…** to start from what is already running. Nothing is saved until you click **Save team**. It imports the agents that have their own pane, including ones a team started that have not reported yet, not helpers without a pane, even beyond eight (50 at most).
- **Start team** stays disabled, with the reason, when a program is missing on the chosen machine or cannot accept a task or instructions. It also waits while another team is starting.
- If a start is refused before its task is requested, the dialog reopens with your prompt. A team, space or folder that is no longer the same is left for you to choose again.

Open **Teams** to see one mission per visible task with agents. Expand a mission to see its members, including helpers. Its summary counts each agent once. Teams has its own folds. Settings → Look → Team rows switches between Auto (compact from four members except in Detailed), Compact and Full. Use Inbox for requests from hidden projects.

Role instructions are stored locally in plain text. Tasks are not saved to the template. Both are passed as process arguments and may appear in process listings, logs or agent history. Keep secrets out. Prompted launches support direct Claude Code and Codex commands, including Codex with --no-daemon. Unsupported launchers stop the team before it starts. Leave instructions and task blank for other installed programs.

## Keyboard

Single letters work when the sidebar has the keyboard, shown by an outline around the selected row. In an open right-click menu, only the letters shown beside its actions work. Key hints appear only where the key works. Clicking a row moves the keyboard to its terminal, so letters are typed there. Focus the sidebar with **Cmd Alt ←** or right-click a row.

| Shortcut | Action |
| --- | --- |
| Cmd W / Cmd Shift W | Close task / pane through Watchdesk |
| Cmd Shift I / J / E | Open Inbox / next request / reveal active task in Herdr Watchdesk |
| [ and ] | Cycle views, including Hidden Spaces |
| ↑ ↓ ← →, Space, Enter | Navigate, fold, expand, activate |
| / | Search |
| Esc | Close a menu or details, clear the filter, or return to the terminal |
| N | Next agent that needs you |
| ? | List the shortcuts |
| I, PgUp and PgDn | Inspect details and scroll |
| Shift F10 | Open the selected row menu |
| P, T, V, X | Pin, new task on project, split task, request close |
| Enter, K, P, X on a detached agent | Peek, reattach in a new task, toggle the Herdr pin, request termination |
| H | Conversation history |
| R | Rename a space, task or pane in Spaces or rename a hidden space |
| M | Move a local terminal or terminal-only task to another space |
| Alt ↑ / ↓ | Reorder spaces or sibling tasks within their pin group, when no filter or project focus is active |
| Z / Shift Z | Fold or expand the current project or all visible projects, when no filter is typed |

The Cmd bindings are optional (`install.py --keys`) and apply to Herdr Watchdesk only. Other platforms can bind the commands `herdr-watchdesk.inbox`, `herdr-watchdesk.next` and `herdr-watchdesk.reveal` in their layout section. Mod commands require a visible sidebar. The palette also exposes those commands.

## Profiles and privacy

Settings → Look offers Minimal, Watchdesk and Detailed. Watchdesk is the default on fresh installs. Choose French for sidebar navigation, status labels and common actions. Some dialogs, hints and settings remain in English.

- Herdr Watchdesk observes Herdr’s live metadata, including names, paths, activity reports and turn status. It stores local reply bookmarks, titles, pins, folds, roles, team program keys and manually entered role instructions, notification preferences and a bounded event log. Watchdesk keeps only the latest reply bookmark per agent. On upgrade, older bookmarks are discarded without a backup. If any lacked a matching read receipt, a single warning remains. It protects the session from idle cleanup even after you read the latest turn. After checking the conversation in your agent CLI, choose **Watchdesk settings → Acknowledge older replies…** and select the agent. This clears only its older warning, not the latest reply. The option appears only when needed. CLI transcripts and manual archives are unchanged.
- Saved state stays under Herdr's 1 MiB storage limit. When it grows, Watchdesk drops only data it can rebuild: the event log and ended sessions without replies. Unreviewed replies and their scroll positions, teams, instructions, roles, pins and hidden spaces are never dropped. If the state still does not fit, a notice appears and changes stay in memory.
- Hover previews are off by default. Enabling them shows up to three nonempty lines from the last eight local rows and may reveal secrets. This excerpt is not written to the status log. Position bookmarks may hash a few rows to verify scrollback.
- Local conversations are off by default. When enabled and requested, Python helpers can read local Codex, Claude and Copilot history under the home directory. History search can cover multiple projects. Optional archive excerpts can include up to 128 terminal rows. Remote provider files are not read. The single-reply Codex reader passes the directory, title and timestamp to a local Python process.
- Archives are unencrypted JSON under `data/herdr-watchdesk-history`. Review the snapshot before saving. Delete an entire snapshot from its message reader with a second confirmation. The original provider files remain. Archived tasks can keep running. Hiding a project does not mute it.
- In-app alerts, sound and macOS notifications are opt-in. Private notifications omit project names by default. Turning privacy off can expose names on screen and in local process arguments. Desktop notifications use `osascript`. No external service or API key is required by Herdr Watchdesk. Agents you start use their own settings.
- Live tracking requires Herdr reports. An agent can omit the question, model or activity. In that case inspect its terminal.
- Codex can queue a question while background work continues. If Herdr still reports **Working**, the blinking Codex title (`[ ! ] Action Required` or `[ . ] Action Required`) keeps the agent in **Needs input** until the marker clears. Use **Inspect** in Inbox: the title alone doesn’t distinguish a question from an approval. Ordinary questions in replies don’t trigger alerts.

## Verification and distribution

Run the following from this folder on macOS with Node 22.14 or newer and Python 3.

```sh
node --test tests/focus*.test.mjs
python3 -B -m unittest discover -s tests -p 'test_focus*.py'
python3 -B -m unittest test_install
```

The host tests simulate Herdr calls, including team starts, remote addresses and 50, 100, 200 and 500 agents. The horizontal task tests simulate macOS, Linux and Windows. Linux containers also cover the sidebar, local Python helpers and installation. These tests do not measure GPU time or certify a native Windows, Linux or remote installation. Python archive tests use temporary fixtures and POSIX permissions. On systems without private POSIX storage the archive can be unavailable. The sidebar works independently.

Before distributing a ZIP, run `python3 -B tests/test_focus_release_privacy.py --zip /path/to/Herdr-Watchdesk.zip` from the **source checkout**. Review changes to `tests/release-files.txt` individually. Run it on the build machine with the same Git version. The ZIP must match `git archive` of local HEAD byte for byte. The check rejects unexpected files, links, changed media and some common credential and workstation-path patterns. It cannot detect every secret. Review the screenshot, animations, video, audio and metadata separately before updating the media hashes. Archive exclusions do not remove anything from public Git history.

## Known limitations

Herdr stops any mod render that takes longer than 50 ms of wall-clock time. With many agents on a busy Mac (Low Power Mode, heavy load, or Herdr in the background), the sidebar can occasionally show Herdr's "interrupted" notice for a moment. The last good frame stays on screen, nothing is lost, and the next render clears the notice.

## License and origin

Apache License 2.0, see `LICENSE`. The layout started as a copy of Herdr's `main` layout and `mods/herdr-watchdesk-tabs` as a copy of Herdr's `sheet-tabs` mod, both from Herdr app 0.1.21 (Apache-2.0). `mods/herdr-watchdesk-files/main.js` is also modified from Herdr's Files mod (0.1.21, Apache-2.0). The derived mods identify these changes in their headers. Herdr ships no NOTICE file.

Keep the distribution separate from the live Herdr home. Never include a live data directory, private settings or a screenshot of real terminal content.
