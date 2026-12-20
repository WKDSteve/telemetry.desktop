import { describe, expect, it } from 'vitest';
import { groupRecords } from './archive';
import { canonicalHost, compareRecords, inOrder, parseAliases, sideBySide, sumMachines } from './compare';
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

describe('summed over all machines', () => {
  const json = (host: string, at: number, functions: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ namespace: 'demo.nvim', exported_at: at, host, ...extra, data: { started_at: 1, functions, info: [] } });
  const t = (calls: number, total_ms: number) => ({ calls, timing: { n: calls, total_ms } });
  const sum = (files: [string, string][], aliases = '') => {
    const machines = groupRecords(files.map(([p, text]) => read(p, text)));
    return sumMachines(sideBySide(machines, 'demo.nvim', parseAliases(aliases).aliases));
  };

  it('adds the calls of two machines and weights the mean by the timed calls', () => {
    const s = sum([
      ['t/A/x/demo.nvim.json', json('A', 100, { f: t(10, 10) })],
      ['t/B/x/demo.nvim.json', json('B', 100, { f: t(90, 270), g: { calls: 4 } })],
    ]);
    expect(s).toMatchObject({ machines: 2, calls: 104, functions: 2 });
    const f = s.rows.find((r) => r.key === 'f')!;
    // 1 ms over 10 calls and 3 ms over 90: (10 + 270) / 100 = 2.8, not (1 + 3) / 2.
    expect(f).toMatchObject({ calls: 100, timed: 100, machines: 2 });
    expect(f.mean_ms).toBeCloseTo(2.8);
  });

  it('counts only the newest export of a machine', () => {
    const s = sum([
      ['t/A/old/demo.nvim.json', json('A', 100, { f: { calls: 1000 } })],
      ['t/A/new/demo.nvim.json', json('A', 200, { f: { calls: 7 } })],
    ]);
    expect(s.machines).toBe(1);
    expect(s.rows[0]).toMatchObject({ calls: 7, machines: 1 });
  });

  it('counts a machine under two names once', () => {
    const files: [string, string][] = [
      ['t/PC/old/demo.nvim.json', json('PC', 100, { f: t(5, 5) })],
      ['t/STEVESPC/new/demo.nvim.json', json('STEVESPC', 300, { f: t(8, 16) })],
      ['t/TRI/x/demo.nvim.json', json('TRI', 200, { f: t(2, 2) })],
    ];
    expect(sum(files).calls).toBe(15);
    const merged = sum(files, 'pc = stevespc');
    expect(merged.machines).toBe(2);
    expect(merged.calls).toBe(10);
    expect(merged.rows[0]!.mean_ms).toBeCloseTo(18 / 10);
  });

  it('keeps unknown values unknown: no startup, never-called or timing becomes 0', () => {
    const s = sum([
      ['t/A/x/demo.nvim.json', json('A', 100, { f: { calls: 3 } })],
      ['t/B/x/demo.nvim.json', json('B', 100, { f: { calls: 4 } })],
    ]);
    expect(s).toMatchObject({ startup_ms: null, startup_machines: 0, never_called: null, never_machines: 0, calls_per_ms: null });
    expect(s.rows[0]).toMatchObject({ calls: 7, timed: null, mean_ms: null, max_ms: null });
  });

  it('sums startup over the machines that measured it and says how many', () => {
    const withStartup = (ms: number) => ({ startup: [{ root: 'demo', self_ms: ms }], wrapped: ['f', 'h'] });
    const s = sum([
      ['t/A/x/demo.nvim.json', json('A', 100, { f: { calls: 3 } }, withStartup(20))],
      ['t/B/x/demo.nvim.json', json('B', 100, { f: { calls: 4 } })],
    ]);
    expect(s.startup_machines).toBe(1);
    expect(s.startup_ms).toBe(20);
    expect(s.never_machines).toBe(1);
    expect(s.never_called).toBe(1);
    // B has no startup figure, so calls per ms would mix a partial cost with all calls.
    expect(s.calls_per_ms).toBeNull();
  });

  it('shows on how many machines a function exists, and sums a function of one machine alone', () => {
    const s = sum([
      ['t/A/x/demo.nvim.json', json('A', 100, { only_a: t(6, 12), both: { calls: 1 } })],
      ['t/B/x/demo.nvim.json', json('B', 100, { both: t(2, 8) })],
    ]);
    expect(s.rows.find((r) => r.key === 'only_a')).toMatchObject({ calls: 6, machines: 1 });
    // "both" was timed on B only: its mean comes from the 2 timed calls, its calls from both.
    expect(s.rows.find((r) => r.key === 'both')).toMatchObject({ calls: 3, timed: 2, mean_ms: 4, machines: 2 });
  });

  it('leaves a mean without a count of timed calls out of the mean and counts it', () => {
    const md = { ...fnRow('f', { calls: 50 }), mean_ms: 9 };
    const s = sumMachines({ machines: [], rows: [{ key: 'f', calls: 60, cells: [md, fnRow('f', t(10, 20))] }] });
    expect(s.rows[0]).toMatchObject({ calls: 60, timed: 10, mean_ms: 2, unweighted: 1, machines: 2 });
  });

  it('works for one machine and for none', () => {
    const one = sum([['t/A/x/demo.nvim.json', json('A', 100, { f: t(4, 8) })]]);
    expect(one).toMatchObject({ machines: 1, calls: 4 });
    expect(one.rows[0]!.mean_ms).toBe(2);
    expect(sumMachines({ machines: [], rows: [] })).toMatchObject({ machines: 0, calls: 0, startup_ms: null, calls_per_ms: null, rows: [] });
  });
});
