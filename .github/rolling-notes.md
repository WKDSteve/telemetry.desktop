**This is not a release.** It is the newest state of `main`, rebuilt after every green CI run and replaced each time. Nothing here is signed or tested by hand.

**`telemetry.html`** is the whole web variant in one file: save it anywhere and open it in Chrome, Edge or Firefox straight from disk (`file://`). It needs no server, no install and no network: it reads only the folder you choose (the telemetry store or the exports of runtime-analysis.nvim) and sends nothing. Its policy forbids every request.

**`telemetry-hub-windows-x86_64.exe`** is the hub for Windows: a small local server for the same page that reads the archive folder named in its settings and updates the page by itself when an export arrives. It listens on `127.0.0.1` only and serves the page only to a browser that was paired with its link. Install it for the current user (no administrator rights) with the stamped `install.ps1` from a terminal, then name the archive and open the page:

```powershell
telemetry-desktop archive <folder>
telemetry-desktop restart
telemetry-desktop open
```

`uninstall.ps1` takes it away again; the archive is never touched.

Check a file against `SHA256SUMS` before you open or run it; in PowerShell, in the folder you downloaded to:

```powershell
if ((Get-Content .\SHA256SUMS) -match "^$((Get-FileHash .\telemetry.html).Hash)\s+\*?telemetry.html$") { 'checksum ok' } else { 'checksum WRONG: delete the file' }
```

`version.json` names the commit the files were built from. The page and `telemetry-desktop --version` show the same commit ("Build").
