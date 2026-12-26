import { describe, expect, it } from 'vitest';
import { commitsByNamespace, dateFromName, groupRecords, hostFromPath, UNKNOWN_HOST } from './archive';
import { exportJson, MARKDOWN_NEW, MARKDOWN_OLD, storeJson, T_EXPORT } from './fixtures';
import { readFile } from './read';
import type { NamespaceRecord } from './types';

function records(files: Record<string, string>): NamespaceRecord[] {
  const out: NamespaceRecord[] = [];
  for (const [path, text] of Object.entries(files)) {
    const r = readFile(path, text);
    if (r.kind === 'record') out.push(r.record);
  }
  return out;
}

const day = (y: number, m: number, d: number) => Math.floor(new Date(y, m - 1, d).getTime() / 1000);

describe('host and date from the folder', () => {
  it('takes the folder above the export as the machine, skipping Backups', () => {
    expect(hostFromPath('_Telemetry/PC/16112026')).toBe('PC');
    expect(hostFromPath('_Telemetry/Workstation/vor 08062026/Backups')).toBe('Workstation');
    expect(hostFromPath('16112026')).toBeNull();
  });

  it('reads the names of the archive', () => {
    expect(dateFromName('2026-12-15')).toEqual({ at: day(2026, 12, 15), guessed: false });
    expect(dateFromName('27082026')).toEqual({ at: day(2026, 8, 27), guessed: false });
    expect(dateFromName('27082026_2')).toEqual({ at: day(2026, 8, 27), guessed: false });
    expect(dateFromName('08262026')).toEqual({ at: day(2026, 8, 26), guessed: false });
    // 01.11. or January 11th: DDMM wins and says so.
    expect(dateFromName('01112026')).toEqual({ at: day(2026, 11, 1), guessed: true });
    expect(dateFromName('11112026')).toEqual({ at: day(2026, 11, 11), guessed: false });
    expect(dateFromName('Backups')).toBeNull();
    expect(dateFromName('99992026')).toBeNull();
  });
});

describe('groupRecords', () => {
  const files = {
    '_Telemetry/PC/16112026/demo.nvim.md': MARKDOWN_OLD,
    '_Telemetry/PC/2026-12-10/demo.nvim.json': exportJson('demo.nvim', 'DESKTOP', { commit: 'aaa1111' }),
    '_Telemetry/PC/2026-12-10/demo.nvim.md': MARKDOWN_NEW,
    '_Telemetry/PC/2026-12-10/lsp.nvim.json': exportJson('lsp.nvim', 'DESKTOP'),
    '_Telemetry/SERVER/2026-12-10/demo.nvim.json': exportJson('demo.nvim', 'SERVER', { commit: 'bbb2222' }),
    '_Telemetry/Workstation/vor 08062026/lsp.nvim.json': storeJson(),
    '_Telemetry/Workstation/vor 08062026/Backups/lsp.nvim-20260821-112729.json': storeJson(),
    'loose.nvim.json': storeJson(),
  };
  const machines = groupRecords(records(files));

  it('groups by the host of the files, else the folder above, else unknown last', () => {
    expect(machines.map((m) => m.host)).toEqual(['DESKTOP', 'PC', 'SERVER', 'Workstation', UNKNOWN_HOST]);
  });

  it('keeps the JSON of a namespace that has a Markdown beside it', () => {
    const pc = machines.find((m) => m.host === 'DESKTOP')!;
    expect(pc.exports).toHaveLength(1);
    const e = pc.exports[0]!;
    expect(e.records.map((r) => `${r.namespace}:${r.source}`)).toEqual(['demo.nvim:export', 'lsp.nvim:export']);
    expect(e).toMatchObject({ host_from: 'file', at: T_EXPORT, at_from: 'file', sources: ['export'] });
  });

  it('dates a Markdown export by its folder name', () => {
    const old = machines.find((m) => m.host === 'PC')!.exports[0]!;
    expect(old).toMatchObject({ name: '16112026', host_from: 'path', at: day(2026, 11, 16), at_from: 'name', sources: ['markdown'] });
  });

  it('makes a backup folder an export of its own', () => {
    const ws = machines.find((m) => m.host === 'Workstation')!;
    expect(ws.exports.map((e) => e.name)).toEqual(['vor 08062026', 'Backups']);
    expect(ws.exports[1]!.sources).toEqual(['backup']);
  });

  it('folds a raw store copy into the export beside it, without counting it twice', () => {
    const [ohana, ...rest] = groupRecords(
      records({
        'T/OHANA/2026-12-19/demo.nvim.json': exportJson('demo.nvim', 'ohana'),
        'T/OHANA/2026-12-19/raw/demo.nvim.json': storeJson(),
        'T/OHANA/2026-12-19/raw/only-raw.json': storeJson(),
      }),
    );
    expect(rest).toEqual([]);
    expect(ohana!.host).toBe('OHANA');
    expect(ohana!.exports.map((e) => e.name)).toEqual(['2026-12-19']);
    expect(ohana!.exports[0]!.records.map((r) => `${r.namespace}:${r.source}`)).toEqual(['demo.nvim:export', 'only-raw:store']);
  });

  it('leaves a raw folder alone that has no export above it', () => {
    const groups = groupRecords(records({ 'T/x/raw/demo.nvim.json': storeJson() }));
    expect(groups.flatMap((m) => m.exports).map((e) => e.name)).toEqual(['raw']);
  });

  it('finds a namespace measured on two code states', () => {
    const commits = commitsByNamespace(machines);
    expect(commits.get('demo.nvim')).toEqual(['aaa1111', 'bbb2222']);
    expect(commits.has('lsp.nvim')).toBe(false);
  });
});

