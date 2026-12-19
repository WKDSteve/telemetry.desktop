// The shapes this page reads: the aggregate runtime-analysis.nvim keeps per namespace (`RA.Telemetry.Data` in its
// `telemetry/@types/init.lua`), and what the reader makes of a file. Only the fields the page uses are named; every
// other field of a file is ignored, never trusted.

/** The duration buckets of `store.BUCKET_BOUNDS`: < 1 ms, < 10 ms, < 100 ms, < 1 s, >= 1 s. */
export const BUCKET_LABELS = ['< 1 ms', '< 10 ms', '< 100 ms', '< 1 s', '≥ 1 s'] as const;
export const BUCKETS = BUCKET_LABELS.length;

export interface Timing {
  n: number;
  total_ms: number;
  min_ms?: number;
  max_ms?: number;
  /** Calls per bucket; absent on data recorded before buckets existed. */
  buckets?: number[];
  /** Summed ms per bucket, parallel to `buckets`. */
  bucket_ms?: number[];
  /** Day -> [n, total_ms, max_ms]. */
  days?: Record<string, [number, number, number]>;
}

export interface FnStats {
  calls: number;
  errors?: number;
  timing?: Timing;
}

export interface Data {
  version?: number;
  started_at?: number;
  sessions?: number;
  functions: Record<string, FnStats>;
  /** Day -> key -> calls. */
  days?: Record<string, Record<string, number>>;
  /** Key -> real Lua module path. */
  modules?: Record<string, string>;
  /** Free-form metadata (`commit`, `branch`, ...); last write wins. */
  info: Record<string, string>;
}

/** Where a namespace's numbers came from. Markdown has no day buckets and rounds the mean. */
export type SourceKind = 'export' | 'store' | 'backup' | 'markdown';

/** One function as the page shows it, from any source. */
export interface FnRow {
  key: string;
  calls: number;
  errors: number;
  /** Timed calls behind mean and max; null when the function was not timed. */
  timed: number | null;
  mean_ms: number | null;
  max_ms: number | null;
  /** Index into BUCKET_LABELS of the bucket holding the median call; null without buckets. */
  median_bucket: number | null;
  /** Calls >= 1 s; null without buckets. */
  outliers: number | null;
}

/** A module root of a namespace and the time it took to load at startup (`startup` of an export). */
export interface StartupRoot {
  root: string;
  self_ms: number;
}

/** One namespace of one file. */
export interface NamespaceRecord {
  namespace: string;
  source: SourceKind;
  /** Path of the file below the chosen folder, `/` separated, the folder's own name first. */
  path: string;
  /** Machine name from the file (`host` of an export), else null. */
  host: string | null;
  /** Unix seconds the file was written: `exported_at`, `saved_at`, the time in a backup's name; else null. */
  written_at: number | null;
  started_at: number | null;
  sessions: number | null;
  /** Wrapped functions, only where the source says (the Markdown head); else null. */
  wrapped: number | null;
  /** The wrapped function keys, called or not (an export of a session that ran the plugin); null: unknown. */
  wrapped_keys: string[] | null;
  /** Startup cost of the namespace's module roots; null: not measured or unknown. */
  startup: StartupRoot[] | null;
  info: Record<string, string>;
  /** Number of day buckets, null for Markdown. */
  day_count: number | null;
  functions: FnRow[];
}

/** A file that is not one of ours, or one that is ours but broken. */
export interface Skipped {
  path: string;
  reason: string;
}

export type ReadResult = { kind: 'record'; record: NamespaceRecord } | { kind: 'skipped'; skipped: Skipped } | { kind: 'ignored' };
