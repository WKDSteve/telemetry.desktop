// Groups the namespace records of a folder into exports, and the exports by machine.
//
// An export is the folder a file lies in (`archiv/PC/16112026/` holds one export of PC). A backup folder
// (`Backups/`) is an export of its own, beside the one it lies in; a `raw/` folder below a JSON export is the store
// copied 1:1 next to it and belongs to that export. The machine is the export's `host` when its files name one (the JSON
// export), else the folder above the export (`<machine>/<export>/`), as the telemetry vault is laid out
// (`<machine>/current/`, `<machine>/<day>/`, `archiv/<machine>/<day>/`); with nothing above it, it is unknown. A folder name that differs from `host` only in case (`OHANA`, `ohana`)
// is used as written there. The moment of an export is the latest time its files were written;
// Markdown carries none, so the folder's name is read as a date (`YYYY-MM-DD`, or the eight digits of the older
// folders, DDMMYYYY on PC and MMDDYYYY on the Workstation, told apart where the digits allow it).

import type { NamespaceRecord, SourceKind } from './types';

export const UNKNOWN_HOST = '?';

/** The name a machine is shown under: its alias target, else itself. Follows a chain, never a loop. */
export function canonicalHost(host: string, aliases: ReadonlyMap<string, string>): string {
  let name = host;
  const seen = new Set<string>();
  for (;;) {
    const key = name.toUpperCase();
    const next = aliases.get(key);
    if (next === undefined || seen.has(key)) return name;
    seen.add(key);
    name = next;
  }
}

export interface ExportGroup {
  /** The folder of the export, `/` separated, the chosen folder's own name first. */
  dir: string;
  /** Its last segment, as shown; `current` is shown as `aktueller Stand`. */
  name: string;
  host: string;
  /** Where `host` came from: the files (`file`), the folder above (`path`), a pair the person named (`alias`) or nowhere
      (`unknown`). */
  host_from: 'file' | 'path' | 'alias' | 'unknown';
  /** Unix seconds, null when neither the files nor the name tell. */
  at: number | null;
  /** Where `at` came from; `name-guess` when the eight digits could be either order. */
  at_from: 'file' | 'name' | 'name-guess' | 'none';
  sources: SourceKind[];
  records: NamespaceRecord[];
}

export interface MachineGroup {
  host: string;
  exports: ExportGroup[];
}

function dirOf(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
}

function lastSegment(dir: string): string {
  const at = dir.lastIndexOf('/');
  return at < 0 ? dir : dir.slice(at + 1);
}

/** The folder of the telemetry vault that is overwritten in place: neither a machine nor a day. */
const CURRENT = 'current';

/** The machine a folder layout names: the segment above the export, skipping `Backups`, a `raw` or `raw-*` store copy and `current`. */
export function hostFromPath(dir: string): string | null {
  const parts = dir.split('/').filter((p) => p !== '');
  if (parts.length > 0 && parts[parts.length - 1]!.toLowerCase() === 'backups') parts.pop();
  if (/^raw(-|$)/i.test(parts.at(-1) ?? '')) parts.pop();
  parts.pop();
  while (parts.at(-1)?.toLowerCase() === CURRENT) parts.pop();
  return parts.at(-1) ?? null;
}

function localDay(y: number, m: number, d: number): number | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(y, m - 1, d);
  return date.getMonth() === m - 1 ? Math.floor(date.getTime() / 1000) : null;
}

/** The day a folder's name gives, and whether it had to be guessed (both DDMM and MMDD possible: DDMM wins). */
export function dateFromName(name: string): { at: number; guessed: boolean } | null {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(name);
  if (iso) {
    const at = localDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return at === null ? null : { at, guessed: false };
  }
  const eight = /(?:^|\D)(\d{2})(\d{2})(\d{4})(?:\D|$)/.exec(name);
  if (!eight) return null;
  const a = Number(eight[1]);
  const b = Number(eight[2]);
  const y = Number(eight[3]);
  const ddmm = localDay(y, b, a);
  const mmdd = localDay(y, a, b);
  if (ddmm !== null && mmdd === null) return { at: ddmm, guessed: false };
  if (mmdd !== null && ddmm === null) return { at: mmdd, guessed: false };
  if (ddmm !== null) return { at: ddmm, guessed: a !== b };
  return null;
}

function mostCommon(values: string[]): string | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 0;
  for (const [v, n] of counts) {
    if (n > bestCount || (n === bestCount && best !== null && v < best)) {
      best = v;
      bestCount = n;
    }
  }
  return best;
}

