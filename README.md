![telemetry-desktop](assets/icons/telemetry-desktop/png/telemetry-desktop-128.png)

# telemetry.desktop

A local viewer for the runtime telemetry that [runtime-analysis.nvim](https://github.com/WKDSteve/runtime-analysis.nvim)
collects in Neovim: which plugin functions run how often and how long, on which machine, measured on which code. It
puts several machines and several exports side by side, which the per-namespace Markdown reports of the plugin cannot.
A sibling of [testing-desktop](https://github.com/WKDSteve/testing-desktop) and
[tasks-desktop](https://github.com/WKDSteve/tasks-desktop), built on the same parts
([appkit](https://github.com/WKDSteve/appkit)).

**Status: pre-alpha. No release yet.** Today there is the web variant: one HTML file you open from disk. It reads a
folder you pick and sends nothing anywhere. Its builds will be published to
[telemetry.web](https://github.com/WKDSteve/telemetry.web). A native app follows later.

## What it reads

Pick a folder that holds telemetry files, at any depth. It takes three kinds of file and ignores everything else:

| File | Where it comes from |
|---|---|
| `<namespace>.json` with `{ namespace, exported_at, host, data }` | `:RATelemetry export-all <folder>`, beside each Markdown report |
| `<namespace>.json` with `{ saved_at, data }` | the plugin's own store, `stdpath('state')/runtime-analysis.nvim/telemetry/` |
| `<namespace>-YYYYMMDD-HHMMSS.json` | the backups `:RATelemetrySetupAll` makes before a reset |
| `<namespace>.md` starting with `# <namespace> — telemetry` | `:RATelemetry export-all`, older exports |

Each folder is one export. The machine is the `host` the files name, or else the folder above the export, so a layout
like `<archive>/<machine>/<date>/<namespace>.json` is read as it is meant. Markdown has no per-day figures and rounds
the mean; the page says so above every export it read from Markdown.

## Building

```
cd ui
pnpm install --frozen-lockfile
pnpm check && pnpm test
pnpm web:build          # writes ui/dist-web/telemetry.html and SHA256SUMS
pnpm web:e2e            # opens the file in the system's Chrome: no request, no policy violation
```

## License

MIT, see [LICENSE](LICENSE).
