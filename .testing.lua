-- .testing.lua -- how testing.nvim checks this repository (testing.nvim docs/CI.md, "Native apps"). There is no Lua
-- spec: `ci` is the pipeline of .github/workflows/ci.yml as process steps, so `testing ci commit <sha>` checks a commit
-- in a worktree of its own, never in the checkout other sessions work in. A worktree has no node_modules; pnpm links
-- them from its store, so the install step is a matter of seconds.
--
-- `quick` is the cheap part (install, svelte-check, vitest), `full` adds the single-file build and the browser tests
-- on file:// (Playwright with the Chrome of the machine), as the job `web` runs them.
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
      land = true,
    },
    default = "full",
    profiles = {
      quick = { "install", "check", "unit" },
      full = { "quick", "build", "e2e" },
    },
    steps = {
      install = { run = ui("install", "--frozen-lockfile", "--prefer-offline"), timeout = "10m" },
      check = { run = ui("check") },
      unit = { run = ui("test") },
      build = { run = ui("web:build") },
      e2e = { run = ui("web:e2e"), timeout = "15m" },
    },
  },
}
