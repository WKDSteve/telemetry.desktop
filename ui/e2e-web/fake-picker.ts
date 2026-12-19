// The fake folder behind `showDirectoryPicker` that the browser tests give the page (and a fake IndexedDB for the
// handles it keeps).

import type { Page } from '@playwright/test';

/** A folder for `showDirectoryPicker`, built from path -> text, as the File System Access API hands it out. */
export async function fakePicker(page: Page, files: Record<string, string>, rootName: string): Promise<void> {
  await page.addInitScript(
    ({ tree, root }: { tree: Record<string, string>; root: string }) => {
      const enc = new TextEncoder();
      const dir = (prefix: string, name: string): unknown => ({
        kind: 'directory',
        name,
        // After a reload Chrome asks again: the test sets __perm to 'prompt' for that.
        queryPermission: () => Promise.resolve(sessionStorage.getItem('__perm') ?? 'granted'),
        requestPermission: () => {
          sessionStorage.setItem('__asked', String(Number(sessionStorage.getItem('__asked') ?? '0') + 1));
          sessionStorage.removeItem('__perm');
          return Promise.resolve('granted');
        },
        isSameEntry: (other: { name?: string }) => Promise.resolve(other?.name === name),
        async *values() {
          const seen = new Set<string>();
          for (const [path, text] of Object.entries(tree)) {
            if (!path.startsWith(prefix)) continue;
            const rest = path.slice(prefix.length);
            const head = rest.split('/')[0] as string;
            if (seen.has(head)) continue;
            seen.add(head);
            if (rest.includes('/')) yield dir(`${prefix}${head}/`, head);
            else {
              const bytes = enc.encode(text);
              yield { kind: 'file', name: head, getFile: () => Promise.resolve({ size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.slice().buffer) }) };
            }
          }
        },
      });
      // IndexedDB keeps real handles only; a fake one is no structured-cloneable value. So a fake IndexedDB, kept in
      // sessionStorage (it survives a reload), stores a handle as its name and gives back the fake folder of that name.
      const KEY = '__fakeIdb';
      const saved = (): Record<string, string> => JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Record<string, string>;
      const pack = (v: unknown) =>
        JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && (x as { kind?: string }).kind === 'directory' ? { __dir: (x as { name: string }).name } : x));
      const unpack = (t: string | undefined) =>
        t === undefined ? undefined : JSON.parse(t, (_k, x: unknown) => (x && typeof x === 'object' && '__dir' in x ? dir('', (x as { __dir: string }).__dir) : x));
      const later = (fn: () => void) => setTimeout(fn, 0);
      type Req = { result?: unknown; onsuccess?: () => void };
      type Tx = { oncomplete?: () => void; objectStore?: unknown };
      const fakeIdb = {
        open(db: string) {
          const req: Req = {};
          later(() => {
            req.result = {
              transaction(store: string) {
                const tx: Tx = {};
                const key = (k: string) => `${db}/${store}/${k}`;
                tx.objectStore = () => ({
                  get(k: string) {
                    const r: Req = {};
                    later(() => ((r.result = unpack(saved()[key(k)])), tx.oncomplete?.()));
                    return r;
                  },
                  put(value: unknown, k: string) {
                    const r: Req = {};
                    later(() => {
                      sessionStorage.setItem(KEY, JSON.stringify({ ...saved(), [key(k)]: pack(value) }));
                      r.result = k;
                      tx.oncomplete?.();
                    });
                    return r;
                  },
                });
                return tx;
              },
            };
            req.onsuccess?.();
          });
          return req;
        },
      };
      Object.defineProperty(window, 'indexedDB', { value: fakeIdb, configurable: true });
      const win = window as unknown as Record<string, unknown>;
      win['__pickerOptions'] = [] as unknown[];
      win['showDirectoryPicker'] = (options: unknown) => {
        (win['__pickerOptions'] as unknown[]).push(options);
        return Promise.resolve(dir('', root));
      };
    },
    { tree: files, root: rootName },
  );
}
