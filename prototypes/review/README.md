# Watchdesk Git preview · review and selected-file commits

The staging script adds a `review-stack` and replaces the Changes block only in a disposable layout. The shipped layout and installer are unchanged. `mods/herdr-watchdesk-git` reads Git on the focused machine from the active pane's folder. The visible panel refreshes every four seconds or on Refresh. Browsing and selecting files do not stage or commit them. Explicit commit, push and review submission actions are described below.

Open **Git** on the right in a disposable worktree. Collapse folders or choose a changed file. Mixed edits share one checkbox with two separate views: Staged compares HEAD with the index, Unstaged compares the index with the working tree. The summary counts unique paths and sums tracked edits across both comparisons, not the net diff against HEAD. Untracked files are read only when selected or rechecking a review. Additional rows load in groups of 150.

The temporary Review control appears after selecting a file; it is not a task. Another selection reuses it. When review is visible, the layout’s untargeted Cmd-W and Cmd-Shift-W close the review instead of the hidden terminal. Selecting the task tab leaves the preview available. **Split** keeps old and new versions in equal-width columns, wraps long lines and emphasizes the changed part of paired lines. **Unified** restores a single column. Click a folded row to reveal the unchanged code or hide it again. **Expand** (E) opens the same snapshot and folds in a larger dialog. Previous/next (P/N) follows the sidebar order including staged and unstaged versions separately. Reselect a file to reread it after edits.

**Mark reviewed** stores Git's full object IDs and mode metadata for this machine, worktree, branch, HEAD, comparison and path. The preview rechecks the patch before marking. The visible panel rechecks up to four marks per refresh and drops stale ones. Up to 256 marks are retained. Selection metadata and view preference are shared through the disposable app's persistent storage, not patch text. Truncated previews, conflicts, binaries and changes without full object IDs (such as pure renames) do not offer a review checkmark.

The viewer renders visible rows only. It caps input at 20,000 lines or 1,000,000 characters and stops before lines longer than 8,000 characters. Large Git output is also subject to Herdr's 8 MiB limit.

## Review and delivery

Click or drag over code on one side to open an inline editor. Drag in either direction for up to 50 lines, stopping at folded sections. Use **Add** to save or **Cancel** to dismiss. Use **File comment** for general feedback. These actions require a complete text diff with Git object IDs. Click a saved comment to edit or delete it. The sidebar count and **Review** open a batch covering all files in this space, machine, worktree and branch. Staged and unstaged comments remain separate. Saved drafts include the comment, paths, line anchors and Git IDs in the preview app's local shared state. Code excerpts are rebuilt from Git, not persisted. Switching files or leaving the expanded editor can store unfinished inline text in shared state, keyed by worktree, space, branch, path, comparison and diff version. Add or Cancel clears that pending text. Optional submission instructions are not saved.

Review lists your comments. **Preview** shows the message including relevant lines (up to 1,200 characters per comment). You can add instructions or copy it. The recipient is asked to answer questions without editing unless changes are explicitly requested. **Recheck** after editing. If HEAD or an affected file changed, remove the outdated draft and comment again on the new diff; there is no silent relocation. The Copy fallback can include unverified drafts without their code excerpts.

Check the named **Send to** button and click once to submit. The current task's agent is preferred, otherwise a sole matching agent can be suggested. Ambiguous worktrees require choosing an agent. A busy task is not silently replaced by another recipient. Watchdesk rechecks the worktree, message, drafts, terminal identity and idle state. Local Pi uses the companion described below. Other verified idle agents use `hc send --if idle`. It does not start agents, force input, or submit automatically. Messages over 8 KB or containing unsafe control characters are copy-only. While the transport is pending, unlocking is disabled. If delivery is uncertain, drafts stay locked until you check the recipient's conversation and explicitly unlock them. After an interruption allow at least two minutes for the pending lease to expire. A successful send means the transport reported success, not that the agent acted on the request. Test with mock transport or a disposable agent only.

