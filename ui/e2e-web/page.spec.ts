// The single file, opened from disk, on a fake folder: what it shows, and that it never does what it must not: a
// request, a violation of its policy, an error of the page.

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { violations, watchPage, type Watch } from 'appkit-web/e2e';
import { exportJson, exportJsonWithSchema, MARKDOWN_NEW, MARKDOWN_OLD, storeJson } from '../src/lib/telemetry/fixtures';

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist-web', 'telemetry.html');

function pageUrl(): string {
  if (!existsSync(FILE)) throw new Error(`${FILE} is not there: run "pnpm web:build" first`);
  return pathToFileURL(FILE).href;
}

/** A folder for `showDirectoryPicker`, built from path -> text, as the File System Access API hands it out. */
async function fakePicker(page: Page, files: Record<string, string>, rootName: string): Promise<void> {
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

async function clean(page: Page, seen: Watch): Promise<void> {
  expect(seen.requests).toEqual([]);
  expect(seen.errors).toEqual([]);
  expect(await violations(page)).toEqual([]);
}

const ARCHIVE = {
  'PC/16112026/demo.nvim.md': MARKDOWN_OLD,
  'PC/2026-12-10/demo.nvim.json': exportJson('demo.nvim', 'DESKTOP', { commit: 'aaa1111bbbb', branch: 'main' }),
  'PC/2026-12-10/demo.nvim.md': MARKDOWN_NEW,
  'SERVER/2026-12-10/demo.nvim.json': exportJson('demo.nvim', 'SERVER', { commit: 'ccc2222dddd' }),
  'Workstation/vor 08062026/lsp.nvim.json': storeJson(),
  'Workstation/vor 08062026/_control.json': '{"data":{"disabled":{}},"saved_at":1}',
  'Workstation/vor 08062026/broken.json': '{"data": ',
  'notes.md': '# Notes\n',
};

test('the file holds the strict policy and reads a picked folder', async ({ page }) => {
  const seen = await watchPage(page, { pageUrl: pageUrl() });
  await fakePicker(page, ARCHIVE, '_Telemetry');
  await page.goto(pageUrl());
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(policy).toContain("connect-src 'none'");
  expect(policy).toContain("default-src 'none'");
  expect(policy).not.toContain('wasm-unsafe-eval');

  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.getByTestId('summary')).toContainText('_Telemetry');
  await expect(page.getByTestId('summary')).toContainText('4 Rechner, 4 Exporte');
  expect(await page.evaluate(() => (window as unknown as { __pickerOptions: unknown[] }).__pickerOptions)).toEqual([{ id: 'telemetry-web-folder', mode: 'read' }]);

  // The broken file is named, the files that are not ours are not.
  await page.getByText('1 Datei übersprungen').click();
  await expect(page.getByText('_Telemetry/Workstation/vor 08062026/broken.json')).toBeVisible();

  const exports = page.getByRole('table', { name: 'Exporte je Rechner' });
  await expect(exports.getByRole('row')).toHaveCount(5);
  await expect(exports.getByRole('row', { name: /_Telemetry\/PC\/16112026/ })).toContainText('16.11.2026 (Ordnername)');
  await expect(exports.getByRole('row', { name: /_Telemetry\/PC\/16112026/ })).toContainText('Markdown');
  await clean(page, seen);
});

