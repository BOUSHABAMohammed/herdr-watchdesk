# Watchdesk Sidebar

Add Spaces, Agents, Inbox and Teams to an existing Herdr layout. This is the same sidebar as [Herdr Watchdesk](../README.md), without the task strip, Files or Git review.

![Illustrated sidebar showing an active task, a folded project and a Done reply.](preview.png)

The sidebar uses Balanced project headers by default. Right-click a project → **Color…** to set or clear its color. For the same header controls in Look, copy the `project_headers`, `project_folders`, `project_highlight`, `auto_project_colors`, `project_return`, `sticky_projects` and `row_actions` option definitions from the [full layout](../layouts/herdr-watchdesk.json) into your host layout’s `options` object.

## Add to a layout

1. Quit Herdr and back up your layout. Copy `mods/herdr-watchdesk` from this folder into your Herdr home's `mods/`. Never overwrite an existing mod. If you already installed the full layout, reuse its copy instead.
2. In a copy of your layout, use the following child in a horizontal row beside the work area. Replace the existing sidebar block if present; keep just one `sidebar` ID.

```json
{"id":"sidebar","type":"block","min":212,"max":600,"size":{"px":300},"content":{"mod":"herdr-watchdesk"}}
```

3. From the Herdr home, run `herdr-app check mods/herdr-watchdesk`. Reopen Herdr and select the edited layout. Press **?** with the sidebar focused for shortcuts. No changes to `keys.json` are required. Native close shortcuts stay native.

Use trusted projects. The sidebar can run local tools, launch agents and access session data. [Access and privacy](../GUIDE.md#what-it-accesses) · [Behavior and dependencies](RECIPE.md)

The sidebar shares its saved state with the full layout. To switch from a manual copy to the complete installer, quit Herdr and move the manual mod folder aside first. To remove the sidebar, restore your layout and remove only a manual copy that no other layout uses.
