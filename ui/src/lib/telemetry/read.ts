// Reads one file of a telemetry folder. Three shapes are ours:
//
// - the JSON export of `:RATelemetry export-all` (runtime-analysis.nvim): `{ namespace, exported_at, host, data }`;
// - the store file of a namespace, `stdpath('state')/runtime-analysis.nvim/telemetry/<ns>.json`: `{ saved_at, data }`,
//   the namespace being the file name;
// - a backup of `:RATelemetrySetupAll`, `<ns>-YYYYMMDD-HHMMSS.json`: `{ namespace, backed_up_at, data }` (a store file
//   under that name is taken as a backup too);
// - the Markdown report of a namespace (`report.markdown`), see markdown.ts.
//
// Everything else is not ours and is ignored without a word (`_control.json`, `*.json.corrupt`, notes beside the
// exports). A file that looks like ours but does not hold together is skipped with a reason, so one broken file never
// stops the page. Nothing in a file is trusted: every field is checked for its type before it is used.

import { parseMarkdown } from './markdown';
import { fnRow } from './metrics';
import type { Data, FnStats, NamespaceRecord, ReadResult, SourceKind, StartupRoot, Timing } from './types';

/** Files above this size are skipped: a namespace's aggregate is a few hundred KB at most. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;

const BACKUP_NAME = /^(.+)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function baseName(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? path : path.slice(at + 1);
}

/** `info` as lib.nvim writes it: an object, or `[]` when it is empty (a Lua table without keys). Strings only. */
export function readInfo(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObject(value)) return out;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') out[key] = entry;
    else if (typeof entry === 'number' || typeof entry === 'boolean') out[key] = String(entry);
  }
  return out;
}

function readNumbers(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((n) => finite(n) ?? 0);
}

function readTiming(value: unknown): Timing | undefined {
  if (!isObject(value)) return undefined;
  const n = finite(value['n']);
  const total = finite(value['total_ms']);
  if (n === undefined || total === undefined) return undefined;
  const timing: Timing = { n, total_ms: total };
  const min = finite(value['min_ms']);
  const max = finite(value['max_ms']);
  if (min !== undefined) timing.min_ms = min;
  if (max !== undefined) timing.max_ms = max;
  const buckets = readNumbers(value['buckets']);
  const bucketMs = readNumbers(value['bucket_ms']);
  if (buckets) timing.buckets = buckets;
  if (bucketMs) timing.bucket_ms = bucketMs;
  return timing;
}

/**
 * `wrapped` of an export envelope: the keys, or null when the file does not say. A list with anything but strings is
 * not one: it is read as unknown rather than as shorter than it is.
 */
export function readWrapped(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((key) => typeof key === 'string')) return null;
  return [...new Set(value as string[])].sort();
}

/** `startup` of an export envelope: module roots with their load time, or null when the file has none. */
export function readStartup(value: unknown): StartupRoot[] | null {
  if (!Array.isArray(value)) return null;
  const out: StartupRoot[] = [];
  for (const entry of value) {
    if (!isObject(entry)) continue;
    const root = entry['root'];
    const selfMs = finite(entry['self_ms']);
    if (typeof root === 'string' && root !== '' && selfMs !== undefined && selfMs >= 0) out.push({ root, self_ms: selfMs });
  }
  return out.length > 0 ? out : null;
}

/** The aggregate, or a reason it is not one. Entries without a number of calls are left out. */
export function readData(value: unknown): Data | string {
  if (!isObject(value)) return 'data is not an object';
  const functions = value['functions'];
  // An empty Lua table is written as [], also for `functions` of a namespace that never saw a call.
  if (Array.isArray(functions) && functions.length === 0) return { functions: {}, info: readInfo(value['info']), ...times(value) };
  if (!isObject(functions)) return 'data.functions is not an object';
  const out: Record<string, FnStats> = {};
  for (const [key, stats] of Object.entries(functions)) {
    if (!isObject(stats)) continue;
    const calls = finite(stats['calls']);
    if (calls === undefined) continue;
    const entry: FnStats = { calls };
    const errors = finite(stats['errors']);
    if (errors !== undefined) entry.errors = errors;
    const timing = readTiming(stats['timing']);
    if (timing) entry.timing = timing;
    out[key] = entry;
  }
  const data: Data = { functions: out, info: readInfo(value['info']), ...times(value) };
  if (isObject(value['days'])) data.days = value['days'] as Record<string, Record<string, number>>;
  if (isObject(value['modules'])) data.modules = readInfo(value['modules']);
  const version = finite(value['version']);
  if (version !== undefined) data.version = version;
  return data;
}