/** Folders below an export: its files by directory, with a `raw/` store copy folded into the export above it. */
function byExport(records: readonly NamespaceRecord[]): Map<string, NamespaceRecord[]> {
  const byDir = new Map<string, NamespaceRecord[]>();
  for (const r of records) {
    const dir = dirOf(r.path);
    const list = byDir.get(dir);
    if (list) list.push(r);
    else byDir.set(dir, [r]);
  }
  for (const [dir, list] of [...byDir]) {
    if (lastSegment(dir).toLowerCase() !== 'raw') continue;
    const above = byDir.get(dirOf(dir));
    if (!above?.some((r) => r.source === 'export')) continue;
    const have = new Set(above.map((r) => r.namespace));
    above.push(...list.filter((r) => !have.has(r.namespace)));
    byDir.delete(dir);
  }
  return byDir;
}

/**
 * The exports of a folder, by machine. A namespace that is in an export twice (its `.json` beside its `.md`) is kept
 * once: the JSON, which has what the Markdown rounds or leaves out. `aliases` (old name in upper case -> new name) puts
 * a machine that appears under two names together.
 */
export function groupRecords(records: readonly NamespaceRecord[], aliases: ReadonlyMap<string, string> = new Map()): MachineGroup[] {
  const byDir = byExport(records);

  const exports: ExportGroup[] = [];
  for (const [dir, list] of byDir) {
    const kept = new Map<string, NamespaceRecord>();
    for (const r of list) {
      const have = kept.get(r.namespace);
      if (!have || (have.source === 'markdown' && r.source !== 'markdown')) kept.set(r.namespace, r);
    }
    const recs = [...kept.values()].sort((a, b) => (a.namespace < b.namespace ? -1 : a.namespace > b.namespace ? 1 : 0));

    const fileHost = mostCommon(recs.map((r) => r.host).filter((h): h is string => h !== null));
    const pathHost = hostFromPath(dir);
    // The same name in another case (`ohana` in the files, `OHANA` in the layout) is one machine: the folder's spelling.
    const folderWins = pathHost !== null && fileHost !== null && fileHost.toLowerCase() === pathHost.toLowerCase();
    const named = (folderWins ? pathHost : (fileHost ?? pathHost)) ?? UNKNOWN_HOST;
    const host = canonicalHost(named, aliases);
    const hostFrom = host !== named ? 'alias' : folderWins ? 'path' : fileHost ? 'file' : pathHost ? 'path' : 'unknown';

    const written = recs.map((r) => r.written_at).filter((t): t is number => t !== null);
    let at: number | null = null;
    let atFrom: ExportGroup['at_from'] = 'none';
    if (written.length > 0) {
      at = Math.max(...written);
      atFrom = 'file';
    } else {
      const fromName = dateFromName(lastSegment(dir));
      if (fromName) {
        at = fromName.at;
        atFrom = fromName.guessed ? 'name-guess' : 'name';
      }
    }

    exports.push({
      dir,
      name: lastSegment(dir).toLowerCase() === CURRENT ? 'aktueller Stand' : lastSegment(dir) || dir,
      host,
      host_from: hostFrom,
      at,
      at_from: atFrom,
      sources: [...new Set(recs.map((r) => r.source))].sort(),
      records: recs,
    });
  }

  // Machine names have no letter case: a pair typed `tri-1 = workstation` must meet the folder `Workstation`.
  const byHost = new Map<string, ExportGroup[]>();
  for (const e of exports) {
    const key = e.host.toUpperCase();
    const list = byHost.get(key);
    if (list) list.push(e);
    else byHost.set(key, [e]);
  }
  const machines: MachineGroup[] = [];
  for (const list of byHost.values()) {
    // Shown as a folder writes it, else as the first export names it.
    const host = (list.find((e) => e.host_from === 'path') ?? list[0]!).host;
    for (const e of list) e.host = host;
    // Oldest first; an export without a time goes last, by its folder.
    list.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || (a.dir < b.dir ? -1 : 1));
    machines.push({ host, exports: list });
  }
  machines.sort((a, b) => (a.host === UNKNOWN_HOST ? 1 : b.host === UNKNOWN_HOST ? -1 : a.host < b.host ? -1 : 1));
  return machines;
}

/**
 * The code states each namespace was measured on, over every export given: namespace -> the distinct `info.commit`
 * values. Each namespace is its own plugin with its own commit, so one export holds many commits by design; a mixed
 * state is one namespace with two commits (two machines on different code, or code that moved between two exports).
 */
export function commitsByNamespace(machines: readonly MachineGroup[]): Map<string, string[]> {
  const seen = new Map<string, Set<string>>();
  for (const m of machines) {
    for (const e of m.exports) {
      for (const r of e.records) {
        const commit = r.info['commit'];
        if (typeof commit !== 'string' || commit === '') continue;
        const set = seen.get(r.namespace);
        if (set) set.add(commit);
        else seen.set(r.namespace, new Set([commit]));
      }
    }
  }
  const out = new Map<string, string[]>();
  for (const [ns, set] of seen) out.set(ns, [...set].sort());
  return out;
}
