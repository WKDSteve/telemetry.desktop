import type { DirHandleLike, FileHandleLike } from 'appkit-web/folder';
import { describe, expect, it } from 'vitest';
import { exportJson, MARKDOWN_OLD } from '../lib/telemetry/fixtures';
import { readFolder } from './folder';

type Tree = { [name: string]: string | Tree };

function dir(name: string, tree: Tree): DirHandleLike {
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const [child, value] of Object.entries(tree)) {
        if (typeof value === 'string') {
          const bytes = new TextEncoder().encode(value);
          const file: FileHandleLike = {
            kind: 'file',
            name: child,
            getFile: async () => ({ size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }),
          };
          yield file;
        } else yield dir(child, value);
      }
    },
  };
}

describe('readFolder', () => {
  const tree: Tree = {
    PC: { '16112026': { 'demo.nvim.md': MARKDOWN_OLD, 'notes.txt': 'x' }, '2026-12-10': { 'demo.nvim.json': exportJson('demo.nvim', 'STEVESPC') } },
    '.git': { 'HEAD.json': exportJson('nope', 'X') },
    'broken.json': '{',
  };

  it('reads every file of ours below the folder, with the folder name first in the path', async () => {
    const read = await readFolder(dir('_Telemetry', tree));
    expect(read.records.map((r) => r.path).sort()).toEqual(['_Telemetry/PC/16112026/demo.nvim.md', '_Telemetry/PC/2026-12-10/demo.nvim.json']);
    expect(read.skipped.map((s) => s.path)).toEqual(['_Telemetry/broken.json']);
    expect(read.files).toBe(4);
    expect(read.truncated).toBe(false);
  });

  it('stops at the file limit and says so', async () => {
    const read = await readFolder(dir('_Telemetry', tree), 2);
    expect(read.truncated).toBe(true);
    expect(read.files).toBe(3);
  });
});
