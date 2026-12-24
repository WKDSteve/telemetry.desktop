# telemetry.desktop (Oberfläche zur Telemetrie von runtime-analysis.nvim)

Plan und Tasks im tasks-vault: `ALL/eigene-app-fuer-die-laufzeit-telemetrie-telemetry-desktop`, Recherche
`ALL/ROADMAP/reports/2026-12-15_telemetrie-app-recherche.md`. Repo `WKDSteve/telemetry.desktop` (öffentlich), die
gebaute Seite liegt nur im Pre-Release `latest` hier; `WKDSteve/telemetry.web` hält nur eine README mit dem Verweis darauf
(Stefan 2026-12-16: „nur latest“, `ALL/telemetrie-app-weg-der-seite-nach-telemetry-web-entscheiden`; Name und Sichtbarkeit: `ALL/telemetrie-app-repo-name-und-sichtbarkeit-entscheiden`).
Namen mit Punkt wie die `.nvim`-Plugins; wo ein Werkzeug keinen Punkt erlaubt (die `id` des Ordner-Pickers), steht `-`.

## Aufbau

- `ui/src/lib/telemetry/`: der Leser (`read.ts`, `markdown.ts`), die Kennzahlen wie `report.lua` des Plugins
  (`metrics.ts`) und die Gruppierung nach Rechner und Export (`archive.ts`). Reines TypeScript ohne DOM, mit
  Vitest-Specs daneben. Die App rechnet selbst aus den Roh-Exporten; das Plugin liefert nur Daten.
- `ui/src/web/`: die Web-Variante (eine HTML-Datei, `file://`, `CSP_STRICT` von `appkit-web`), Ordnerwahl über
  `appkit-web/folder` und `appkit-web/folder-input`.
- `ui/web/pack.mjs`: packt den Vite-Build in `telemetry.html` und prüft die Hülle (`verifyShell`).
- `ui/src/hub/feed.ts`, `ui/src/main.hub.ts`, `ui/index.html`: dieselbe Seite für den Hub (`pnpm build` → `ui/dist`,
  vom Programm eingebettet); Anmeldung über den Pairing-Code des Links, Daten nur vom Hub, gelesen mit demselben Leser.
- `crates/telemetry-hub`: der native Hub (appkit-hub v0.109.0, ohne Engine und ohne Vault). Liest den Archiv-Ordner aus
  den Einstellungen (`archive.rs`, Grenzen dort), beobachtet ihn (`watch.rs`), Routen (`routes.rs`):
  lesend `snapshot`, `events`, `rescan`, `about`, `recent`; `open` und `forget` ändern nur die eigenen Einstellungen
  (`folders.rs`). Keine Route nimmt einen Pfad, die Seite nennt einen Ordner nur per ID aus `recent`. Die Sicherheitsmatrix von `appkit-testkit` läuft in `tests/security.rs`.
  Port 17620, Identität `telemetry-desktop`; hub-desktop führt die Kachel.
- `assets/icons/` und `ui/src/palette.css` schreibt nur der Icon-Generator des tasks-vault (`TOOLS/app-icons.md`,
  Familie `telemetry`, Monogramm `tl`); nie von Hand ändern, sondern dort ändern, bauen und die Dateien übernehmen.
- Fixtures sind synthetisch (`ui/src/lib/telemetry/fixtures.ts`). Nie echte Messdaten einchecken: sie nennen
  Funktionen privater Plugins.

## Bauen und prüfen (vor „fertig“)

```
cd ui && pnpm install --frozen-lockfile && pnpm check && pnpm test && pnpm web:build && pnpm web:e2e && pnpm build
cargo clippy --workspace --all-targets --locked -- -D warnings && cargo test --workspace --locked
cd ui && pnpm hub:e2e
```

- Vor einer Änderung am Leser oder an der Gruppierung: `cd ui && pnpm web:build && pnpm archive:e2e` gegen das echte
  Archiv (`$TELEMETRY_ARCHIVE_DIR`, Vorgabe `$REPOS_DIR/tasks-vault/_Telemetry`) und den Store; nur lokal, nie in der
  gehosteten CI. Die Erwartungen stehen im Nachschlagewerk `telemetrie-archiv.md` des tasks-vault, nicht im Repo.
- Je Commit `testing ci commit <sha> --quick --profile=quick --no-wsl` (Profile in `.testing.lua`), nie im Arbeitsbaum;
  `--no-wsl`, weil node und pnpm nur unter Windows liegen.
- Landen über die gehostete CI (öffentlich, `CI-05`): `testing ci land` statt `git push`; `main` rückt erst nach
  grünem Lauf auf `ci/<repo>-<sha>` vor. Die Form von `ci.yml` hält appkit `ci-kit/check` (Pfade der Jobs nur in
  `.github/ci-plan.txt`).
- Nach grüner CI auf `main` legt `rolling.yml` `telemetry.html`, `telemetry-hub-windows-x86_64.exe`, `install.ps1`,
  `uninstall.ps1`, `SHA256SUMS` und `version.json` ins Pre-Release `latest` dieses Repos (appkit `release-kit`,
  gehostet, nur mit dem Token des Workflows).
- Den Hub nur gegen einen Fake-Ordner starten (`TELEMETRY_DESKTOP_CONFIG_DIR`, `TELEMETRY_DESKTOP_ARCHIVE`, wie
  `ui/e2e-hub/hub.spec.ts`); nie `install`, `start` oder `autostart` aus einer Sitzung.
- Stimmt eine Kennzahl nicht mit dem Markdown des Plugins überein, ist `report.lua` die Wahrheit (Median als Bucket
  des Median-Aufrufs, Ausreißer = letzter Bucket, `≥ 1 s`).
- Schwere Läufe über `node "$REPOS_DIR/tasks-vault/TOOLS/scripts/low-prio/low.mjs" …` (`CI-14`).

## Web platform

- Browser Support: Baseline Widely available (`.mwgrc`, `browserslist` in `ui/package.json`). Newer features only
  behind feature detection with a fallback.
- Before writing or changing HTML, CSS or client-side JS, use the `modern-web-guidance` skill (`search` → `retrieve` →
  verify). Not for build config or tests.
- For open-ended modernisation: `cd ui && DISABLE_TELEMETRY=1 pnpm exec modern-web-guidance legacy-scan src --json`,
  check each finding against `keepWhen`/`dropWhen`. The CI fails on a new finding (`pnpm lint:legacy`); one that is
  right as it is goes into `ui/lint/legacy-scan.baseline.json` with its reason.
- Rules: the maintainer's ruleset for the web platform (private, so not named or cited here by id).
- `.claude/settings.json` turns the tool's telemetry off and allows only `npx -y modern-web-guidance@latest *`.

## Nie

- Eine native Variante aus einer Claude-Sitzung installieren oder starten; auf der Workstation nur die Web-Variante.
