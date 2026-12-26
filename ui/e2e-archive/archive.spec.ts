// The acceptance sheet against a real telemetry archive: the single-file page, opened from disk, reads the folder of
// `$TELEMETRY_ARCHIVE_DIR` (default `$TELEMETRY_VAULT/archiv`) and the plugin's store through the fake folder
// picker. What it must show is read from the archive's own reference and files, never written down here: the archive is
// private and this repository is not. Local only (`pnpm web:build && pnpm archive:e2e`); without an archive it ends
// n/a. `$TELEMETRY_ARCHIVE_REFERENCE` and `$TELEMETRY_STORE_DIR` override where the reference and the store lie.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { violations, watchPage, type Watch } from 'appkit-web/e2e';
import { fakePicker } from '../e2e-web/fake-picker';

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist-web', 'telemetry.html');

const env = (name: string): string | undefined => process.env[name] || undefined;

const ARCHIVE = env('TELEMETRY_ARCHIVE_DIR') ?? (env('TELEMETRY_VAULT') ? join(env('TELEMETRY_VAULT')!, 'archiv') : undefined);
// The reference stays in the tasks-vault: it is notes about the archive, not part of it.
const REFERENCE =
  env('TELEMETRY_ARCHIVE_REFERENCE') ??
  (env('REPOS_DIR') ? join(env('REPOS_DIR')!, 'tasks-vault', 'ALL', 'ROADMAP', 'nachschlagewerke', 'telemetrie-archiv.md') : undefined);

/** `stdpath('state')/runtime-analysis.nvim/telemetry` of this machine. */
function storeDir(): string {
  const own = env('TELEMETRY_STORE_DIR');
  if (own) return own;
  const windows = process.platform === 'win32';
  const base = env('XDG_STATE_HOME') ?? (windows ? env('LOCALAPPDATA')! : join(homedir(), '.local', 'state'));
  return join(base, windows ? 'nvim-data' : 'nvim', 'runtime-analysis.nvim', 'telemetry');
}

/** The `.json` and `.md` files below a folder, path -> text, as the page would read them. */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      else if (/\.(json|md)$/i.test(entry.name)) out[`${prefix}${entry.name}`] = readFileSync(join(dir, entry.name), 'utf8');
    }
  };
  walk(root, '');
  return out;
}

/** A row of the table "Ordner" of the reference: the folder, its number of namespaces and its calls. */
interface Expected {
  folder: string;
  namespaces: number;
  calls: number;
}

function reference(path: string): Expected[] {
  const out: Expected[] = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const cells = line.split('|').map((c) => c.trim());
    const folder = /^`(.+)`$/.exec(cells[1] ?? '')?.[1];
    if (!folder || !folder.includes('/')) continue;
    const namespaces = Number(/^\d+/.exec(cells[5] ?? '')?.[0]);
    const calls = Number((cells[cells.length - 2] ?? '').replace(/\s/g, ''));
    if (Number.isFinite(namespaces) && Number.isFinite(calls)) out.push({ folder, namespaces, calls });
  }
  return out;
}

const int = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });

/** `host` of the JSON export in a folder, null when it has none. */
function hostOf(dir: string): string | null {
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const doc = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { host?: unknown };
    if (typeof doc.host === 'string' && doc.host !== '') return doc.host;
  }
  return null;
}

function pageUrl(): string {
  if (!existsSync(FILE)) throw new Error(`${FILE} is not there: run "pnpm web:build" first`);
  return pathToFileURL(FILE).href;
}

async function open(page: Page, files: Record<string, string>, root: string): Promise<Watch> {
  const seen = await watchPage(page, { pageUrl: pageUrl() });
  await fakePicker(page, files, root);
  await page.goto(pageUrl());
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.getByTestId('summary')).toContainText(root);
  return seen;
}

async function clean(page: Page, seen: Watch): Promise<void> {
  expect(seen.requests).toEqual([]);
  expect(seen.errors).toEqual([]);
  expect(await violations(page)).toEqual([]);
}

