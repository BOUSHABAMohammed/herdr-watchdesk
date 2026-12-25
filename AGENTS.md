# Herdr Watchdesk

Work in the Git checkout. Run commands from the repository root. The local
companion guide is `~/.config/herdr-app/release/DEVELOPMENT.md`.

## Next release: daily beta

- Work directly on `feature/git-review-prototype` for all upcoming features,
  fixes and tests. This is the integration branch for the next release, not a
  throwaway prototype. Do not start new work from `main` during this cycle.
- The maintainer uses `herdr-watchdesk-beta` daily. It is a live layout, not
  the disposable preview. Test in isolation first. For an approved beta update,
  back up the affected beta files, preserve beta-specific IDs, paths and state
  keys, check the staged mods and verify the running layout and errors afterward.
  Do not use the stable installer to update beta.
- At feature freeze, create the release candidate from the tested integration
  commit and update this note. Keep `main` and the stable installation unchanged
  until the maintainer approves promotion. Publishing requires separate approval.

## Protect the everyday installation

- Keep development, preview, packaging and publishing separate from installation.
  Never update the everyday installation unless the user explicitly requests it.
  The release output directory below is separate from the live layout.
- Leave live mods, layouts, shortcuts, settings, shared state, history and sessions
  untouched. Never run a bare `install.py` or `install.py --uninstall` for testing.
  Never restart or stop the user’s Herdr core.
- Use only disposable test spaces and terminals that you created. Preview state
  can persist across launches. Never assume a focused pane is a test target.
  Avoid unscoped `hc` and `herdr-app do` commands. Changing only `HERDR_APP_HOME`
  does not isolate the core.
- Keep agent cleanup manual. Revalidate identity, activity and unread state before
  closing. Never automatically terminate working, waiting or unread sessions.

## Develop

1. Inspect `git status -sb`, `git remote -v` and the current branch. Preserve
   unrelated changes. Follow the next-release branch policy above. If another
   session has work in progress, coordinate before switching branches or editing
   the same files.
2. Before committing, check `git var GIT_AUTHOR_IDENT` and
   `git var GIT_COMMITTER_IDENT`. For the maintainer, both should use
   `BOUSHABAMohammed` and `15806599+BOUSHABAMohammed@users.noreply.github.com`.
   Resolve mismatches locally. Never change global work credentials.
3. Edit `mods/herdr-watchdesk/` for the sidebar, `mods/herdr-watchdesk-tabs/`
   for tabs and pane controls, and `layouts/herdr-watchdesk.json` for layout
   options. See `RECIPE.md` and `GUIDE.md`. Consult the installed `herdr.d.ts`
   and `gpui-kit.d.ts` for the actual native APIs. Keep methods focused and add
   regression coverage under `tests/`.

## Test locally

Use the Mac’s local helper, `~/.local/bin/watchdesk-dev`. It is outside the repo.
Run it from a normal terminal in the checkout, outside the preview environment.

```sh
watchdesk-dev test
watchdesk-dev preview
```

`test` runs the Node and Python suites, stages the installer in a temporary
directory and checks both mods. `preview` launches a separate window with the
working files, including uncommitted edits. It uses `~/.cache/wd-dev/app`,
separate HOME and XDG paths, and core session `watchdesk-dev`. This separates
sessions but does not restrict filesystem access for programs you launch.

From a second terminal in the checkout, run `watchdesk-dev refresh` after edits
and `watchdesk-dev status` to check the layout and errors. Refresh may leave old
files after renames or deletions. Check the preview copy. Exercise changed UI
paths in the preview, including hidden spaces, cancellation and last-tab behavior
when relevant. Native checks alone miss deferred rows and interactions. Close
only your disposable sessions when finished.

Record the exact preview sandbox and terminal IDs created during each native
check. Before declaring testing complete, run `watchdesk-dev audit` (or
`watchdesk-dev audit /absolute/path/to/.cache/wd-dev` for a temporary HOME).
The helper also compares terminal records when `preview` returns. A window
closing does not prove the terminals exited. Report remaining test terminals,
foreground PIDs and review state, or explicitly report an incomplete audit.
Recheck ownership, activity and unread results in that same preview before any
manual close. Ask for confirmation for unread or uncertain sessions. Never
infer ownership from the audit delta or delete the sandbox while terminals
remain. Re-run the audit after manual cleanup.

If the helper is missing, run the portable tests below. Report any unverified
native checks. Never fall back to testing in the everyday window.

```sh
node --test tests/focus*.test.mjs
python3 -B -m unittest discover -s tests -p 'test_focus*.py'
python3 -B -m unittest test_install
```

## Prepare a release

- Update version links in `README.md` and `GUIDE.md`, add `## vX.Y.Z` to
  `CHANGELOG.md`, and review upgrade notes, screenshots and demo accuracy.
  Commit only intended files. Review `git diff --check origin/main` and both
  identities in `git log origin/main..HEAD --format='%h %an <%ae> %cn <%ce> %s'`.
- Fast-forward the reviewed feature into current local `main`. Resolve divergence
  before proceeding. From a clean checkout, set `version` to the intended new
  tag and run the following in the same shell.

```sh
out="$HOME/.config/herdr-app/release/${version:?Set version to vX.Y.Z first}"
watchdesk-dev test && watchdesk-dev package "$version" &&
  python3 -B tests/test_focus_release_privacy.py --zip "$out/Herdr-Watchdesk.zip"
```

The helper packages tracked files from HEAD into a new directory. Never use the
legacy `release/build.py`, which reads live files. Inspect the ZIP contents and
test installation in a disposable home. Write `$out/RELEASE-NOTES.md` with
upgrade steps and the ZIP checksum from `SHA256SUMS`. Show the final changes,
test results, limitations and notes to the user before publication.

## Publish only with explicit user approval

Verify the remote is `BOUSHABAMohammed/herdr-watchdesk`, the tag is unused
locally and remotely, and the candidate is still the reviewed commit. Use the
same `version` and `out` values as above. For a stable release, run the following.

```sh
(
  set -e
  test "$(git branch --show-current)" = main
  test -z "$(git status --porcelain)"
  test "$(git rev-parse HEAD)" = "$(cat "$out/COMMIT")"
  test -s "$out/RELEASE-NOTES.md"
  test "$(gh api user --jq .login)" = BOUSHABAMohammed
  (cd "$out" && shasum -a 256 -c SHA256SUMS)
  git tag "$version" HEAD
  git push --atomic origin main "refs/tags/$version"
  gh release create "$version" --verify-tag --latest \
    --title "Herdr Watchdesk $version" --notes-file "$out/RELEASE-NOTES.md" \
    "$out/Herdr-Watchdesk.zip" "$out/Herdr-Watchdesk.mp4"
  gh release view "$version" --json url,author,assets,isDraft,isPrerelease
  verify=$(mktemp -d)
  gh release download "$version" --dir "$verify"
  (cd "$verify" && shasum -a 256 -c "$out/SHA256SUMS")
)
```

If publication stops partway, inspect GitHub and resume only the missing steps.
Never force-push or move a published tag as part of a normal release. Report
the release URL and verification results. Publishing leaves the live app alone.