test('an export shows its namespaces, mixed code states and a namespace its functions', async ({ page }) => {
  const seen = await watchPage(page, { pageUrl: pageUrl() });
  await fakePicker(page, ARCHIVE, '_Telemetry');
  await page.goto(pageUrl());
  await page.getByRole('button', { name: 'Ordner wählen' }).click();

  await page.getByRole('button', { name: '_Telemetry/PC/2026-12-10' }).click();
  const ns = page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/2026-12-10' });
  // The JSON wins over the Markdown beside it; the same namespace on SERVER has another commit.
  await expect(ns.getByRole('row')).toHaveCount(2);
  await expect(ns.getByRole('row', { name: /demo\.nvim/ })).toContainText('aaa1111 (gemischt)');
  await expect(ns.getByRole('row', { name: /demo\.nvim/ })).toContainText('158');

  await ns.getByRole('button', { name: 'demo.nvim' }).click();
  const fns = page.getByRole('table', { name: 'Funktionen von demo.nvim' });
  await expect(fns.getByRole('row')).toHaveCount(5);
  const parse = fns.getByRole('row', { name: /core\.parse/ });
  await expect(parse).toContainText('120');
  await expect(parse).toContainText('2,00 ms');
  await expect(parse).toContainText('1.500,00 ms');
  await expect(parse).toContainText('< 10 ms');

  // Sorting by name puts the rows in order and says so once.
  await fns.getByRole('button', { name: 'Funktion' }).click();
  await expect(fns.getByRole('columnheader', { name: 'Funktion' })).toHaveAttribute('aria-sort', 'ascending');
  await expect(fns.getByRole('rowheader').first()).toHaveText('core.parse');
  await expect(page.getByRole('status').filter({ hasText: 'Sortiert nach Funktion' })).toHaveCount(1);
  await clean(page, seen);
});

test('never called functions and startup cost, and unknown where the export does not say', async ({ page }) => {
  const seen = await watchPage(page, { pageUrl: pageUrl() });
  await fakePicker(page, { ...ARCHIVE, 'PC/2026-12-20/demo.nvim.json': exportJsonWithSchema('demo.nvim', 'DESKTOP') }, '_Telemetry');
  await page.goto(pageUrl());
  await page.getByRole('button', { name: 'Ordner wählen' }).click();

  await page.getByRole('button', { name: '_Telemetry/PC/2026-12-20' }).click();
  const row = page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/2026-12-20' }).getByRole('row', { name: /demo\.nvim/ });
  await expect(row).toContainText('2,00 ms');
  await row.getByRole('button', { name: 'demo.nvim' }).click();
  const never = page.getByTestId('never');
  await expect(never).toContainText('1 von 5 gewrappten Funktionen nie aufgerufen');
  await never.getByText('1 von 5').click();
  await expect(never.getByRole('listitem')).toHaveText(['core.cold']);

  await page.getByRole('button', { name: '_Telemetry/PC/2026-12-10' }).click();
  const old = page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/2026-12-10' });
  await expect(old.getByRole('row', { name: /demo\.nvim/ })).toContainText('unbekannt');
  await old.getByRole('button', { name: 'demo.nvim' }).click();
  await expect(page.getByTestId('never')).toContainText('unbekannt');
  await clean(page, seen);
});

test('a Markdown export says what it cannot hold', async ({ page }) => {
  const seen = await watchPage(page, { pageUrl: pageUrl() });
  await fakePicker(page, ARCHIVE, '_Telemetry');
  await page.goto(pageUrl());
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await page.getByRole('button', { name: '_Telemetry/PC/16112026' }).click();
  await expect(page.getByText('Aus Markdown gelesen')).toBeVisible();
  const ns = page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/16112026' });
  await expect(ns.getByRole('row', { name: /demo\.nvim/ })).toContainText('1.200');
  await clean(page, seen);
});