function skipWithout(path: string | undefined, what: string): void {
  if (path && existsSync(path)) return;
  console.log(`n/a  no ${what}`);
  test.skip(true, `n/a: no ${what}`);
}

test.describe('the real archive', () => {
  test.beforeEach(() => {
    skipWithout(ARCHIVE, 'telemetry archive ($TELEMETRY_ARCHIVE_DIR, else $TELEMETRY_VAULT/archiv)');
    skipWithout(REFERENCE, 'archive reference ($TELEMETRY_ARCHIVE_REFERENCE)');
  });

  test('shows every export of the reference with its namespaces and calls', async ({ page }) => {
    const root = basename(ARCHIVE!);
    const seen = await open(page, tree(ARCHIVE!), root);
    const expected = reference(REFERENCE!);
    expect(expected.length, 'rows of the reference table').toBeGreaterThan(0);

    const table = page.getByRole('table', { name: 'Exporte je Rechner' });
    for (const e of expected) {
      const row = table.getByRole('row').filter({ has: page.getByRole('button', { name: `${root}/${e.folder}`, exact: true }) });
      const cells = row.getByRole('cell');
      // Machine, time, source, namespaces, calls, errors (the export itself is the row header).
      const machine = e.folder.split('/')[0]!;
      const host = hostOf(join(ARCHIVE!, e.folder));
      const shown = host && host.toLowerCase() !== machine.toLowerCase() ? host : machine;
      await expect(cells.nth(0), `machine of ${e.folder}`).toHaveText(shown);
      await expect(cells.nth(3), `namespaces of ${e.folder}`).toHaveText(int.format(e.namespaces));
      await expect(cells.nth(4), `calls of ${e.folder}`).toHaveText(int.format(e.calls));
    }
    // Besides them only the backup folders; a raw/ store copy is part of its export, not an export.
    const names = await table.getByRole('rowheader').allTextContents();
    const listed = new Set(expected.map((e) => `${root}/${e.folder}`));
    expect(names.filter((n) => !listed.has(n.trim())).every((n) => n.trim().endsWith('/Backups'))).toBe(true);
    await clean(page, seen);
  });

  test('names the three machines once a host is paired with its folder', async ({ page }) => {
    const root = basename(ARCHIVE!);
    const seen = await open(page, tree(ARCHIVE!), root);
    const expected = reference(REFERENCE!);
    const machines = [...new Set(expected.map((e) => e.folder.split('/')[0]!))].sort();
    const pairs = expected.flatMap((e) => {
      const machine = e.folder.split('/')[0]!;
      const host = hostOf(join(ARCHIVE!, e.folder));
      return host && host.toLowerCase() !== machine.toLowerCase() ? [`${host} = ${machine}`] : [];
    });

    // A namespace every machine has: the one of the newest export of each with the most calls will do.
    const names = machines.map((m) => {
      const folders = expected.filter((e) => e.folder.startsWith(`${m}/`));
      return new Set(folders.flatMap((f) => readdirSync(join(ARCHIVE!, f.folder)).filter((n) => /\.(json|md)$/.test(n)).map((n) => n.replace(/\.(json|md)$/, ''))));
    });
    const common = [...names[0]!].filter((n) => names.every((s) => s.has(n)) && n !== 'manifest').sort();
    expect(common.length).toBeGreaterThan(0);
    const namespace = common.includes('lib.nvim') ? 'lib.nvim' : common[0]!;

    const first = expected.find((e) => readdirSync(join(ARCHIVE!, e.folder)).some((n) => n.startsWith(`${namespace}.`)))!;
    await page.getByRole('button', { name: `${root}/${first.folder}`, exact: true }).click();
    await page.getByRole('table', { name: `Namespaces von ${root}/${first.folder}` }).getByRole('button', { name: namespace, exact: true }).click();
    if (pairs.length > 0) {
      const field = page.getByLabel('Gleiche Rechner unter zwei Namen');
      await field.fill([...new Set(pairs)].join(', '));
      await field.press('Tab');
    }
    const side = page.getByRole('table', { name: `${namespace} je Rechner` });
    await expect(side.getByRole('columnheader', { name: /^Aufrufe/ })).toHaveText(machines.map((m) => `Aufrufe ${m}`));
    await clean(page, seen);
  });

  test('a Markdown export shows the same figures as its file', async ({ page }) => {
    const folder = reference(REFERENCE!).map((e) => e.folder).find((f) => f.startsWith('PC/16'));
    if (!folder) {
      console.log('n/a  no Markdown export PC/16… in the reference');
      test.skip(true, 'n/a');
    }
    const dir = join(ARCHIVE!, folder!);
    const file = readdirSync(dir)
      .filter((n) => n.endsWith('.md'))
      .sort((a, b) => statSync(join(dir, b)).size - statSync(join(dir, a)).size)[0]!;
    const text = readFileSync(join(dir, file), 'utf8');
    const namespace = /^# (.+?) — telemetry/.exec(text)![1]!;
    const number = (s: string) => Number(s.replace(/\s/g, ''));
    const head = /· ([\d\s]+?) wrapped · ([\d\s]+?) calls · ([\d\s]+?) session/.exec(text)!;
    const rows = [...text.matchAll(/^\| `([^`]+)` \| ([\d\s]+?) \|/gm)].slice(0, 5);
    expect(rows.length).toBeGreaterThan(0);

    const root = basename(ARCHIVE!);
    const seen = await open(page, tree(ARCHIVE!), root);
    await page.getByRole('button', { name: `${root}/${folder}`, exact: true }).click();
    await expect(page.getByText('Aus Markdown gelesen')).toBeVisible();
    const table = page.getByRole('table', { name: `Namespaces von ${root}/${folder}` });
    const row = table.getByRole('row').filter({ has: page.getByRole('button', { name: namespace, exact: true }) });
    // Calls, errors, functions, wrapped, …
    await expect(row.getByRole('cell').nth(0)).toHaveText(int.format(number(head[2]!)));
    await expect(row.getByRole('cell').nth(3)).toHaveText(int.format(number(head[1]!)));

    await table.getByRole('button', { name: namespace, exact: true }).click();
    const fns = page.getByRole('table', { name: `Funktionen von ${namespace}` });
    for (const [, key, calls] of rows) {
      const line = fns.getByRole('row').filter({ has: page.getByRole('rowheader', { name: key!, exact: true }) });
      await expect(line.getByRole('cell').nth(0), key).toHaveText(int.format(number(calls!)));
    }
    await clean(page, seen);
  });

  test('sorts a table with the keyboard', async ({ page }) => {
    const root = basename(ARCHIVE!);
    const seen = await open(page, tree(ARCHIVE!), root);
    const table = page.getByRole('table', { name: 'Exporte je Rechner' });
    const header = table.getByRole('columnheader', { name: 'Aufrufe' });
    const button = header.getByRole('button');
    await page.getByRole('region', { name: 'Exporte je Rechner' }).focus();
    for (let i = 0; i < 12 && !(await button.evaluate((b) => b === document.activeElement)); i++) await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(header).toHaveAttribute('aria-sort', 'ascending');
    const calls = (await table.locator('tbody tr td:nth-child(6)').allTextContents()).map((t) => Number(t.replace(/\./g, '')));
    expect(calls).toEqual([...calls].sort((a, b) => a - b));
    await clean(page, seen);
  });
});

test('the store of this machine shows every namespace and skips no file', async ({ page }) => {
  const dir = storeDir();
  skipWithout(dir, 'telemetry store ($TELEMETRY_STORE_DIR)');
  const files = readdirSync(dir).filter((n) => n.endsWith('.json') && n !== '_control.json');
  if (files.length === 0) {
    console.log('n/a  the store holds no namespace');
    test.skip(true, 'n/a');
  }
  const seen = await open(page, tree(dir), 'telemetry');
  await expect(page.getByText(/übersprungen/)).toHaveCount(0);
  const table = page.getByRole('table', { name: 'Namespaces von telemetry' });
  const names = (await table.getByRole('rowheader').allTextContents()).map((n) => n.trim()).sort();
  expect(names).toEqual(files.map((n) => n.replace(/\.json$/, '')).sort());
  await clean(page, seen);
});
