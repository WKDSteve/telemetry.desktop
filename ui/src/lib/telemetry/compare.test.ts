import { describe, expect, it } from 'vitest';
import { groupRecords } from './archive';
import { canonicalHost, compareRecords, inOrder, parseAliases, sideBySide } from './compare';
import { MARKDOWN_NEW } from './fixtures';
import { fnRow } from './metrics';
import { readFile } from './read';
import type { FnStats, NamespaceRecord } from './types';

function rec(fns: Record<string, FnStats>, over: Partial<NamespaceRecord> = {}): NamespaceRecord {
  return {
    namespace: 'demo.nvim',
    source: 'export',
    path: 'a/demo.nvim.json',
    host: 'HOST',
    written_at: 100,
    started_at: 10,
    sessions: 1,
    wrapped: null,
    wrapped_keys: null,
    startup: null,
    info: { commit: 'abc1234' },
    day_count: 0,
    functions: Object.entries(fns).map(([k, s]) => fnRow(k, s)),
    ...over,
  };
}

const timed = (calls: number, total_ms: number): FnStats => ({ calls, timing: { n: calls, total_ms } });

function read(path: string, text: string): NamespaceRecord {
  const r = readFile(path, text);
  if (r.kind !== 'record') throw new Error(`${path}: not a record`);
  return r.record;
}

describe('compareRecords', () => {
  const a = rec({ hot: timed(10, 20), quiet: { calls: 5 }, busy: timed(100, 100) });
  const b = rec(
    { hot: timed(30, 100), quiet: { calls: 5 }, busy: timed(101, 102), fresh: { calls: 7 }, gone: { calls: 0 } },
    { path: 'b/demo.nvim.json', written_at: 200 },
  );
  const cmp = compareRecords(a, b);

  it('classifies by the delta: new without calls in A, cold when the count did not move, else changed', () => {
    expect(cmp.rows.map((r) => `${r.kind}:${r.key}`)).toEqual(['new:fresh', 'changed:hot', 'changed:busy', 'cold:quiet']);
    expect(cmp.counts).toEqual({ new: 1, changed: 2, cold: 1 });
    expect(cmp.total_a).toBe(115);
    expect(cmp.total_b).toBe(143);
  });

  it('gives the delta, its share of A, and the mean of the calls in between', () => {
    const hot = cmp.rows.find((r) => r.key === 'hot')!;
    expect(hot).toMatchObject({ a: 10, b: 30, delta: 20, delta_pct: 2, period_timed: 20 });
    // 100 ms for 30 calls minus 20 ms for 10: 80 ms over the 20 calls in between.
    expect(hot.period_mean_ms).toBeCloseTo(4);
    expect(cmp.rows.find((r) => r.key === 'fresh')).toMatchObject({ delta_pct: null, period_timed: null, period_mean_ms: null });
    expect(cmp.rows.find((r) => r.key === 'quiet')).toMatchObject({ delta: 0, period_timed: null });
  });

  it('says nothing when both are one collection on the same code', () => {
    expect(cmp.notes).toEqual([]);
  });

  it('warns when the collections differ, the code changed or counts fell', () => {
    const other = rec({ hot: timed(3, 3) }, { started_at: 99, info: { commit: 'def5678' } });
    expect(compareRecords(a, other).notes).toEqual([
      { kind: 'started-differs', a: 10, b: 99 },
      { kind: 'code-changed', a: 'abc1234', b: 'def5678' },
      // hot fell from 10 to 3; quiet and busy are missing in B, so they fell to 0
      { kind: 'counts-fell', functions: 3 },
    ]);
    // A short and a full id of the same commit are the same code.
    const same = { functions: a.functions };
    const full = rec({}, { ...same, info: { commit: 'abc1234ffffffffffffffffffffffffffffffff' } });
    expect(compareRecords(a, full).notes).toEqual([]);
    expect(compareRecords(a, rec({}, { ...same, started_at: null, info: {} })).notes).toEqual([{ kind: 'started-unknown' }, { kind: 'code-unknown' }]);
  });

  it('compares Markdown with JSON: the start to the minute, no mean of the period', () => {
    const md = read('PC/2026-11-01/demo.nvim.md', MARKDOWN_NEW);
    const start = md.started_at!;
    const json = rec(
      { 'ui.ghost.current': timed(4000, 10), 'ui.ghost.clear': timed(118, 1475), 'completion.acceptable': { calls: 4 } },
      { started_at: start + 37, info: { commit: 'abc1234' } },
    );
    const cmp2 = compareRecords(md, json);
    expect(cmp2.notes).toEqual([{ kind: 'markdown' }]);
    expect(cmp2.rows.map((r) => `${r.kind}:${r.key}:${r.delta}`)).toEqual([
      'changed:ui.ghost.current:302',
      'cold:ui.ghost.clear:0',
      'cold:completion.acceptable:0',
    ]);
    expect(cmp2.rows.every((r) => r.period_mean_ms === null)).toBe(true);
    // Beyond the minute the Markdown names, it is another collection.
    expect(compareRecords(md, rec({}, { started_at: start + 61 })).notes[0]).toEqual({ kind: 'started-differs', a: start, b: start + 61 });
  });

  it('puts the earlier file first', () => {
    expect(inOrder(b, a)).toEqual([a, b]);
    expect(inOrder(rec({}, { written_at: null, path: 'z' }), a)).toEqual([a, expect.objectContaining({ path: 'z' })]);
    // A file without a time of its own (Markdown) takes the time it is given, e.g. the day of its export folder.
    const md = rec({}, { written_at: null, path: 'md' });
    expect(inOrder(a, md, (r) => r.written_at ?? 50)).toEqual([md, a]);
  });
});

