# Herdr Watchdesk

See which coding agents need you without opening every terminal. Watchdesk is a [Herdr](https://herdr.dev/) layout with four mods: a project sidebar, task tabs, a read-only file browser and Git review.

[Download v0.1.0](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v0.1.0/Herdr-Watchdesk.zip) · [Watch the 36-second demo](https://github.com/BOUSHABAMohammed/herdr-watchdesk/releases/download/v0.1.0/Herdr-Watchdesk.mp4) · [User guide](GUIDE.md)

![Open a Done reply, review a change and start a follow-up task. Simulated agent activity.](workflow.gif)

## Install on macOS

1. Open Herdr once, then quit it. Extract the ZIP.
2. In the extracted folder, run `python3 install.py --check` with a maintained Python 3 release (3.9+).
3. For a fresh install, run `python3 install.py`. Already using Watchdesk? [Read the upgrade notes first](GUIDE.md#upgrade-watchdesk).
4. Reopen Herdr and select **Settings → Look → Herdr Watchdesk**.

Prefer your current layout? [Add just the sidebar](https://github.com/BOUSHABAMohammed/herdr-watchdesk/tree/v0.1.0/sidebar).

Git review works locally. Optional AI reviews send selected code to your provider and may incur charges. [Privacy](GUIDE.md#what-it-accesses) · [Shortcuts and removal](GUIDE.md#install) · [Apache 2.0](LICENSE)
