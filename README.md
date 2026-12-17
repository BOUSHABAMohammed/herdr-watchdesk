# Herdr Supervisor

See which coding agents need you across all your projects. Reply from **Inbox** without switching tabs, then return to the work you were watching.

[Download v1.0.0](https://github.com/BOUSHABAMohammed/herdr-supervisor/releases/download/v1.0.0/Herdr-Supervisor.zip) · [Watch the 28-second demo](demo.mp4) · [Full guide](GUIDE.md)

![Herdr Supervisor showing Teams, Agents and Inbox with simulated projects](preview.png)

- **Spaces** lets you drag running local tabs and panes between projects, pin important work, and color or fold groups.
- **Agents** shows who’s working, waiting or finished. Unreviewed replies stay bookmarked.
- **Teams** lets you save a group of agents with roles and instructions, then launch it again.

## Install

1. Open [Herdr](https://herdr.dev/) once, then quit it.
2. Extract the release ZIP. In the extracted folder, run `python3 install.py` with Python 3.9 or later.
3. Reopen Herdr and select **Settings → Look → Herdr Supervisor**.

The installer preserves existing shortcuts. See the [installation guide](GUIDE.md#install) for optional shortcuts, manual setup and removal.

## Make it yours

In **Settings → Look**, choose **Minimal**, **Supervisor** (default) or **Detailed**. Toggle horizontal tabs, nested agents, status counters and notifications. Choose English or French for the sidebar.

In **Spaces**, press **R** to rename, **M** to move, **P** to pin or **Z** to fold. Right-click a space to change its color.

Terminal previews and local conversation access are off by default. Archives are stored locally as unencrypted JSON. [What Supervisor accesses](GUIDE.md#what-it-accesses) · [Apache 2.0](LICENSE)
