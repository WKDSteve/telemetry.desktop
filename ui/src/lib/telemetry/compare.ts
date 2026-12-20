// Two states of one namespace against each other, and one namespace on several machines side by side.
//
// The difference follows `report.compare_snapshots` of runtime-analysis.nvim (RA.Telemetry.SnapshotComparison): the
// counters are lifetime sums, so it classifies by the delta A -> B, not by the raw totals. A function with no calls in
// A is new, one whose count did not move is cold (it was called before A, not since), everything else changed, sorted
// by the size of the delta. Two exports with the same `started_at` are one collection seen twice, and their delta is
// what happened in between; with a different `started_at` they are two collections and the delta is no period.

import { canonicalHost, type ExportGroup, type MachineGroup } from './archive';
import { summarize } from './metrics';
import type { FnRow, NamespaceRecord } from './types';

export { canonicalHost };

export type DiffKind = 'new' | 'cold' | 'changed';

export interface DiffRow {
  key: string;
  kind: DiffKind;
  /** Calls in A and in B (0 where the function is missing). */
  a: number;
  b: number;
  delta: number;
  /** delta / a; null when A had no calls (a new function). */
  delta_pct: number | null;
  /** Timed calls between A and B and their mean; null without timing on both sides or with Markdown on one. */
  period_timed: number | null;
  period_mean_ms: number | null;
}

/** What makes the difference something else than a period of one collection. */
export type DiffNote =
  | { kind: 'started-differs'; a: number; b: number }
  | { kind: 'started-unknown' }
  | { kind: 'code-changed'; a: string; b: string }
  | { kind: 'code-unknown' }
  | { kind: 'counts-fell'; functions: number }
  | { kind: 'markdown' };

export interface Comparison {
  namespace: string;
  total_a: number;
  total_b: number;
  /** New first (most calls in B), then changed (largest delta), then cold (most calls before A). */
  rows: DiffRow[];
  counts: Record<DiffKind, number>;
  notes: DiffNote[];
}

/** Markdown names the start to the minute, in the local time of the machine that wrote it. */
const MARKDOWN_SLACK_S = 60;

function commitOf(r: NamespaceRecord): string | null {
  const c = r.info['commit'];
  return typeof c === 'string' && c !== '' ? c : null;
}

