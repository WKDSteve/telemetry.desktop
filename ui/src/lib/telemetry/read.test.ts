import { describe, expect, it } from 'vitest';
import { aggregate, exportJson, exportJsonWithSchema, MARKDOWN_NEW, MARKDOWN_OLD, storeJson, T_EXPORT, T_STARTED } from './fixtures';
import { readNumber } from './markdown';
import { fnRow, medianBucket, neverCalled, summarize } from './metrics';
import { readFile, readInfo, wanted } from './read';
import type { FnStats, NamespaceRecord, ReadResult } from './types';

function rec(result: ReadResult): NamespaceRecord {
  if (result.kind !== 'record') throw new Error(`expected a record, got ${JSON.stringify(result)}`);
  return result.record;
}

describe('readFile: JSON export', () => {
  it('takes namespace, host and time from the envelope', () => {
    const r = rec(readFile('t/PC/2026-12-10/demo.nvim.json', exportJson('demo.nvim', 'DESKTOP', { commit: 'abc1234', branch: 'main' })));
    expect(r.source).toBe('export');
    expect(r.namespace).toBe('demo.nvim');
    expect(r.host).toBe('DESKTOP');
    expect(r.written_at).toBe(T_EXPORT);
    expect(r.started_at).toBe(T_STARTED);
    expect(r.sessions).toBe(12);
    expect(r.day_count).toBe(2);
    expect(r.info).toEqual({ commit: 'abc1234', branch: 'main' });
    expect(r.functions.map((f) => f.key).sort()).toEqual(['core.parse', 'core.render', 'ui.close', 'ui.open']);
  });

  it('reads an empty info written as [] as empty', () => {
    expect(rec(readFile('x/demo.json', exportJson('demo', 'H', []))).info).toEqual({});
    expect(readInfo([])).toEqual({});
    expect(readInfo({ a: 'x', n: 3, t: { no: 1 } })).toEqual({ a: 'x', n: '3' });
  });
});

describe('readFile: store and backup', () => {
  it('takes the namespace from the file name', () => {
    const r = rec(readFile('state/telemetry/lsp.nvim.json', storeJson()));
    expect(r.source).toBe('store');
    expect(r.namespace).toBe('lsp.nvim');
    expect(r.host).toBeNull();
    expect(r.written_at).toBe(T_EXPORT - 3600);
  });

  it('knows a backup by its time stamp and strips it from the name', () => {
    const r = rec(readFile('a/Backups/cmdlog.nvim-20260821-112729.json', storeJson()));
    expect(r.source).toBe('backup');
    expect(r.namespace).toBe('cmdlog.nvim');
  });

  it('reads a backup as SetupAll writes it ({namespace, backed_up_at, data})', () => {
    const text = JSON.stringify({ namespace: 'cmdlog.nvim', backed_up_at: T_EXPORT, data: aggregate() });
    const r = rec(readFile('a/Backups/cmdlog.nvim-20260821-112729.json', text));
    expect(r).toMatchObject({ source: 'backup', namespace: 'cmdlog.nvim', written_at: T_EXPORT, host: null });
  });

  it('takes the time from the name of a backup without saved_at', () => {
    const r = rec(readFile('a/Backups/x-20260821-112729.json', JSON.stringify({ data: aggregate() })));
    expect(r.written_at).toBe(Math.floor(new Date(2026, 7, 21, 11, 27, 29).getTime() / 1000));
  });

  it('reads a namespace that never saw a call (functions written as [])', () => {
    const r = rec(readFile('a/empty.json', JSON.stringify({ saved_at: 1, data: { functions: [], info: [] } })));
    expect(r.functions).toEqual([]);
  });
});

describe('readFile: what is not ours', () => {
  it('ignores _control.json, other JSON, corrupt files and notes', () => {
    expect(readFile('a/_control.json', '{"data":{"disabled":{"x":true}},"saved_at":1}').kind).toBe('ignored');
    expect(readFile('a/package.json', '{"name":"x"}').kind).toBe('ignored');
    expect(readFile('a/demo.json.corrupt', '\u0000\u0000').kind).toBe('ignored');
    expect(readFile('a/README.md', '# Notes\n\nnothing here').kind).toBe('ignored');
    expect(readFile('a/image.png', 'x').kind).toBe('ignored');
  });

  it('skips broken JSON and a broken aggregate with a reason', () => {
    const broken = readFile('a/demo.json', '{"data": ');
    expect(broken.kind).toBe('skipped');
    const bad = readFile('a/demo.json', JSON.stringify({ saved_at: 1, data: { functions: 'no' } }));
    expect(bad).toEqual({ kind: 'skipped', skipped: { path: 'a/demo.json', reason: 'data.functions is not an object' } });
  });

  it('drops entries without a number of calls, keeps the rest', () => {
    const r = rec(readFile('a/d.json', JSON.stringify({ saved_at: 1, data: { functions: { ok: { calls: 2 }, bad: { calls: 'x' }, worse: 3 } } })));
    expect(r.functions.map((f) => f.key)).toEqual(['ok']);
  });

  it('wants only .json and .md below the size limit', () => {
    expect(wanted('a.json', 10)).toBe(true);
    expect(wanted('a.MD', 10)).toBe(true);
    expect(wanted('a.json.corrupt', 10)).toBe(false);
    expect(wanted('a.json', 64 * 1024 * 1024)).toBe(false);
  });
});