### Independent review (local, manual)

Choose **AI review…** or **New review…**. Choose a scope, then **Check scope**. No comments are required. The confirmation shows the provider/model, requested Pi effort, custom instructions and outgoing files.

**Reviewer…** opens Pi reviewer settings. The default is `anthropic/claude-opus-5-6` at high effort. Search the models available to your local, extension-disabled Pi and choose an effort supported by that model. **Reload models** refreshes the offline catalog after you change Pi login or configuration. The reviewer can still fail if the provider is unavailable. Add optional instructions (up to 2,000 characters) to focus the review, not to grant tools or change the result format.

**Use reviewer for this worktree** remembers a copy for this local worktree across branches. To reuse it elsewhere, enter a name and **Save preset** first. Up to 16 named presets can be shared across projects. Selecting a preset loads a copy into the editor. Saving, updating or deleting a library entry does not change any worktree's active copy or an existing reviewer task. Select the built-in **Opus review** and apply it to restore the default. Presets and worktree preferences, including instructions, are stored unencrypted in app shared state. Do not put credentials in them.

- **Uncommitted** includes staged, unstaged and untracked text. Optionally select **Save review checkpoint** before starting. This saves the whole worktree baseline locally, including excluded files, not just the outgoing diff. It is saved before launch and can remain even if the review fails.
- **Selected files** uses a separate selection from the commit checkboxes. A mixed file includes both versions.
- **Branch** compares the current branch with a searchable local or remote-tracking target. Only changes from the unique merge base to HEAD are sent (`git diff <target>...HEAD` semantics). The previous target is remembered per worktree and source branch. Otherwise the picker suggests the repository-local `watchdesk.reviewTarget` (a full ref such as `refs/heads/trunk`), then a valid `origin/HEAD`. Missing targets require a new choice. Shallow histories, detached sources and missing or multiple merge bases are refused.
- **Commit** accepts a full or unambiguous abbreviated commit ID (at least seven hex digits). Merge commits compare against the first parent and roots against the empty tree.
- **Since review** uses a saved checkpoint, not the time of the last model response. Switch to the checkpoint comparison, then choose Review there. Return to **All changes** for the other four scopes.

Branch and commit reviews exclude uncommitted changes, work even on a clean tree and open pinned read-only diffs via **Browse comparison** or **Diff**. Previous/next navigates the pinned comparison, not the working tree. Historical renames appear as deletion/addition. Watchdesk never checks out a target. Remote-tracking refs may be stale. **Fetch target** explicitly requests an update to the selected tracking ref, not a push. It does not request a forced update. Check for a rewritten or deleted upstream if fetch fails. Refresh and start a new review when the source or target moves.

**Preview** shows the frozen diffs. Read them before **Start review**: the model receives paths and context (five surrounding lines plus Git hunk headers), not agent authorship or full repository context. Credential detection is heuristic and **can miss secrets**. Binary, potentially sensitive, nested and unsupported entries can be excluded; check the list. A deleted sensitive file can also exclude additions that could be renames. Resolve conflicts first. Limits: 60 entries, 96,000 diff characters. Capture rechecks revisions but is not atomic; pause concurrent edits.

Start opens a separate background task using `~/.pi/agent/bin/pi` (Pi 1.11.0). The helper checks the actual provider, model ID and effort in that Pi RPC process before writing the frozen prompt. If Pi fuzzy-matches a different model or clamps effort, the request stops without sending the diff. The model receives no tools, project extensions or implementer conversation. **Cancel** interrupts the current review; it cannot withdraw submitted data or charges. **Open reviewer** shows the report and accepts follow-up questions about that snapshot. Each follow-up uses the same frozen reviewer settings and resends the custom instructions, frozen changes and recent discussion. Enter `/exit` to finish. This workflow does not require the companion below.