/** Two commits are the same when one is a prefix of the other (a short and a full id). */
function sameCommit(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

function notesOf(a: NamespaceRecord, b: NamespaceRecord): DiffNote[] {
  const notes: DiffNote[] = [];
  const markdown = a.source === 'markdown' || b.source === 'markdown';
  if (a.started_at === null || b.started_at === null) notes.push({ kind: 'started-unknown' });
  else if (Math.abs(a.started_at - b.started_at) > (markdown ? MARKDOWN_SLACK_S : 0)) notes.push({ kind: 'started-differs', a: a.started_at, b: b.started_at });
  const ca = commitOf(a);
  const cb = commitOf(b);
  if (ca === null || cb === null) notes.push({ kind: 'code-unknown' });
  else if (!sameCommit(ca, cb)) notes.push({ kind: 'code-changed', a: ca, b: cb });
  if (markdown) notes.push({ kind: 'markdown' });
  return notes;
}

/** Timed calls between the two states and their mean, from the totals behind the means. */
function period(fa: FnRow | undefined, fb: FnRow | undefined): { timed: number | null; mean: number | null } {
  if (!fb || fb.timed === null || fb.mean_ms === null) return { timed: null, mean: null };
  // fnRow sets the mean whenever there are timed calls; a function untimed in A had none.
  const ta = fa?.timed ?? 0;
  const ma = fa?.mean_ms ?? 0;
  const timed = fb.timed - ta;
  // No timed call in between has no mean; fewer than before is a reset, not a period.
  if (timed < 0) return { timed: null, mean: null };
  if (timed === 0) return { timed: 0, mean: null };
  return { timed, mean: (fb.mean_ms * fb.timed - ma * ta) / timed };
}

const byKey = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const ORDER: Record<DiffKind, number> = { new: 0, changed: 1, cold: 2 };

/** The difference A -> B of one namespace; A is meant to be the earlier state. */
export function compareRecords(a: NamespaceRecord, b: NamespaceRecord): Comparison {
  const fa = new Map(a.functions.map((f) => [f.key, f]));
  const fb = new Map(b.functions.map((f) => [f.key, f]));
  const keys = new Set([...fa.keys(), ...fb.keys()]);
  // Means of Markdown are rounded: a mean of the period from them would be made up.
  const exact = a.source !== 'markdown' && b.source !== 'markdown';
  const rows: DiffRow[] = [];
  let total_a = 0;
  let total_b = 0;
  let fell = 0;
  for (const key of keys) {
    const ra = fa.get(key);
    const rb = fb.get(key);
    const ca = ra?.calls ?? 0;
    const cb = rb?.calls ?? 0;
    if (ca === 0 && cb === 0) continue;
    total_a += ca;
    total_b += cb;
    const delta = cb - ca;
    if (delta < 0) fell++;
    const kind: DiffKind = ca === 0 ? 'new' : delta === 0 ? 'cold' : 'changed';
    const p = exact ? period(ra, rb) : { timed: null, mean: null };
    rows.push({ key, kind, a: ca, b: cb, delta, delta_pct: ca === 0 ? null : delta / ca, period_timed: p.timed, period_mean_ms: p.mean });
  }
  rows.sort((x, y) => {
    if (x.kind !== y.kind) return ORDER[x.kind] - ORDER[y.kind];
    const by = x.kind === 'new' ? y.b - x.b : x.kind === 'cold' ? y.a - x.a : Math.abs(y.delta) - Math.abs(x.delta);
    return by || byKey(x.key, y.key);
  });
  const notes = notesOf(a, b);
  // A lifetime counter only grows: one that fell was reset in between, or A and B are two collections.
  if (fell > 0) notes.push({ kind: 'counts-fell', functions: fell });
  const counts: Record<DiffKind, number> = { new: 0, cold: 0, changed: 0 };
  for (const r of rows) counts[r.kind]++;
  return { namespace: a.namespace, total_a, total_b, rows, counts, notes };
}

/**
 * Earlier first: by `at` (by default the time the file was written; a Markdown export has none, so the page passes
 * the day of its export folder), unknown times last, then by path.
 */
export function inOrder(
  x: NamespaceRecord,
  y: NamespaceRecord,
  at: (r: NamespaceRecord) => number | null = (r) => r.written_at,
): [NamespaceRecord, NamespaceRecord] {
  const tx = at(x) ?? Number.POSITIVE_INFINITY;
  const ty = at(y) ?? Number.POSITIVE_INFINITY;
  if (tx !== ty) return tx < ty ? [x, y] : [y, x];
  return x.path <= y.path ? [x, y] : [y, x];
}

// --- Machines side by side ------------------------------------------------------------------------------------------

/**
 * Names that mean the same machine, as the person types them: `PC = DESKTOP, LAPTOP = SERVER` (one pair per comma or
 * line; the name on the right is the one shown). Case is ignored. Pairs that are not `a = b` are reported, not guessed.
 */
export function parseAliases(text: string): { aliases: Map<string, string>; bad: string[] } {
  const aliases = new Map<string, string>();
  const bad: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const item = part.trim();
    if (item === '') continue;
    const m = /^([^=]+?)\s*=\s*([^=]+)$/.exec(item);
    if (!m) {
      bad.push(item);
      continue;
    }
    aliases.set(m[1]!.trim().toUpperCase(), m[2]!.trim());
  }
  return { aliases, bad };
}

export interface MachineColumn {
  host: string;
  /** The newest export of that machine that holds the namespace. */
  export: ExportGroup;
  record: NamespaceRecord;
}

export interface SideBySide {
  machines: MachineColumn[];
  /** Per function, its row on each machine in the order of `machines` (null where the machine never called it). */
  rows: { key: string; cells: (FnRow | null)[]; calls: number }[];
}