function times(value: Record<string, unknown>): Pick<Data, 'started_at' | 'sessions'> {
  const out: Pick<Data, 'started_at' | 'sessions'> = {};
  const started = finite(value['started_at']);
  const sessions = finite(value['sessions']);
  if (started !== undefined) out.started_at = started;
  if (sessions !== undefined) out.sessions = sessions;
  return out;
}

function record(
  path: string,
  namespace: string,
  source: SourceKind,
  host: string | null,
  writtenAt: number | null,
  data: Data,
  envelope: { wrapped_keys: string[] | null; startup: StartupRoot[] | null } = { wrapped_keys: null, startup: null },
): NamespaceRecord {
  return {
    namespace,
    source,
    path,
    host,
    written_at: writtenAt,
    started_at: data.started_at ?? null,
    sessions: data.sessions ?? null,
    wrapped: envelope.wrapped_keys ? envelope.wrapped_keys.length : null,
    wrapped_keys: envelope.wrapped_keys,
    startup: envelope.startup,
    info: data.info,
    day_count: data.days ? Object.keys(data.days).length : 0,
    functions: Object.entries(data.functions).map(([key, stats]) => fnRow(key, stats)),
  };
}

/** The time in a backup's name (`<ns>-YYYYMMDD-HHMMSS`), read as local time like `os.date` wrote it. */
function backupTime(match: RegExpExecArray): number {
  const [, , y, mo, d, h, mi, s] = match.map(Number) as number[];
  return Math.floor(new Date(y!, mo! - 1, d!, h!, mi!, s!).getTime() / 1000);
}

function readJson(path: string, text: string): ReadResult {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    return { kind: 'skipped', skipped: { path, reason: `not valid JSON (${error instanceof Error ? error.message : 'parse error'})` } };
  }
  if (!isObject(doc) || !('data' in doc)) return { kind: 'ignored' };
  const inner = doc['data'];
  // `_control.json` and other files of lib.nvim's cache carry `data` too, but no `functions`.
  if (!isObject(inner) || !('functions' in inner)) return { kind: 'ignored' };
  const data = readData(inner);
  if (typeof data === 'string') return { kind: 'skipped', skipped: { path, reason: data } };

  // A backup of `:RATelemetrySetupAll`: `{ namespace, backed_up_at, data }`.
  if (typeof doc['namespace'] === 'string' && doc['namespace'] !== '' && finite(doc['backed_up_at']) !== undefined) {
    return { kind: 'record', record: record(path, doc['namespace'], 'backup', null, finite(doc['backed_up_at'])!, data) };
  }
  if (typeof doc['namespace'] === 'string' && doc['namespace'] !== '') {
    const host = typeof doc['host'] === 'string' && doc['host'] !== '' ? doc['host'] : null;
    const envelope = { wrapped_keys: readWrapped(doc['wrapped']), startup: readStartup(doc['startup']) };
    return { kind: 'record', record: record(path, doc['namespace'], 'export', host, finite(doc['exported_at']) ?? null, data, envelope) };
  }
  const stem = baseName(path).replace(/\.json$/i, '');
  const backup = BACKUP_NAME.exec(stem);
  const savedAt = finite(doc['saved_at']) ?? null;
  if (backup) return { kind: 'record', record: record(path, backup[1]!, 'backup', null, savedAt ?? backupTime(backup), data) };
  return { kind: 'record', record: record(path, stem, 'store', null, savedAt, data) };
}

/** One file: `path` below the chosen folder (`/` separated), `text` its content. */
export function readFile(path: string, text: string): ReadResult {
  const name = baseName(path).toLowerCase();
  if (name.endsWith('.json')) return readJson(path, text);
  if (name.endsWith('.md')) {
    const parsed = parseMarkdown(text);
    if (parsed === null) return { kind: 'ignored' };
    if (typeof parsed === 'string') return { kind: 'skipped', skipped: { path, reason: parsed } };
    return { kind: 'record', record: { ...parsed, path } };
  }
  return { kind: 'ignored' };
}

/** Whether a file is worth reading at all, by its name and size. */
export function wanted(name: string, size: number): boolean {
  const lower = name.toLowerCase();
  return (lower.endsWith('.json') || lower.endsWith('.md')) && size <= MAX_FILE_BYTES;
}
