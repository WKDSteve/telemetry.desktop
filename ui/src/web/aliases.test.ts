import { describe, expect, it } from 'vitest';
import { ALIASES_KEY, loadAliases, saveAliases } from './aliases';

function memory() {
  const map = new Map<string, string>();
  const store = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
  return { map, get: () => store };
}

describe('the remembered pairs of machine names', () => {
  it('keeps the text and forgets an emptied field', () => {
    const m = memory();
    expect(loadAliases(m.get)).toBe('');
    saveAliases(m.get, 'TRI-1 = Workstation');
    expect(loadAliases(m.get)).toBe('TRI-1 = Workstation');
    saveAliases(m.get, '  ');
    expect(m.map.has(ALIASES_KEY)).toBe(false);
  });

  it('works without a storage', () => {
    const refused = () => {
      throw new Error('denied');
    };
    expect(loadAliases(refused)).toBe('');
    expect(() => saveAliases(refused, 'a = b')).not.toThrow();
  });
});