it('puts a machine under two names together in the exports and in the count of machines', () => {
  const both = records({
    '_Telemetry/Workstation/2026-12-17/demo.nvim.json': exportJson('demo.nvim', 'TRI-1', { commit: 'aaa1111bbbb' }),
    '_Telemetry/Workstation/2026-12-01/demo.nvim.md': MARKDOWN_OLD,
  });
  expect(groupRecords(both).map((m) => m.host)).toEqual(['TRI-1', 'Workstation']);
  const merged = groupRecords(both, new Map([['TRI-1', 'Workstation']]));
  expect(merged.map((m) => [m.host, m.exports.length])).toEqual([['Workstation', 2]]);
  expect(merged[0]!.exports.map((e) => e.host_from).sort()).toEqual(['alias', 'path']);
});

it('joins machines whatever the letter case of the pair, under the spelling of the folder', () => {
  const both = records({
    '_Telemetry/Workstation/2026-12-17/demo.nvim.json': exportJson('demo.nvim', 'TRI-1', { commit: 'aaa1111bbbb' }),
    '_Telemetry/Workstation/2026-12-01/demo.nvim.md': MARKDOWN_OLD,
  });
  const merged = groupRecords(both, new Map([['TRI-1', 'workstation']]));
  expect(merged.map((m) => [m.host, m.exports.map((e) => e.host)])).toEqual([['Workstation', ['Workstation', 'Workstation']]]);
});

describe('the layout of the telemetry vault', () => {
  const seen = (files: Record<string, string>) =>
    groupRecords(records(files)).map((m) => [m.host, m.exports.map((e) => e.name)]);

  it('reads the machine above current/ and above a day folder', () => {
    expect(
      seen({
        'telemetry-vault/OHANA/current/demo.nvim.json': exportJson('demo.nvim', 'OHANA'),
        'telemetry-vault/OHANA/2026-12-26/demo.nvim.json': exportJson('demo.nvim', 'OHANA'),
      }),
    ).toEqual([['OHANA', ['2026-12-26', 'aktueller Stand']]]);
  });

  it('reads the machine of the old stock below archiv/, the whole vault or archiv/ chosen', () => {
    for (const root of ['telemetry-vault/archiv', 'archiv']) {
      expect(seen({ [`${root}/PC/16112026/demo.nvim.md`]: MARKDOWN_OLD })).toEqual([['PC', ['16112026']]]);
    }
  });

  it('never takes a day for the machine of a store copy without an export above it', () => {
    expect(
      seen({
        'archiv/STEVESPC/2026-12-26/raw/demo.nvim.json': storeJson(),
        'archiv/STEVESPC/2026-12-26/raw-appdata/demo.nvim.json': storeJson(),
      }),
    ).toEqual([['STEVESPC', ['raw', 'raw-appdata']]]);
  });

  it('never takes current for a machine or a day', () => {
    // no host in the files, so the folders alone decide
    expect(seen({ 'OHANA/current/demo.nvim.json': storeJson() })).toEqual([['OHANA', ['aktueller Stand']]]);
    expect(seen({ 'current/demo.nvim.json': storeJson() })).toEqual([[UNKNOWN_HOST, ['aktueller Stand']]]);
    expect(seen({ 'OHANA/current/raw/demo.nvim.json': storeJson() })).toEqual([['OHANA', ['raw']]]);
    expect(seen({ 'current/raw/demo.nvim.json': storeJson() })).toEqual([[UNKNOWN_HOST, ['raw']]]);
  });
});
