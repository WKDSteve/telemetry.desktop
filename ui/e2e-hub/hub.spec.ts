// The page of the hub, served by the real program: it pairs with the link, shows the archive the hub reads, follows a
// change of the folder without a reload, keeps its session over a reload, says when no archive is set or the folder
// went, and asks nothing of any other origin.

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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
const children: ChildProcess[] = [];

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
  hub = await startHub('config', archive);
});

test.afterAll(async () => {
  for (const child of children) await stopChild(child);
  if (root) await removeTree(root);
});

/** A hub of its own config folder below `root`; `folder` is the archive it is given, `null` none at all. */
async function startHub(config: string, folder: string | null): Promise<HubTarget> {
  const port = await freePort();
  const target: HubTarget = {
    exe,
    origin: `http://127.0.0.1:${port}`,
    env: (dir) => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TELEMETRY_DESKTOP_CONFIG_DIR: dir,
        TELEMETRY_DESKTOP_PORT: String(port),
        TELEMETRY_DESKTOP_NO_LAUNCH: '1',
      };
      if (folder === null) delete env['TELEMETRY_DESKTOP_ARCHIVE'];
      else env['TELEMETRY_DESKTOP_ARCHIVE'] = folder;
      return env;
    },
  };
  children.push(spawn(exe, ['serve'], { env: target.env(join(root, config)), stdio: 'ignore' }));
  const until = Date.now() + 15_000;
  for (;;) {
    try {
      if ((await fetch(`${target.origin}/api/telemetry/hello`)).ok) return target;
    } catch {
      // not up yet
    }
    if (Date.now() > until) throw new Error('the hub did not come up');
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Nothing but the hub's own origin, no violation of its policy, no error of the page. */
async function clean(page: Page, seen: { requests: string[]; errors: string[] }, target: HubTarget = hub): Promise<void> {
  expect(seen.requests.filter((r) => !r.split(' ')[1]!.startsWith(`${target.origin}/`))).toEqual([]);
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

test('a hub without an archive says how to name one', async ({ page }) => {
  const bare = await startHub('config-bare', null);
  const seen = await watchPage(page, { pageUrl: `${bare.origin}/` });
  await page.goto(pairingLink(join(root, 'config-bare'), bare));
  await expect(page.getByText('Kein Archiv eingestellt.')).toBeVisible();
  await expect(page.getByText('telemetry-desktop archive <Ordner>')).toBeVisible();
  await expect(page.getByTestId('summary')).toHaveCount(0);
  await clean(page, seen, bare);
});

test('an archive folder that goes is said, and read again once it is back', async ({ page }) => {
  const dir = join(root, 'Moving');
  mkdirSync(join(dir, 'PC', '2026-12-10'), { recursive: true });
  writeFileSync(join(dir, 'PC', '2026-12-10', 'demo.nvim.json'), exportJson('demo.nvim', 'DESKTOP', { commit: 'aaa1111bbbb' }));
  const moving = await startHub('config-moving', dir);
  const seen = await watchPage(page, { pageUrl: `${moving.origin}/` });
  await page.goto(pairingLink(join(root, 'config-moving'), moving));
  await expect(page.getByTestId('summary')).toContainText('1 Rechner, 1 Export');

  renameSync(dir, `${dir}-away`);
  await expect(page.getByText('ist nicht da')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('summary')).toHaveCount(0);

  renameSync(`${dir}-away`, dir);
  await expect(page.getByTestId('summary')).toContainText('1 Rechner, 1 Export', { timeout: 15_000 });
  await clean(page, seen, moving);
});

test('the page goes back to an archive used before, forgets one, and says when one is gone', async ({ page }) => {
  // Three archives, as `telemetry-desktop archive <folder>` in a terminal would have left them in the settings.
  const archives = ['Alpha', 'Beta', 'Gone'].map((name) => join(root, name, '_Telemetry'));
  for (const [i, dir] of archives.slice(0, 2).entries()) {
    mkdirSync(join(dir, 'PC', '2026-12-10'), { recursive: true });
    writeFileSync(join(dir, 'PC', '2026-12-10', 'demo.nvim.json'), exportJson('demo.nvim', `HOST${i}`, { commit: 'aaa1111bbbb' }));
    mkdirSync(join(dir, 'PC', '2026-12-11'), { recursive: true });
    writeFileSync(join(dir, 'PC', '2026-12-11', 'demo.nvim.json'), exportJson('demo.nvim', `HOST${i}`, { commit: 'bbb2222cccc' }));
  }
  const config = join(root, 'config-recent');
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, 'config.json'), JSON.stringify({ archive: archives[0], recent: archives }));
  const two = await startHub('config-recent', null);
  const seen = await watchPage(page, { pageUrl: `${two.origin}/` });
  await page.goto(pairingLink(config, two));
  await expect(page.getByRole('heading', { name: 'Zuletzt benutzt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Alpha/_Telemetry', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Gone/_Telemetry', exact: true })).toBeDisabled();
  await expect(page.getByText('nicht mehr da')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(root);
  // The older export is opened by hand.
  await page.getByRole('button', { name: '_Telemetry/PC/2026-12-10' }).click();
  await expect(page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/2026-12-10' })).toBeVisible();

  await page.getByRole('button', { name: 'Beta/_Telemetry', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Beta/_Telemetry', exact: true })).toBeDisabled();
  await expect(page.getByText('HOST1').first()).toBeVisible();
  // The other archive starts at its own latest export, though it has one of the same path.
  await expect(page.getByRole('table', { name: 'Namespaces von _Telemetry/PC/2026-12-11' })).toBeVisible();
  // Kept for the next start.
  expect(JSON.parse(readFileSync(join(config, 'config.json'), 'utf8')).archive).toBe(archives[1]);

  await page.getByRole('button', { name: 'Gone/_Telemetry aus der Liste entfernen' }).click();
  await expect(page.getByText('Gone/_Telemetry')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Alpha/_Telemetry', exact: true })).toBeEnabled();
  await clean(page, seen, two);
});
