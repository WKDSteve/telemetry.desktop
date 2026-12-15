**This is not a release.** It is the newest state of `main`, rebuilt after every green CI run and replaced each time. Nothing here is signed or tested by hand.

`telemetry.html` is the whole web variant in one file: save it anywhere and open it in Chrome, Edge or Firefox straight from disk (`file://`). It needs no server, no install and no network: it reads only the folder you choose (the telemetry store or the exports of runtime-analysis.nvim) and sends nothing. Its policy forbids every request.

Check the file against `SHA256SUMS` before you open it; in PowerShell, in the folder you downloaded to:

```powershell
if ((Get-Content .\SHA256SUMS) -match "^$((Get-FileHash .\telemetry.html).Hash)\s+\*?telemetry.html$") { 'checksum ok' } else { 'checksum WRONG: delete the file' }
```

`version.json` names the commit the file was built from. The page shows the same commit at the top ("Build").