/** One namespace on every machine that has it, each with its newest export; machines in alphabetical order. */
export function sideBySide(machines: readonly MachineGroup[], namespace: string, aliases: ReadonlyMap<string, string>): SideBySide {
  const newest = new Map<string, MachineColumn>();
  for (const m of machines) {
    const host = canonicalHost(m.host, aliases);
    for (const e of m.exports) {
      const record = e.records.find((r) => r.namespace === namespace);
      if (!record) continue;
      const seen = newest.get(host.toUpperCase());
      if (!seen || (e.at ?? Number.NEGATIVE_INFINITY) > (seen.export.at ?? Number.NEGATIVE_INFINITY)) newest.set(host.toUpperCase(), { host: seen?.host ?? host, export: e, record });
    }
  }
  const columns = [...newest.values()].sort((x, y) => x.host.localeCompare(y.host));
  const keys = new Set(columns.flatMap((c) => c.record.functions.map((f) => f.key)));
  const rows = [...keys].map((key) => {
    const cells = columns.map((c) => c.record.functions.find((f) => f.key === key) ?? null);
    return { key, cells, calls: cells.reduce((s, f) => s + (f?.calls ?? 0), 0) };
  });
  rows.sort((x, y) => y.calls - x.calls || byKey(x.key, y.key));
  return { machines: columns, rows };
}

// --- Summed over all machines ---------------------------------------------------------------------------------------

export interface MachineFn {
  key: string;
  /** Calls added up over the machines (each counted once, with its newest export). */
  calls: number;
  errors: number;
  /** Timed calls behind the mean, added up over the machines that timed the function; null on none. */
  timed: number | null;
  /** Mean over all timed calls of all machines (each machine's mean weighted by its timed calls); null without timing. */
  mean_ms: number | null;
  max_ms: number | null;
  /** Machines with a mean but no count of timed calls (Markdown): left out of the mean, as their weight is unknown. */
  unweighted: number;
  /** On how many of the machines the function is present. */
  machines: number;
}

export interface MachineSum {
  /** Machines counted: aliases are one machine, each with its newest export. */
  machines: number;
  calls: number;
  errors: number;
  /** Distinct functions over all machines. */
  functions: number;
  /** Startup cost added up over the machines that measured it; null when none did, never 0 for unknown. */
  startup_ms: number | null;
  /** Machines behind `startup_ms`. */
  startup_machines: number;
  /** Wrapped functions never called, added up over the machines whose source says; null when none does. */
  never_called: number | null;
  never_machines: number;
  /** Calls per ms of startup, only where every machine measured the startup; else null. */
  calls_per_ms: number | null;
  rows: MachineFn[];
}

/**
 * One namespace added up over every machine. Only the newest export of a machine counts (`sideBySide` picked it, and
 * two names of one machine are one), so nothing is added twice. The mean is weighted by the timed calls, never the
 * plain mean of the means; a machine that did not time a function adds its calls but no timed calls. Startup cost and
 * never-called are only known from some exports: they are summed over the machines that have them and say how many,
 * and stay null (unknown) when no machine has them.
 */
export function sumMachines(sides: SideBySide): MachineSum {
  const rows: MachineFn[] = sides.rows.map((r) => {
    let calls = 0;
    let errors = 0;
    let timed = 0;
    let total_ms = 0;
    let max: number | null = null;
    let present = 0;
    let unweighted = 0;
    for (const f of r.cells) {
      if (!f) continue;
      present++;
      calls += f.calls;
      errors += f.errors;
      if (f.timed !== null && f.mean_ms !== null) {
        timed += f.timed;
        total_ms += f.mean_ms * f.timed;
      } else if (f.mean_ms !== null) unweighted++;
      if (f.max_ms !== null) max = max === null ? f.max_ms : Math.max(max, f.max_ms);
    }
    return { key: r.key, calls, errors, timed: timed > 0 ? timed : null, mean_ms: timed > 0 ? total_ms / timed : null, max_ms: max, unweighted, machines: present };
  });
  let startup: number | null = null;
  let startup_machines = 0;
  let never: number | null = null;
  let never_machines = 0;
  for (const m of sides.machines) {
    const s = summarize(m.record);
    if (s.startup_ms !== null) {
      startup = (startup ?? 0) + s.startup_ms;
      startup_machines++;
    }
    if (s.never_called !== null) {
      never = (never ?? 0) + s.never_called;
      never_machines++;
    }
  }
  const calls = rows.reduce((sum, r) => sum + r.calls, 0);
  const all = sides.machines.length > 0 && startup_machines === sides.machines.length;
  return {
    machines: sides.machines.length,
    calls,
    errors: rows.reduce((sum, r) => sum + r.errors, 0),
    functions: rows.length,
    startup_ms: startup,
    startup_machines,
    never_called: never,
    never_machines,
    calls_per_ms: all && startup !== null && startup > 0 ? calls / startup : null,
    rows,
  };
}
