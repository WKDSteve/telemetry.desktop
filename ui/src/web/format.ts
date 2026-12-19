// How the page writes numbers, durations and times: German grouping, local time. One place, so every table agrees.

import { UNKNOWN_HOST } from '../lib/telemetry/archive';
import { BUCKET_LABELS, type SourceKind } from '../lib/telemetry/types';

const int = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const ms2 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = new Intl.DateTimeFormat('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit' });
const dayTime = new Intl.DateTimeFormat('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

export const DASH = '—';

export function fmtInt(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : int.format(n);
}

/** A count with its noun in the right number: "1 Datei", "3 Dateien". */
export function count(n: number, one: string, many: string): string {
  return `${int.format(n)} ${n === 1 ? one : many}`;
}

const one = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A small ratio with one decimal, as the plugin writes it: 12 calls for 40 ms of startup are "0,3", not "0". */
export function fmtRate(n: number): string {
  return one.format(n);
}

export function fmtMs(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : `${ms2.format(n)} ms`;
}

/** A measured figure, or "unbekannt" where the source cannot say: never to be read as 0. */
export function fmtKnown(n: number | null | undefined, write: (n: number) => string): string {
  return n === null || n === undefined ? 'unbekannt' : write(n);
}

export function fmtBucket(i: number | null | undefined): string {
  return i === null || i === undefined ? DASH : (BUCKET_LABELS[i] ?? DASH);
}

/** Unix seconds as a local day, with the time when `withTime`. */
export function fmtTime(at: number | null | undefined, withTime = false): string {
  if (at === null || at === undefined) return DASH;
  return (withTime ? dayTime : day).format(new Date(at * 1000));
}

export function fmtHost(host: string): string {
  return host === UNKNOWN_HOST ? 'unbekannter Rechner' : host;
}

const SOURCE: Record<SourceKind, string> = {
  export: 'JSON-Export',
  store: 'Store',
  backup: 'Backup',
  markdown: 'Markdown',
};

export function fmtSource(kind: SourceKind): string {
  return SOURCE[kind];
}

/** A commit as a short id: the first seven characters, as git shows it. */
export function fmtCommit(commit: string | null): string {
  return commit === null ? DASH : commit.slice(0, 7);
}

const signed = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0, signDisplay: 'exceptZero' });

/** A change with its sign: "+20", "−3", "0". */
export function fmtSigned(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : signed.format(n);
}

/** A share as a change in percent: 2 -> "+200 %"; null (no base) -> the dash. */
export function fmtPct(share: number | null | undefined): string {
  return share === null || share === undefined ? DASH : `${signed.format(share * 100)} %`;
}
