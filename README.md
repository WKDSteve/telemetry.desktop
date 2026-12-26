![telemetry-desktop](assets/icons/telemetry-desktop/png/telemetry-desktop-128.png)

# telemetry.desktop

It shows the data that [runtime-analysis.nvim](https://github.com/WKDSteve/runtime-analysis.nvim) (`:RATelemetry`) records. Two steps to the first view:

1. In Neovim, name the plugins to measure ([setup](https://github.com/WKDSteve/runtime-analysis.nvim/blob/main/lua/runtime-analysis/telemetry/README.md#telemetrylazy--the-lazynvim-adapter)),
   work as usual, then run `:RATelemetry export-all <folder>`.
2. Get the page (below) and pick `<folder>` in it.

A local viewer for the runtime telemetry that [runtime-analysis.nvim](https://github.com/WKDSteve/runtime-analysis.nvim)
collects in Neovim: which plugin functions run how often and how long, on which machine, measured on which code. It
puts several machines and several exports side by side, which the per-namespace Markdown reports of the plugin cannot.
A sibling of [testing-desktop](https://github.com/WKDSteve/testing-desktop) and
[tasks-desktop](https://github.com/WKDSteve/tasks-desktop), built on the same parts
([appkit](https://github.com/WKDSteve/appkit)).

**Status: pre-alpha. No versioned release yet**, only the rolling pre-release `latest` (see below). There are two
variants of the same page:

- **the web variant**: one HTML file you open from disk. It reads a folder you pick and sends nothing anywhere.
- **the hub** (Windows): a small local server, `telemetry-desktop`, that serves the page, reads the archive folder named
  in its settings and updates the page by itself when an export arrives. It listens on `127.0.0.1` only, and only a
  browser paired with its link gets the data. [hub-desktop](https://github.com/WKDSteve/hub-desktop) starts it like
  the other apps of the family.

## Get the page

The newest green state of `main` is the pre-release
[`latest`](https://github.com/WKDSteve/telemetry.desktop/releases/tag/latest), rebuilt after every green CI run:
download `telemetry.html` and `SHA256SUMS`, check the file against the sums (the page of the release has the
PowerShell line) and open it in Chrome, Edge or Firefox from disk. No install, no server, no login. In Chrome and Edge
the page asks for the folder with the system's folder dialog, which opens where you were last time; in Firefox it
takes the folder through a file input.

The page keeps no content of the files (only the pairs of machine names you type, see below). In Chrome and Edge it keeps the last five folders it read, as the browser's
references to them (in the IndexedDB of the page, also when it is opened from disk): they stand under „Zuletzt benutzt“
next to „Ordner wählen“ with the day they were read, and a click reads one again. After a restart of the browser the
click asks once more for the permission to read it; a folder that was moved or deleted says so. Each one can be removed,
and „Liste leeren“ removes them all. Firefox and Safari cannot keep a folder at all, so they show no such list: pick the
folder again after a reload.

## The hub

Download `telemetry-hub-windows-x86_64.exe`, `install.ps1` and `SHA256SUMS` from
[`latest`](https://github.com/WKDSteve/telemetry.desktop/releases/tag/latest) and run `install.ps1` from a terminal
(for the current user, no administrator rights). It puts the program in `%LOCALAPPDATA%\telemetry-desktop\bin` and
makes it a command, `telemetry-desktop`, in every new terminal (a starter in `%LOCALAPPDATA%\appkit-family\bin`, on
the PATH of your user). `telemetry-desktop autostart on` starts it with your login. Then:

```
telemetry-desktop archive <folder>   # the folder of the exports (absolute, or relative to where you are)
telemetry-desktop restart            # the hub reads the archive it was started with
telemetry-desktop open               # opens the page with a pairing link
```

`telemetry-desktop archive` shows the folder, `--clear` forgets it; `TELEMETRY_DESKTOP_ARCHIVE` overrides the setting
for one start.

The hub keeps the last five folders named this way (`recent` in its `config.json`). The page shows them under "Zuletzt
benutzt": a click reads that folder at once, without a restart, and keeps it for the next start; "Entfernen" takes one
out of the list, and one that is gone says so. The page cannot name a folder of its own: a new one still comes from
`telemetry-desktop archive` in a terminal (and shows up after `restart`). While `TELEMETRY_DESKTOP_ARCHIVE` is set, it
wins again at the next start.

The hub reads only `.json` and `.md` files below the folder (at most 20 000 files, 16 MiB each, 64 MiB
in all; `.git`, `node_modules` and `.cache` are left out), follows no link, writes nothing there and reads again when
something changes, or once a minute. `telemetry-desktop --help` lists the rest (`status`, `stop`, `autostart`,
`uninstall`). `uninstall.ps1` of the release takes the program away; the archive is never touched.

## Where the data is

- **The plugin's store**: in Neovim, `:echo stdpath('state')` names the folder; the telemetry is below it in
  `runtime-analysis.nvim/telemetry/`, one file per namespace. Pick that folder to see this machine as it is now.
- **Exports**: `:RATelemetry export-all <folder>` writes a JSON file and a Markdown report per namespace into
  `<folder>`. Keep one folder per machine and export (`<archive>/<machine>/<date>/`) and pick the archive to see
  them side by side.
- The files name the functions of every plugin you measure, also private ones: keep exports where you keep other
  private files. The page reads them only in your browser.

## What it reads

Pick a folder that holds telemetry files, at any depth. It takes four kinds of file and ignores everything else:

| File | Where it comes from |
|---|---|
| `<namespace>.json` with `{ namespace, exported_at, host, data }` (newer exports add `schema`, `wrapped`, `startup`) | `:RATelemetry export-all <folder>`, beside each Markdown report |
| `<namespace>.json` with `{ saved_at, data }` | the plugin's own store, `stdpath('state')/runtime-analysis.nvim/telemetry/` |
| `<namespace>-YYYYMMDD-HHMMSS.json` | the backups `:RATelemetrySetupAll` makes before a reset |
| `<namespace>.md` starting with `# <namespace> — telemetry` | `:RATelemetry export-all`, older exports |

Each folder is one export; a `raw/` folder below a JSON export is the plugin's store copied beside it and counts as part
of it. The machine is the `host` the files name, or else the folder above the export, so a layout like
`<archive>/<machine>/<date>/<namespace>.json` is read as it is meant. Where the two differ only in case, the folder's
spelling is shown; two different names stay two machines until you pair them (below, „All machines“). Markdown has no per-day figures and rounds
the mean; the page says so above every export it read from Markdown.

## Never called, and startup cost

An export of a session that ran a plugin names the functions it had wrapped (`wrapped`) and, when
`telemetry.startup.autostart()` ran, the load time of its module roots (`startup`). The namespace table shows the wrapped
functions never called, that load time and the calls per millisecond of it, and below the functions of a namespace the
ones never called are listed. Where a file has no such fields (the store, older exports, Markdown) the page says
„unbekannt“, never 0. A function that is missing from `wrapped` was not necessarily absent: a module first required
after wrapping is not in it.

## Comparing

- **Two states of a namespace**: below its functions, pick another file of the same namespace (any export, any
  machine). The page puts the earlier one first and lists each function as new (no calls in A), changed or cold (called
  before A, not since), with the mean of the calls in between where both are JSON. It says when the two are no period
  of one collection: another `started_at`, another commit, counts that went down (a reset), or Markdown on one side.
- **All machines**: the namespace with the newest export of every machine side by side.
  Beside the machines it adds them up: per function and for the namespace the sum of the calls, the mean weighted by the
  timed calls (not the mean of the means) and on how many machines the function exists. Only the newest export of a
  machine counts, and a machine under two names counts once (see below), so nothing is added twice. Never-called and
  startup cost are summed over the machines whose export has them and say how many; where none has them they stay
  „unbekannt“, never 0.
- **One machine, two names** (an old folder name and the `host` of newer exports): type `old = new` in the field above
  the table of exports. The count of machines, that table and the comparison then treat them as one. The page remembers
  the pairs in the browser's storage (the text of the field, nothing from the files).

## Building

```
cd ui
pnpm install --frozen-lockfile
pnpm check && pnpm test
pnpm web:build          # writes ui/dist-web/telemetry.html and SHA256SUMS
pnpm web:e2e            # opens the file in the system's Chrome: no request, no policy violation
pnpm archive:e2e        # optional, local: the file against your own archive ($TELEMETRY_ARCHIVE_DIR, else $TELEMETRY_VAULT/archiv)
pnpm build              # the page of the hub, ui/dist (the program embeds it)
cd ..
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cd ui && pnpm hub:e2e   # the page of target/debug/telemetry-hub against an archive of synthetic files
```

## License

MIT, see [LICENSE](LICENSE).
