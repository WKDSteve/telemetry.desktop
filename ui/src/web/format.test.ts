import { describe, expect, it } from 'vitest';
import { count, fmtBucket, fmtCommit, fmtInt, fmtMs, fmtPct, fmtSigned, fmtTime, fmtRate } from './format';

describe('format', () => {
  it('writes numbers the German way and a dash for what was not measured', () => {
    expect(fmtInt(16225470)).toBe('16.225.470');
    expect(fmtInt(null)).toBe('—');
    expect(fmtMs(1500)).toBe('1.500,00 ms');
    expect(fmtMs(null)).toBe('—');
    expect(fmtBucket(4)).toBe('≥ 1 s');
    expect(fmtBucket(null)).toBe('—');
    expect(fmtCommit('abc1234def')).toBe('abc1234');
  });

  it('puts the noun in the right number', () => {
    expect(count(1, 'Datei', 'Dateien')).toBe('1 Datei');
    expect(count(0, 'Datei', 'Dateien')).toBe('0 Dateien');
    expect(count(1200, 'Datei', 'Dateien')).toBe('1.200 Dateien');
  });

  it('writes a local day', () => {
    expect(fmtTime(Math.floor(new Date(2026, 10, 16).getTime() / 1000))).toBe('16.11.2026');
    expect(fmtTime(null)).toBe('—');
  });

  it('writes changes with their sign', () => {
    expect(fmtSigned(1200)).toBe('+1.200');
    expect(fmtSigned(-3)).toBe('-3');
    expect(fmtSigned(0)).toBe('0');
    expect(fmtPct(2)).toBe('+200 %');
    expect(fmtPct(-0.5)).toBe('-50 %');
    expect(fmtPct(null)).toBe('—');
  });
});

it('keeps a decimal on a rate: a rarely used plugin does not read as never used', () => {
  expect(fmtRate(0.3)).toBe('0,3');
  expect(fmtRate(1.4)).toBe('1,4');
  expect(fmtRate(0)).toBe('0,0');
});