Click a finding in the sidebar or diff to accept or dismiss it. Neither action sends instructions or changes files. The visible Git panel checks for outdated reviews on refresh. An incomplete response is not a clean review. A new review replaces the previous findings and decisions for this space, worktree and branch. Checkpoint reviews are kept separately per checkpoint. Findings may quote code and persist unencrypted in shared state, terminal history and the private app cache (`cache/watchdesk-independent/`). The reviewer removes the input on pickup; interrupted launches can leave snapshot data behind.

### Discuss and request fixes

1. Open a finding from the sidebar or inline diff. **Discuss #N** opens the verified reviewer task without typing into it. Ask a question using that number, for example `Why is #2 a regression?`. The reviewer sees its frozen comparison, not subsequent edits. If you closed that task, the stored report remains available but discussion is no longer live.
2. **Accept** records that a finding is valid; **Dismiss** sets it aside. Neither grants permission to edit. You can undo either decision until a request is sent.
3. Choose **Send fixes…** and check the accepted findings to include. Read the exact outgoing message and named recipient. Shared worktrees do not establish authorship. Watchdesk prefers the original task where it can verify it; a changed or unverified conversation can require explicit selection. If the target is busy, wait and **Recheck**. Pi delivery requires the companion below. The reviewer is never a correction recipient.
4. Only the final **Send … to …** button submits. Watchdesk checks the reviewed versions, live file bytes and executable mode, recipient worktree and conversation again. Historical fixes require the reviewed commit to be in the current history with the same affected paths. Staged changes with different unstaged content, symlinks, line-ending conversion or filters may prevent delivery. Review the current working changes instead. Select fewer findings if a batch exceeds 8 KB.
5. **Requested** means delivery was acknowledged, not that the defect was fixed. Review corrections manually. If delivery is uncertain, use **Check delivery**, inspect the conversation and confirm receipt or non-receipt explicitly. There is no automatic retry, verification, commit or push. A pending request locks the review against replacement until resolved.

### Local Pi companion (macOS, Pi 1.11.0)

The optional `watchdesk-review/` directory is a Pi extension, not a Herdr mod. Place the complete directory in the test home's `.pi/agent/extensions/`, then use `/reload` in the target Pi TUI. A previously open review dialog needs **Recheck**. The extension starts only in Herdr terminals in Git worktrees. It requires the standard `/Applications/Herdr.app` installation, `/usr/bin/python3` and `/usr/bin/git`. Remove the extension folder and reload to disable it.

A private Unix socket in `~/.cache/watchdesk-pi/` connects a verified Herdr helper to the foreground Pi process. Treat locally installed Herdr mods and Pi extensions as trusted. The helper briefly reads the review from a private app cache outbox, unlinking the file on open. Interrupted transfers can leave unencrypted text there; subsequent successful probes sweep abandoned requests older than ten minutes. The bridge checks the terminal, Git root, Pi session and conversation position, refuses busy sessions, extension prompts, queued messages and nonempty editor text, and never types into a terminal. It uses `pi.sendUserMessage` and confirms the matching user entry, not model completion. If the receipt is uncertain, check the conversation manually before unlocking or reloading Pi. No automatic resend. With no bridge, use **Copy & go to Pi** and check the prompt before pasting.

## Commit selected files (local branches only)

In All changes, check files and enter a message. **Commit** uses Git’s whole-file `--only` mode, including both staged and unstaged edits to each selected path. Unselected index entries are not included. Selected new files require intent-to-add; a failed hook may leave that marker. Handle case-only renames, replacements at a staged removal and paths with no net working change separately. Selection checks detect intervening edits but cannot lock out writers. Commit while agents are idle. Review the result before retrying any interrupted operation.

**Commit and Push** shows the configured upstream for confirmation. It pushes the new commit and earlier unpushed history, never force-pushes and does not create a tracking branch. A rejected push leaves the local commit intact. These actions require Python 3 and Git. Test only in disposable repositories with local test remotes.

## Review checkpoints (local worktrees)

