import { describe, expect, it } from 'vitest';
import { RecentFolders, type DirHandle, type KeyValue, type PermissionState } from 'appkit-web/folder';
import { recentList, storable } from './recent';

function memory(): KeyValue & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return { data, get: (k) => Promise.resolve(data.get(k)), put: (k, v) => (data.set(k, v), Promise.resolve()) };
}

interface Fake extends DirHandle {
  state: PermissionState | 'gone';
  answer: PermissionState;
  asked: number;
}

function folder(name: string, state: PermissionState | 'gone' = 'granted', answer: PermissionState = 'granted'): Fake {
  const notFound = () => Object.assign(new Error('gone'), { name: 'NotFoundError' });
  const h: Fake = {
    kind: 'directory',
    name,
    state,
    answer,
    asked: 0,
    async *values() {},
    queryPermission: () => (h.state === 'gone' ? Promise.reject(notFound()) : Promise.resolve(h.state)),
    requestPermission: () => {
      h.asked++;
      return h.state === 'gone' ? Promise.reject(notFound()) : Promise.resolve(h.answer);
    },
    isSameEntry: (other) => Promise.resolve(other.name === name),
    getFileHandle: () => Promise.reject(new Error('read only')),
    getDirectoryHandle: () => Promise.reject(new Error('read only')),
    removeEntry: () => Promise.reject(new Error('read only')),
  };
  return h;
}

function setup() {
  let clock = 1000;
  let n = 0;
  const kv = memory();
  const list = recentList(new RecentFolders(kv, { newId: () => `id${++n}` }), () => clock);
  return { list, kv, tick: () => (clock += 1000) };
}

describe('recentList', () => {
  it('lists the folders read, newest first, the same folder once, at most five', async () => {
    const { list, tick } = setup();
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      await list.remember(folder(name));
      tick();
    }
    await list.remember(folder('c'));
    const names = (await list.list()).map((v) => v.name);
    expect(names).toEqual(['c', 'f', 'e', 'd', 'b']);
    expect((await list.list())[0]).toMatchObject({ access: 'granted', lastUsed: 7000 });
  });

  it('keeps no folder of a file input: it is no handle the browser could give back', async () => {
    const { list, kv } = setup();
    const input = { kind: 'directory' as const, name: 'x', async *values() {} };
    expect(storable(input)).toBe(false);
    await list.remember(input);
    expect(await list.list()).toEqual([]);
    expect(kv.data.size).toBe(0);
  });

  it('opens a folder with its permission without asking', async () => {
    const { list } = setup();
    const f = folder('_Telemetry');
    await list.remember(f);
    const [view] = await list.list();
    const opened = await list.open(view!.id);
    expect(opened).toEqual({ kind: 'picked', folder: f });
    expect(f.asked).toBe(0);
  });

  it('asks for the permission the browser dropped, and opens on yes', async () => {
    const { list } = setup();
    const f = folder('_Telemetry', 'prompt', 'granted');
    await list.remember(f);
    const [view] = await list.list();
    expect(view!.access).toBe('prompt');
    expect(await list.open(view!.id)).toEqual({ kind: 'picked', folder: f });
    expect(f.asked).toBe(1);
  });

  it('says so on no, and the folder stays in the list to be removed', async () => {
    const { list } = setup();
    const f = folder('_Telemetry', 'prompt', 'denied');
    await list.remember(f);
    const [view] = await list.list();
    expect(await list.open(view!.id)).toEqual({ kind: 'failed', message: expect.stringContaining('nicht frei') });
    expect((await list.list()).map((v) => v.name)).toEqual(['_Telemetry']);
    await list.forget(view!.id);
    expect(await list.list()).toEqual([]);
  });

  it('says when the folder is not there any more', async () => {
    const { list } = setup();
    const f = folder('old');
    await list.remember(f);
    f.state = 'gone';
    const [view] = await list.list();
    expect(view!.access).toBe('gone');
    expect(await list.open(view!.id)).toEqual({ kind: 'failed', message: expect.stringContaining('gibt es nicht mehr') });
  });

  it('an id that is not in the list opens nothing', async () => {
    const { list } = setup();
    expect(await list.open('nope')).toMatchObject({ kind: 'failed' });
  });

  it('empties the list', async () => {
    const { list } = setup();
    await list.remember(folder('a'));
    await list.remember(folder('b'));
    await list.clear();
    expect(await list.list()).toEqual([]);
  });

  it('a store that cannot keep the folder does not fail the read', async () => {
    const kv: KeyValue = { get: () => Promise.resolve(undefined), put: () => Promise.reject(new Error('quota')) };
    const list = recentList(new RecentFolders(kv), () => 1);
    await expect(list.remember(folder('a'))).resolves.toBeUndefined();
  });
});
