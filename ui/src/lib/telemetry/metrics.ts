// The figures of a function and of a namespace, computed the way runtime-analysis.nvim's `telemetry/report.lua` does,
// so the page and the plugin's own report agree: mean = total_ms / n, the median as the bucket that holds the median
// call (`distribution()`), outliers = the calls of the last bucket (>= 1 s).

import { BUCKETS, type FnRow, type FnStats, type NamespaceRecord } from './types';

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** The bucket holding the median call, as `report.lua`: the first bucket where the running count reaches n / 2. */
export function medianBucket(buckets: readonly number[]): number | null {
  let n = 0;
  for (let i = 0; i < BUCKETS; i++) n += num(buckets[i]);
  if (n === 0) return null;
  const half = n / 2;
  let seen = 0;
  for (let i = 0; i < BUCKETS; i++) {
    seen += num(buckets[i]);
    if (seen >= half) return i;
  }
  return BUCKETS - 1;
}

/** One function's row from its stored stats. */
export function fnRow(key: string, stats: FnStats): FnRow {
  const timing = stats.timing;
  const timed = timing && num(timing.n) > 0 ? num(timing.n) : null;
  const buckets = timing && Array.isArray(timing.buckets) ? timing.buckets : null;
  const bucketed = buckets ? buckets.reduce((sum, b) => sum + num(b), 0) : 0;
  return {
    key,
    calls: num(stats.calls),
    errors: num(stats.errors),
    timed,
    mean_ms: timed !== null && timing ? num(timing.total_ms) / timed : null,
    max_ms: timed !== null && timing && typeof timing.max_ms === 'number' ? timing.max_ms : null,
    median_bucket: buckets && bucketed > 0 ? medianBucket(buckets) : null,
    outliers: buckets && bucketed > 0 ? num(buckets[BUCKETS - 1]) : null,
  };
}

export interface NamespaceSummary {
  calls: number;
  errors: number;
  functions: number;
  /** Functions with timing data. */
  timed_functions: number;
  /** The slowest single call of any function, null without timing. */
  max_ms: number | null;
  /** Calls >= 1 s over all functions, null when no function has buckets. */
  outliers: number | null;
  /** The function with the most calls. */
  busiest: FnRow | null;
  /** Wrapped functions without a single call; null when the source does not say which functions are wrapped. */
  never_called: number | null;
  /** Load time of the namespace's module roots at startup, summed; null when not measured. */
  startup_ms: number | null;
  /** Calls per ms of startup, the figure of `cost_vs_use.lua`; null without a positive startup time. */
  calls_per_ms: number | null;
  /** `info.commit`, `info.branch` (or `version`), null when the source has none. */
  commit: string | null;
  branch: string | null;
}

/**
 * The wrapped functions that were never called, sorted; null when the source has no `wrapped` list, which is not the
 * same as none.
 */
export function neverCalled(record: NamespaceRecord): string[] | null {
  if (record.wrapped_keys === null) return null;
  const called = new Set(record.functions.filter((fn) => fn.calls > 0).map((fn) => fn.key));
  return record.wrapped_keys.filter((key) => !called.has(key));
}

export function summarize(record: NamespaceRecord): NamespaceSummary {
  let calls = 0;
  let errors = 0;
  let timed = 0;
  let max: number | null = null;
  let outliers: number | null = null;
  let busiest: FnRow | null = null;
  for (const fn of record.functions) {
    calls += fn.calls;
    errors += fn.errors;
    if (fn.timed !== null || fn.mean_ms !== null) timed++;
    if (fn.max_ms !== null) max = max === null ? fn.max_ms : Math.max(max, fn.max_ms);
    if (fn.outliers !== null) outliers = (outliers ?? 0) + fn.outliers;
    if (busiest === null || fn.calls > busiest.calls) busiest = fn;
  }
  const info = record.info;
  const never = neverCalled(record);
  const startup = record.startup ? record.startup.reduce((sum, r) => sum + r.self_ms, 0) : null;
  return {
    never_called: never ? never.length : null,
    startup_ms: startup,
    calls_per_ms: startup !== null && startup > 0 ? calls / startup : null,
    calls,
    errors,
    functions: record.functions.length,
    timed_functions: timed,
    max_ms: max,
    outliers,
    busiest,
    commit: typeof info['commit'] === 'string' && info['commit'] !== '' ? info['commit'] : null,
    branch: typeof info['branch'] === 'string' && info['branch'] !== '' ? info['branch'] : null,
  };
}

/** Functions sorted by calls, most first; ties by key, so the order is the same on every machine. */
export function byCalls(rows: readonly FnRow[]): FnRow[] {
  return [...rows].sort((a, b) => b.calls - a.calls || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
