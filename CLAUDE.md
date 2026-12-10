# CLAUDE.md

Notes for working in this repo. Launching and testing the app is covered by
the `/verify` skill (`.claude/skills/verify`).

## Leave a local server running

When you finish a turn with changes the user could test in the app, leave a
local server running on the latest build. Rebuild first (`python
tools/build_site.py`, adding `--skip-wasm` if no Rust changed), then start
`python tools/serve_site.py 8791` in the background. Give the user the URL
(`http://localhost:8791`). If a server is already running on that port,
reuse it instead of starting a second one.

## Deploys

Pushing to `main` deploys straight to Cloudflare Pages. Work on a branch and
merge into `main` only when asked. Experimental branches are merged with
`--no-ff`.

## Desktop releases

`py tools/release.py --notes docs/release-notes-X.Y.Z.md` builds the site and
the signed Tauri installers, then creates a **draft** GitHub release with the
MSI, the setup exe and `latest.json`.

1. Merge the work into `main` and push it.
2. Bump the version in `rust_parser/tauri/tauri.conf.json`,
   `rust_parser/tauri/Cargo.toml` and the `sav_tauri` entry of
   `rust_parser/Cargo.lock`.
3. Write `docs/release-notes-X.Y.Z.md` in the style of the earlier ones. End
   it with a `{CHECKSUMS}` placeholder; the script fills it in.
4. Commit and push. The script refuses to run unless HEAD is `origin/main`
   and the tree is clean.
5. Run the script. Publishing the draft makes it Latest, and every installed
   app then auto-updates to it, so publish only when the user says so.

The GitHub API sometimes returns HTTP 500 even though the request worked. If
a create, upload or publish call fails, check the release's current state
with `gh release list` / `gh release view` before retrying, or you may end up
with a duplicate draft.

## Game data archive

Nothing under `game_data/generated/` is committed. CI and `build.sh` download
a published `game-data-vN` release instead. When a generated file is added or
changed:

1. Pack the archive: `py game_data/package_game_data.py pack <zip>`.
2. Publish it as a new `game-data-vN` release. **Never mark it Latest**: the
   Tauri desktop app auto-updates from the Latest release. Mark it as a
   pre-release, or create it with `--latest=false`.
3. Point both jobs in `.github/workflows/ci.yml` and `build.sh` at the new
   URL, and update `GAME_DATA_SHA256` in `build.sh`.
4. Also bump `key: game-data-vN` in both of CI's cache steps. Otherwise a
   cache hit keeps restoring the old data and silently skips the new
   archive.

Make new generated files optional at build time, the way `core/build.rs`
handles `world/water.json`: copy the file into `OUT_DIR` if it exists, and
write an empty fallback if it doesn't. Then builds against an older archive
still compile.

## Adding a save query

A new query over the loaded save has to be wired through every layer:

- `rust_parser/core/src/mapdata/queries.rs`: the query itself
- `rust_parser/wasm/src/lib.rs`: the browser session method
- `rust_parser/tauri/src/session.rs` and `main.rs`: the desktop command,
  including the `generate_handler!` list
- `map/static/map/worker.js`: the op switch, and the protocol comment at the
  top
- `map/static/map/save_client.js`: the Tauri `invoke` switch and the public
  `request` API

## Adding a tool panel

- Add a body-level panel in `index.html` (copy an existing `toolPanel`).
- Add its id to the pre-adopt list in `panels.js`.
- Add a row to `TOOLS` in `tools.js`, and an entry to `TOOL_ENTRIES` in
  `finditem.js` for the search bar.
- Tool scripts load before `tools.js`, so look up `Tools` at click time
  (`function() { Tools.openLauncher(); }`), not at load time.
- Register a teardown with `Panels.registerTool` so map overlays go away when
  the panel leaves the dock. If the panel caches per-save results, reset them
  from `Filters.build` / `Filters.clear`.
- Add a topic for it to the "How to use" guide (`CATEGORIES` in `help.js`).

## The "How to use" guide

`map/static/map/help.js` holds the guide's text as data. Its screenshots in
`map/static/map/help/` are captured by `python tools/help_shots.py` (needs
`map/uploads/solo_autosave_1.sav` and a built `dist/`; `--only <name>`
recaptures one). Recapture any screenshot a UI change makes out of date, and
update its size in `IMAGES` in `help.js`.
