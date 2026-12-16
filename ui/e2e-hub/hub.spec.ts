// The page of the hub, served by the real program: it pairs with the link, shows the archive the hub reads, follows a
// change of the folder without a reload, keeps its session over a reload, and asks nothing of any other origin.

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { violations, watchPage } from 'appkit-web/e2e';
import { freePort, pairingLink, removeTree, stopChild, type HubTarget } from 'appkit-web/e2e-node';
import { exportJson, MARKDOWN_OLD } from '../src/lib/telemetry/fixtures';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const exe = join(repo, 'target', 'debug', process.platform === 'win32' ? 'telemetry-hub.exe' : 'telemetry-hub');

let root = '';
let archive = '';
let hub: HubTarget;
let child: ChildProcess | null = null;

function write(rel: string, text: string): void {
  const path = join(archive, ...rel.split('/'));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

test.beforeAll(async () => {
  if (!existsSync(exe)) throw new Error(`${exe} is not there: run "pnpm build" and "cargo build -p telemetry-hub" first`);
  root = mkdtempSync(join(tmpdir(), 'telemetry-desktop-e2e-'));
  archive = join(root, '_Telemetry');
  write('PC/16112026/demo.nvim.md', MARKDOWN_OLD);
  write('PC/2026-12-10/demo.nvim.json', exportJson('demo.nvim', 'DESKTOP', { commit: 'aaa1111bbbb' }));
  const port = await freePort();
  const config = join(root, 'config');
  hub = {
    exe,
    origin: `http://127.0.0.1:${port}`,
    env: (dir) => ({
      ...process.env,
      TELEMETRY_DESKTOP_CONFIG_DIR: dir,
      TELEMETRY_DESKTOP_ARCHIVE: archive,
      TELEMETRY_DESKTOP_PORT: String(port),
      TELEMETRY_DESKTOP_NO_LAUNCH: '1',
    }),
  };
  child = spawn(exe, ['serve'], { env: hub.env(config), stdio: 'ignore' });
  const until = Date.now() + 15_000;
  for (;;) {
    try {
      if ((await fetch(`${hub.origin}/api/telemetry/hello`)).ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > until) throw new Error('the hub did not come up');
    await new Promise((r) => setTimeout(r, 100));
  }
});

test.afterAll(async () => {
  if (child) await stopChild(child);
  if (root) await removeTree(root);
});

/** Nothing but the hub's own origin, no violation of its policy, no error of the page. */
async function clean(page: Page, seen: { requests: string[]; errors: string[] }): Promise<void> {
  expect(seen.requests.filter((r) => !r.split(' ')[1]!.startsWith(`${hub.origin}/`))).toEqual([]);
  expect(seen.errors).toEqual([]);
  expect(await violations(page)).toEqual([]);
}

test('the link pairs, the page shows the archive and follows a new export without a reload', async ({ page }) => {
  const link = pairingLink(join(root, 'config'), hub);
  const seen = await watchPage(page, { pageUrl: `${hub.origin}/` });
  await page.goto(link);
  await expect(page.getByTestId('summary')).toContainText('_Telemetry');
  await expect(page.getByTestId('summary')).toContainText('2 Rechner, 2 Exporte');
  // PC (the Markdown names no host) and DESKTOP are two machines, as in the web variant. The code left the address
  // bar; there is no button to pick a folder.
  expect(page.url()).toBe(`${hub.origin}/`);
  await expect(page.getByRole('button', { name: 'Ordner wählen' })).toHaveCount(0);
  await page.getByRole('button', { name: '_Telemetry/PC/2026-12-10' }).click();
  await expect(page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/2026-12-10' })).toBeVisible();

  // Another machine exports: the page shows it by itself, and the export that was open stays open.
  write('LAPTOP/2026-12-10/demo.nvim.json', exportJson('demo.nvim', 'LAPTOP', { commit: 'ccc2222dddd' }));
  await expect(page.getByTestId('summary')).toContainText('3 Rechner, 3 Exporte', { timeout: 10_000 });
  await expect(page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/2026-12-10' })).toBeVisible();

  // A reload keeps the session of the tab.
  await page.reload();
  await expect(page.getByTestId('summary')).toContainText('3 Rechner, 3 Exporte');
  await clean(page, seen);
});

test('without a link the page says how to get one, and the hub gives it nothing', async ({ page }) => {
  const seen = await watchPage(page, { pageUrl: `${hub.origin}/` });
  await page.goto(`${hub.origin}/`);
  await expect(page.getByTestId('hub-state')).toContainText('Nicht verbunden');
  await expect(page.getByTestId('summary')).toHaveCount(0);
  await clean(page, seen);
});