test('two states of a namespace as a difference, and the namespace on every machine', async ({ page }) => {
  const seen = await watchPage(page, { pageUrl: pageUrl() });
  await fakePicker(page, ARCHIVE, '_Telemetry');
  await page.goto(pageUrl());
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await page.getByRole('button', { name: '_Telemetry/PC/2026-12-10' }).click();
  await page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/2026-12-10' }).getByRole('button', { name: 'demo.nvim' }).click();

  // The same collection on SERVER, on another commit: nothing moved, every function is cold, the code change is named.
  const choose = page.getByLabel('Vergleichen mit');
  await choose.selectOption('_Telemetry/SERVER/2026-12-10/demo.nvim.json');
  await expect(page.getByTestId('cmp-summary')).toContainText('0 neu, 0 geändert, 4 kalt');
  await expect(page.getByTestId('cmp-notes')).toContainText('Der Code-Stand hat sich geändert');
  await expect(page.getByTestId('cmp-notes')).not.toContainText('Zwei Sammlungen');
  const diff = page.getByRole('table', { name: 'Differenz von demo.nvim, A → B' });
  await expect(diff.getByRole('row', { name: /core\.parse/ })).toContainText('kalt');

  // The old Markdown of PC: another collection, earlier, so it is A; its functions are partly gone in B.
  await choose.selectOption('_Telemetry/PC/16112026/demo.nvim.md');
  await expect(page.getByTestId('cmp-summary')).toContainText('A: PC · 16112026 (Markdown)');
  await expect(page.getByTestId('cmp-notes')).toContainText('Zwei Sammlungen');
  await expect(page.getByTestId('cmp-notes')).toContainText('Markdown ist dabei');
  await expect(diff.getByRole('row', { name: /core\.lang\.is_source/ })).toContainText('-12.000');
  await expect(diff.getByRole('row', { name: /core\.render/ })).toContainText('neu');

  // Every machine with its newest export; PC and DESKTOP are one machine once the page is told so.
  const side = () => page.getByRole('table', { name: 'demo.nvim je Rechner' });
  await expect(side().getByRole('columnheader', { name: /^Aufrufe/ })).toHaveText(['Aufrufe DESKTOP', 'Aufrufe PC', 'Aufrufe SERVER']);
  await page.getByLabel('Gleiche Rechner unter zwei Namen').fill('PC = DESKTOP');
  await page.getByLabel('Gleiche Rechner unter zwei Namen').press('Tab');
  await expect(side().getByRole('columnheader', { name: /^Aufrufe/ })).toHaveText(['Aufrufe DESKTOP', 'Aufrufe SERVER']);
  await expect(page.getByTestId('side-machines')).toContainText('DESKTOP (2026-12-10, JSON-Export)');
  await expect(side().getByRole('row', { name: /core\.parse/ })).toContainText('120');
  await clean(page, seen);
});

test('a folder read before is one click away after a reload, and can be removed', async ({ page }) => {
  const seen = await watchPage(page, { pageUrl: pageUrl() });
  await fakePicker(page, ARCHIVE, '_Telemetry');
  await page.goto(pageUrl());
  await expect(page.getByRole('heading', { name: 'Zuletzt benutzt' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.getByTestId('summary')).toContainText('4 Rechner, 4 Exporte');
  const recent = page.getByRole('region', { name: 'Zuletzt benutzt' });
  const day = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
  await expect(recent.getByRole('button', { name: `_Telemetry ${day}` })).toBeVisible();

  // After a reload the browser wants to be asked again: the click asks, then reads, without the picker.
  await page.evaluate(() => sessionStorage.setItem('__perm', 'prompt'));
  await page.reload();
  await expect(recent.getByText('fragt nach Freigabe')).toBeVisible();
  await recent.getByRole('button', { name: `_Telemetry ${day}` }).click();
  await expect(page.getByTestId('summary')).toContainText('4 Rechner, 4 Exporte');
  expect(await page.evaluate(() => sessionStorage.getItem('__asked'))).toBe('1');
  expect(await page.evaluate(() => (window as unknown as { __pickerOptions: unknown[] }).__pickerOptions)).toEqual([]);
  await expect(recent.getByText('fragt nach Freigabe')).toHaveCount(0);

  await recent.getByRole('button', { name: '_Telemetry aus der Liste entfernen' }).click();
  await expect(page.getByRole('heading', { name: 'Zuletzt benutzt' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Zuletzt benutzt' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await recent.getByRole('button', { name: 'Liste leeren' }).click();
  await expect(page.getByRole('heading', { name: 'Zuletzt benutzt' })).toHaveCount(0);
  await clean(page, seen);
});
