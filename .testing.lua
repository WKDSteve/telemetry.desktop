-- .testing.lua -- how testing.nvim checks this repository (testing.nvim docs/CI.md, "Native apps"). There is no Lua
-- spec: `ci` is the pipeline of .github/workflows/ci.yml as process steps, so `testing ci commit <sha>` checks a commit
-- in a worktree of its own, never in the checkout other sessions work in. A worktree has no node_modules; pnpm links
-- them from its store, so the install step is a matter of seconds.
--
-- `quick` is the cheap part (install, svelte-check, the two lints, vitest), `full` adds the single-file build and the
-- browser tests on file:// (Playwright with the Chrome of the machine), as the job `web` runs them, and the hub as the
-- job `rust` runs it: the page of the hub, clippy, the Rust tests and the browser tests of the page it serves.
--
-- `workflow.land`: the repository is public, so it lands through the hosted CI (`testing ci land`): the commit goes to
-- a check branch ci/<repo>-<sha>, ci.yml runs there on Linux and Windows, and main moves only once that run is green.
-- ci.yml is written by hand and runs on ci/** for it.

-- On Windows pnpm is a shell script libuv cannot spawn, so the steps start the pnpm.cmd shim; elsewhere it is `pnpm`.
local windows = package.config:sub(1, 1) == "\\"
local pnpm = windows and "pnpm.cmd" or "pnpm"

local function ui(...)
  return { pnpm, "--dir", "ui", ... }
end

return {
  ci = {
    workflow = {
      name = "telemetry.desktop",
      land = { mac_later = true },
    },
    default = "full",
    profiles = {
      quick = { "install", "check", "lint_css", "lint_legacy", "unit", "lint_ps1_changed" },
      full = { "quick", "lint_ps1", "build", "e2e", "hub_page", "clippy", "cargo_test", "hub_e2e" },
    },
    steps = {
      install = { run = ui("install", "--frozen-lockfile", "--prefer-offline"), timeout = "10m" },
      check = { run = ui("check") },
      lint_css = { run = ui("lint:css") },
      lint_legacy = { run = ui("lint:legacy") },
      unit = { run = ui("test") },
      -- PSScriptAnalyzer as in the CI (one script, one version). It takes seconds, so quick runs it only when a .ps1 was
      -- changed. Without the module it skips itself; nothing is installed here.
      lint_ps1_changed = {
        run = { "scripts/lint-ps1.ps1", "-Changed" },
        when = { os = { "windows" } },
        skip_exit = 3,
        timeout = "3m",
      },
      lint_ps1 = {
        run = { "scripts/lint-ps1.ps1" },
        when = { os = { "windows" } },
        skip_exit = 3,
        timeout = "3m",
      },
      build = { run = ui("web:build") },
      e2e = { run = ui("web:e2e"), timeout = "15m" },
      hub_page = { run = ui("build") },
      clippy = { run = { "cargo", "clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings" }, timeout = "20m" },
      cargo_test = { run = { "cargo", "test", "--workspace", "--locked" }, timeout = "20m" },
      hub_e2e = { run = ui("hub:e2e"), timeout = "10m" },
    },
  },
}