describe('metrics like report.lua', () => {
  it('finds the median bucket where the running count reaches half', () => {
    expect(medianBucket([10, 100, 9, 0, 1])).toBe(1);
    expect(medianBucket([60, 0, 0, 0, 60])).toBe(0);
    expect(medianBucket([0, 0, 0, 0, 5])).toBe(4);
    expect(medianBucket([0, 0, 0, 0, 0])).toBeNull();
  });

  it('computes mean, max, median and outliers of a function', () => {
    const fns = aggregate()['functions'] as Record<string, FnStats>;
    const row = fnRow('core.parse', fns['core.parse']!);
    expect(row).toEqual({ key: 'core.parse', calls: 120, errors: 2, timed: 120, mean_ms: 2, max_ms: 1500, median_bucket: 1, outliers: 1 });
  });

  it('leaves the distribution out for data without buckets, and timing out for counting only', () => {
    expect(fnRow('a', { calls: 4, timing: { n: 4, total_ms: 8, max_ms: 3 } })).toMatchObject({ timed: 4, mean_ms: 2, median_bucket: null, outliers: null });
    expect(fnRow('b', { calls: 4 })).toMatchObject({ timed: null, mean_ms: null, max_ms: null });
  });

  it('sums a namespace', () => {
    const s = summarize(rec(readFile('x/demo.json', exportJson('demo', 'H', { commit: 'c0ffee1' }))));
    expect(s).toMatchObject({ calls: 158, errors: 2, functions: 4, timed_functions: 3, max_ms: 1500, outliers: 1, commit: 'c0ffee1', branch: null });
    expect(s.busiest?.key).toBe('core.parse');
  });
});

describe('wrapped and startup of runtime-telemetry-export/1', () => {
  it('knows the functions never called and the startup cost', () => {
    const r = rec(readFile('x/demo.json', exportJsonWithSchema('demo', 'H')));
    expect(r.wrapped).toBe(5);
    expect(neverCalled(r)).toEqual(['core.cold']);
    expect(summarize(r)).toMatchObject({ never_called: 1, startup_ms: 2, calls_per_ms: 79 });
  });

  it('says unknown, never 0, for an export without the fields', () => {
    const r = rec(readFile('x/demo.json', exportJson('demo', 'H')));
    expect(r.wrapped_keys).toBeNull();
    expect(neverCalled(r)).toBeNull();
    expect(summarize(r)).toMatchObject({ never_called: null, startup_ms: null, calls_per_ms: null });
  });

  it('keeps an empty wrapped list apart from a missing one, and reads a broken one as unknown', () => {
    const doc = (extra: Record<string, unknown>) => JSON.stringify({ namespace: 'demo', host: 'H', data: aggregate(), ...extra });
    expect(rec(readFile('x/demo.json', doc({ wrapped: [] }))).wrapped).toBe(0);
    expect(rec(readFile('x/demo.json', doc({ wrapped: ['a', 1] }))).wrapped_keys).toBeNull();
    expect(rec(readFile('x/demo.json', doc({ wrapped: {} }))).wrapped_keys).toBeNull();
    expect(rec(readFile('x/demo.json', doc({ startup: [{ root: 'demo' }, { root: '', self_ms: 1 }] }))).startup).toBeNull();
  });
});

describe('Markdown reports', () => {
  it('reads the older table (no distribution columns)', () => {
    const r = rec(readFile('_Telemetry/Workstation/08262026/demo.nvim.md', MARKDOWN_OLD));
    expect(r).toMatchObject({ namespace: 'demo.nvim', source: 'markdown', wrapped: 1200, sessions: 7, day_count: null, info: {} });
    expect(r.started_at).toBe(Math.floor(new Date(2026, 7, 21, 11, 26).getTime() / 1000));
    expect(r.functions).toEqual([
      { key: 'core.lang.is_source', calls: 12000, errors: 0, timed: null, mean_ms: null, max_ms: null, median_bucket: null, outliers: null },
      { key: 'core.parse', calls: 345, errors: 3, timed: null, mean_ms: 0.25, max_ms: null, median_bucket: null, outliers: null },
    ]);
  });

  it('reads the newer table with max, median, outliers and the info line', () => {
    const r = rec(readFile('x/demo.nvim.md', MARKDOWN_NEW));
    expect(r.info).toEqual({ branch: 'main', commit: 'abc1234' });
    expect(r.wrapped).toBe(88);
    expect(r.functions[1]).toEqual({ key: 'ui.ghost.clear', calls: 118, errors: 1, timed: null, mean_ms: 12.5, max_ms: 1800, median_bucket: 1, outliers: 2 });
    expect(r.functions[0]).toMatchObject({ median_bucket: 0, outliers: 0 });
    expect(r.functions[2]).toMatchObject({ median_bucket: null, outliers: null, mean_ms: null });
    expect(summarize(r)).toMatchObject({ calls: 3820, timed_functions: 2, outliers: 2, max_ms: 1800 });
  });

  it('reads a report without calls, and refuses a table that does not hold together', () => {
    const empty = rec(readFile('x/e.md', '# e — telemetry\n\n**stopped** · counting · 3 wrapped · 0 calls · 1 session(s)\n\n_(no calls recorded)_\n'));
    expect(empty.functions).toEqual([]);
    const broken = readFile('x/b.md', '# b — telemetry\n\n| Function | Calls | Ø ms | Errors |\n| --- | ---: | ---: | ---: |\n| `a` | 1 | — |\n');
    expect(broken.kind).toBe('skipped');
  });

  it('reads the numbers report.lua writes', () => {
    expect(readNumber('3 820')).toBe(3820);
    expect(readNumber('1 000')).toBe(1000);
    expect(readNumber('—')).toBeNull();
    expect(readNumber('x')).toBeNull();
  });
});
