// Synthetic files in every shape the reader takes, for the specs and the browser tests. No measured data: names and
// numbers are made up, the shapes follow runtime-analysis.nvim (`telemetry/@types/init.lua`, `report.lua`).

export const T_EXPORT = 1_797_000_000; // 2026-12-10, roughly
export const T_STARTED = 1_795_000_000;

/** The aggregate of a namespace with counting, timing and buckets. */
export function aggregate(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    started_at: T_STARTED,
    sessions: 12,
    functions: {
      'core.parse': {
        calls: 120,
        errors: 2,
        timing: { n: 120, total_ms: 240, min_ms: 0.5, max_ms: 1500, buckets: [10, 100, 9, 0, 1], bucket_ms: [5, 120, 15, 0, 100] },
      },
      'core.render': { calls: 30, timing: { n: 30, total_ms: 3, min_ms: 0.05, max_ms: 0.3, buckets: [30, 0, 0, 0, 0], bucket_ms: [3, 0, 0, 0, 0] } },
      'ui.open': { calls: 4 },
      // Older data: timed, but before buckets existed.
      'ui.close': { calls: 4, timing: { n: 4, total_ms: 8, min_ms: 1, max_ms: 3 } },
    },
    days: { '2026-12-01': { 'core.parse': 60 }, '2026-12-02': { 'core.parse': 60, 'core.render': 30 } },
    modules: { 'core.parse': 'demo.core' },
    info: [],
    reminded: {},
    ...extra,
  };
}

export function exportJson(namespace: string, host: string, info: Record<string, string> | [] = []): string {
  return JSON.stringify({ namespace, exported_at: T_EXPORT, host, data: aggregate({ info }) });
}

/** An export with the fields of `runtime-telemetry-export/1`: one wrapped function was never called. */
export function exportJsonWithSchema(namespace: string, host: string): string {
  return JSON.stringify({
    schema: 'runtime-telemetry-export/1',
    namespace,
    exported_at: T_EXPORT,
    host,
    wrapped: ['core.cold', 'core.parse', 'core.render', 'ui.close', 'ui.open'],
    startup: [
      { root: 'demo', self_ms: 1.5 },
      { root: 'demo_extra', self_ms: 0.5 },
    ],
    data: aggregate({ info: [] }),
  });
}

export function storeJson(): string {
  return JSON.stringify({ saved_at: T_EXPORT - 3600, data: aggregate() });
}

export const MARKDOWN_OLD = `# demo.nvim — telemetry

**stopped** · counting + args · 1 200 wrapped · 12 345 calls · 7 session(s)
Collecting since 2026-08-21 11:26.

| Function | Calls | Ø ms | Errors |
| --- | ---: | ---: | ---: |
| \`core.lang.is_source\` | 12 000 | — | — |
| \`core.parse\` | 345 | 0.25 | 3 |

### \`core.parse\` — argument profile

| Share | Argument |
| ---: | --- |
| 100 % | \`()\` |
`;

export const MARKDOWN_NEW = `# demo.nvim — telemetry

**running** · counting + args + timing + errors · 88 wrapped · 3 820 calls · 20 session(s)
Collecting since 2026-10-29 22:36.
_branch=main · commit=abc1234_

| Function | Calls | Ø ms | Max ms | Median | ≥ 1 s | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| \`ui.ghost.current\` | 3 698 | 0.00 | 0.40 | < 1 ms | — | — |
| \`ui.ghost.clear\` | 118 | 12.50 | 1 800.00 | < 10 ms | 2 (55 % of time) | 1 |
| \`completion.acceptable\` | 4 | — | — | — | — | — |
`;