1. Before asking an agent to make fixes, use **Git → ••• → Save checkpoint…** and confirm. This immediately opens the new comparison. Switch back to All changes to send existing drafts.
2. Choose **Since review** to compare the worktree now against that snapshot. Only net changes appear, including later commits on the same branch and new non-ignored files. Staging by itself is not an edit. Renames appear as deletion + addition. This comparison covers all writers, not just the selected agent. Choose **All changes** for normal staged/unstaged review.
3. Marks and drafts are separate for each comparison. The progress counter counts change entries; a staged and unstaged pair is two entries in All changes. Resolve any Since review drafts before using **Clear…** to remove the checkpoint. Save a new one for the next round. There is one checkpoint per local worktree, space and branch.

Checkpoints require Python 3 and Git. The helper writes an independent private Git index and objects in the disposable app's `cache/watchdesk-checkpoints/`, referencing the project's existing objects for committed content. It never updates the project index, refs, object store or files. The cache can contain **unencrypted copies of changed and untracked files**, including secrets. Clear it when finished. A missing cache or pruned base can require starting over. Dirty paths are limited to 2,000 entries and 32 MiB per tree. Conflicts, dirty nested repositories, special files, changed paths with clean filters (including LFS) and remote spaces are not supported for checkpoints. Untracked symbolic link previews use `readlink` and Python 3 on the worktree machine. Detached HEAD uses one checkpoint identity per space and worktree across commits. Save while the worktree is quiet; this is not an atomic filesystem snapshot.

## Reproduce on the development Mac

From the worktree root, with the normal development helper on PATH:

```sh
base=$(mktemp -d /tmp/wd.XXXXXX)
python3 -B prototypes/review/stage.py "$base/p"
printf 'Disposable preview home: %s\n' "$base/p"
HOME="$base/p" watchdesk-dev preview
```

Use a short path to fit macOS socket limits. Staging refuses any existing home. From another terminal use `HOME="$base/p" watchdesk-dev status` with the printed path. The helper refreshes only the two standard mods; start a fresh probe home after changes to the fixture or layout. Do not install this layout or run a community installer.

Create a new disposable task in this **probe window only**. Run `python3 -B /absolute/path/to/prototypes/review/stream.py "$HOME/sizes"` there with a fresh log path. The fixture prints numbered frames on the alternate screen for about a minute and logs its PID and terminal dimensions on entry, resize and exit.

- Alternate between Review and Task 50 times. Check for matching PID and geometry, no tiny resizes, continuous output, original scrollback, and the same task and pane when returning.
- Try Git → a changed file → Expand → Escape. The same file should remain visible. Escape again should return to the task. The probe command `herdr-watchdesk-git.inspect` samples keyboard focus into the header; `focused_pane` alone is not a keyboard test. Never use unscoped app commands.
- Before moving to production, test real pointer/keyboard events, no input reaching the hidden shell, task switching, last-task exit, reload and narrow windows. Use a freshly staged probe to test the layout-scoped keys.

## Community sources

- [Reviewer](https://github.com/vytasgavelis/herdr-reviewer/tree/01e6d108a8fcc6aeaa07df5c068af59bdd642117): The tokenizer and theme palette are vendored unchanged with their MIT license and source revision under `mods/herdr-watchdesk-git/reviewer/`. The row parser, split alignment and review tracking are Watchdesk-specific.
- [Code Review](https://github.com/sangit0/herdr-code-review/blob/677c8e0d9217e8a2faa921f03acfe85b39e4965d/mods/tabbed-changes/tabs.js): showDiff reuses a native tab or split per space. A native tab would participate in task lifecycle; the experiment avoids creating one.
- [OmniDiff](https://github.com/verte21/herdr-omnidiff/blob/a26ae4564876c649ab3c56a276e82ac6c4ac0d03/mods/omnidiff/main.js): adapts sidebar/list rendering to wide mode. For this preview the bounded patch and selection are passed directly to the dialog so changes on disk do not shift the expanded view.