describe('machines side by side', () => {
  it('reads aliases and reports what is no pair', () => {
    const { aliases, bad } = parseAliases('PC = DESKTOP,\n laptop=SERVER, nonsense , a=b=c');
    expect([...aliases]).toEqual([
      ['PC', 'DESKTOP'],
      ['LAPTOP', 'SERVER'],
    ]);
    expect(bad).toEqual(['nonsense', 'a=b=c']);
    expect(canonicalHost('pc', aliases)).toBe('DESKTOP');
    expect(canonicalHost('OTHER', aliases)).toBe('OTHER');
    // A loop ends instead of hanging.
    expect(canonicalHost('X', parseAliases('X = Y, Y = X').aliases)).toBe('X');
  });

  it('takes the newest export of each machine and merges aliases', () => {
    const json = (host: string, at: number, calls: number) =>
      JSON.stringify({ namespace: 'demo.nvim', exported_at: at, host, data: { started_at: 1, functions: { f: { calls } }, info: [] } });
    const records = [
      read('t/PC/old/demo.nvim.json', json('PC', 100, 1)),
      read('t/PC/new/demo.nvim.json', json('DESKTOP', 300, 3)),
      read('t/SERVER/x/demo.nvim.json', json('SERVER', 200, 2)),
      read('t/SERVER/x/other.nvim.json', JSON.stringify({ namespace: 'other.nvim', exported_at: 200, host: 'SERVER', data: { functions: { g: { calls: 9 } }, info: [] } })),
    ];
    const machines = groupRecords(records);
    const plain = sideBySide(machines, 'demo.nvim', new Map());
    expect(plain.machines.map((m) => `${m.host}:${m.export.at}`)).toEqual(['DESKTOP:300', 'PC:100', 'SERVER:200']);
    const merged = sideBySide(machines, 'demo.nvim', parseAliases('PC = DESKTOP').aliases);
    expect(merged.machines.map((m) => `${m.host}:${m.export.at}`)).toEqual(['DESKTOP:300', 'SERVER:200']);
    expect(merged.rows).toEqual([{ key: 'f', calls: 5, cells: [expect.objectContaining({ calls: 3 }), expect.objectContaining({ calls: 2 })] }]);
  });
});
