// Reads the Markdown report runtime-analysis.nvim writes per namespace (`report.markdown` in `telemetry/report.lua`),
// the only form the older exports of the archive have. Its shape:
//
//   # <namespace> — telemetry
//
//   **stopped** · counting + args + timing · 88 wrapped · 3 820 calls · 20 session(s)
//   Collecting since 2026-10-29 22:36.
//   _branch=main · commit=abc1234_                                  (only when the namespace has info)
//
//   | Function | Calls | Ø ms | Errors |                            (older, or no buckets)
//   | Function | Calls | Ø ms | Max ms | Median | ≥ 1 s | Errors |  (since runtime-analysis.nvim@0069de2)
//   | `key` | 3 698 | 0.00 | — |
//
// Numbers group thousands with a space; `—` is "not measured". Only the first table is read: the sections after it
// (argument profiles, timing distributions) repeat what it summarizes. The Markdown has no day buckets, and its mean is
// rounded to two decimals.

import { BUCKET_LABELS, type FnRow, type NamespaceRecord } from './types';

const TITLE = /^# (.+?) — telemetry\s*$/;
const SINCE = /^Collecting since (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})\./;
const INFO = /^_(.+)_\s*$/;

/** A number as `num()` of report.lua writes it ("3 820"), or null for "—" and anything that is not a number. */
export function readNumber(cell: string): number | null {
  const text = cell.trim().replace(/[\s  ]/g, '');
  if (text === '' || text === '—' || text === '-') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function cells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  return trimmed
    .slice(1, -1)
    .split('|')
    .map((c) => c.trim());
}

function unquote(cell: string): string {
  return cell.length >= 2 && cell.startsWith('`') && cell.endsWith('`') ? cell.slice(1, -1) : cell;
}

function readInfoLine(text: string): Record<string, string> {
  const info: Record<string, string> = {};
  for (const part of text.split(' · ')) {
    const at = part.indexOf('=');
    if (at > 0) info[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return info;
}

type Parsed = Omit<NamespaceRecord, 'path'>;

/**
 * The record of one report, null when the text is not such a report (another Markdown file), or a reason when it is
 * one but its table does not hold together.
 */
export function parseMarkdown(text: string): Parsed | string | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const title = TITLE.exec(lines[0] ?? '');
  if (!title) return null;
  const namespace = title[1]!.trim();

  let wrapped: number | null = null;
  let sessions: number | null = null;
  let started: number | null = null;
  let info: Record<string, string> = {};
  let at = 1;
  for (; at < lines.length; at++) {
    const line = lines[at]!;
    if (line.startsWith('|') || line.startsWith('_(no calls')) break;
    if (line.startsWith('**')) {
      const w = /·\s*([\d\s  ]+?)\s+wrapped/.exec(line);
      const s = /·\s*(\d+)\s+session\(s\)/.exec(line);
      if (w) wrapped = readNumber(w[1]!);
      if (s) sessions = Number(s[1]);
      continue;
    }
    const since = SINCE.exec(line);
    if (since) {
      const [, y, mo, d, h, mi] = since.map(Number) as number[];
      started = Math.floor(new Date(y!, mo! - 1, d!, h!, mi!).getTime() / 1000);
      continue;
    }
    const infoLine = INFO.exec(line);
    if (infoLine && infoLine[1]!.includes('=')) info = readInfoLine(infoLine[1]!);
  }

  const functions: FnRow[] = [];
  const head = cells(lines[at] ?? '');
  if (head) {
    const col = (name: string) => head.indexOf(name);
    const iKey = col('Function');
    const iCalls = col('Calls');
    const iMean = col('Ø ms');
    const iErrors = col('Errors');
    const iMax = col('Max ms');
    const iMedian = col('Median');
    const iOut = col('≥ 1 s');
    if (iKey < 0 || iCalls < 0) return `the table of ${namespace} has no Function and Calls columns`;
    for (let i = at + 2; i < lines.length; i++) {
      const row = cells(lines[i]!);
      if (!row) break;
      if (row.length !== head.length) return `row ${i + 1} of ${namespace} has ${row.length} cells, the head ${head.length}`;
      const calls = readNumber(row[iCalls]!);
      if (calls === null) return `row ${i + 1} of ${namespace} has no number of calls`;
      const medianText = iMedian >= 0 ? row[iMedian]! : '—';
      const median = (BUCKET_LABELS as readonly string[]).indexOf(medianText);
      const outCell = iOut >= 0 ? row[iOut]! : '—';
      // "12 (40 % of time)" or "—" (no call >= 1 s): only meaningful where the row has a distribution at all.
      const outliers = median >= 0 ? (readNumber(outCell.split('(')[0] ?? '') ?? 0) : null;
      functions.push({
        key: unquote(row[iKey]!),
        calls,
        errors: iErrors >= 0 ? (readNumber(row[iErrors]!) ?? 0) : 0,
        timed: null,
        mean_ms: iMean >= 0 ? readNumber(row[iMean]!) : null,
        max_ms: iMax >= 0 ? readNumber(row[iMax]!) : null,
        median_bucket: median >= 0 ? median : null,
        outliers,
      });
    }
  }

  return {
    namespace,
    source: 'markdown',
    host: null,
    written_at: null,
    started_at: started,
    sessions,
    wrapped,
    wrapped_keys: null,
    startup: null,
    info,
    day_count: null,
    functions,
  };
}
