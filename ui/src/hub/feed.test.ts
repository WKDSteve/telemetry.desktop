import type { DirHandleLike, FileHandleLike } from 'appkit-web/folder';
import { describe, expect, it } from 'vitest';
import { exportJson, MARKDOWN_OLD } from '../lib/telemetry/fixtures';
import { readFolder } from '../web/folder';
import { hubFeed, toFolderRead, toHubRead, TOKEN_KEY, type ArchiveDoc, type FeedEnv, type HubRead } from './feed';

const FILES = {
  '_Telemetry/PC/16112026/demo.nvim.md': MARKDOWN_OLD,
  '_Telemetry/PC/2026-12-10/demo.nvim.json': exportJson('demo.nvim', 'DESKTOP'),
  '_Telemetry/PC/2026-12-10/broken.json': '{"data": ',
};

function doc(extra: Partial<ArchiveDoc> = {}): ArchiveDoc {
  return {
    schema: 1,
    kind: 'telemetry.archive',
    state: 'ready',
    folder: '_Telemetry',
    files: Object.entries(FILES).map(([path, text]) => ({ path, text })),
    skipped: [],
    seen: 4,
    truncated: false,
    ...extra,
  };
}

/** The same files as a picked folder, for `readFolder` of the web variant. */
function picked(): DirHandleLike {
  type Tree = { [name: string]: string | Tree };
  const tree: Tree = {};
  for (const [path, text] of Object.entries(FILES)) {
    const parts = path.split('/').slice(1);
    let at = tree;
    for (const p of parts.slice(0, -1)) at = (at[p] ??= {}) as Tree;
    at[parts.at(-1)!] = text;
  }
  tree['notes.txt'] = 'x';
  const dir = (name: string, t: Tree): DirHandleLike => ({
    kind: 'directory',
    name,
    async *values() {
      for (const [child, value] of Object.entries(t)) {
        if (typeof value !== 'string') {
          yield dir(child, value);
          continue;
        }
        const bytes = new TextEncoder().encode(value);
        const file: FileHandleLike = {
          kind: 'file',
          name: child,
          getFile: async () => ({ size: bytes.length, arrayBuffer: async () => bytes.slice().buffer }),
        };
        yield file;
      }
    },
  });
  return dir('_Telemetry', tree);
}

describe('toFolderRead', () => {
  it('reads the files of the hub as the web variant reads the same folder', async () => {
    const fromHub = toFolderRead(doc());
    const fromPicker = await readFolder(picked());
    expect(fromHub.records).toEqual(fromPicker.records);
    expect(fromHub.skipped).toEqual(fromPicker.skipped);
    expect(fromHub.folder).toBe('_Telemetry');
    expect(fromHub.files).toBe(fromPicker.files);
    expect(fromHub.records).toHaveLength(2);
    expect(fromHub.skipped.map((s) => s.path)).toEqual(['_Telemetry/PC/2026-12-10/broken.json']);
  });

  it('keeps what the hub skipped and says a stopped walk as the page counts it', () => {
    const read = toFolderRead(doc({ files: [], skipped: [{ path: '_Telemetry/x.json', reason: 'nicht lesbar' }], seen: 5, truncated: true }));
    expect(read.skipped).toEqual([{ path: '_Telemetry/x.json', reason: 'nicht lesbar' }]);
    expect(read.truncated).toBe(true);
    expect(read.files).toBe(6);
  });

  it('says why there is nothing to show', () => {
    expect(toHubRead(doc({ state: 'no_archive', folder: null, files: [] }))).toEqual({ state: 'no_archive' });
    expect(toHubRead(doc({ state: 'missing', files: [] }))).toEqual({ state: 'missing', folder: '_Telemetry' });
    expect(toHubRead(doc()).state).toBe('ready');
  });
});

interface Call {
  url: string;
  auth: string | null;
  method: string;
  ifNoneMatch: string | null;
}

/** A hub that answers the exchange, the snapshot and an event stream that ends at once. */
function fakeEnv(opts: { hash?: string; stored?: string; snapshotStatus?: number; snapshotGate?: Promise<void> } = {}) {
  const calls: Call[] = [];
  const store = new Map<string, string>(opts.stored ? [[TOKEN_KEY, opts.stored]] : []);
  const replaced: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, auth: headers.get('Authorization'), method: init?.method ?? 'GET', ifNoneMatch: headers.get('If-None-Match') });
    if (url === '/auth/exchange') return new Response(JSON.stringify({ token: 'T1' }), { status: 200 });
    if (url === '/api/telemetry/snapshot') {
      if (opts.snapshotGate) await opts.snapshotGate;
      if (headers.get('If-None-Match') === '"abc"') return new Response(null, { status: 304, headers: { ETag: '"abc"' } });
      const status = opts.snapshotStatus ?? 200;
      if (status !== 200) return new Response('{"error":{"code":"x","message":"no"}}', { status });
      return new Response(JSON.stringify(doc()), { status: 200, headers: { ETag: '"abc"' } });
    }
    if (url === '/api/telemetry/events') return new Response('event: hello\ndata: {}\n\n', { status: 200 });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  const env: FeedEnv = {
    fetch: fetchFn,
    location: { hash: opts.hash ?? '', pathname: '/', search: '' },
    history: { replaceState: (_d, _u, url) => void replaced.push(String(url)) },
    session: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    },
    // The reconnect waits no time in the test, but the test stops the feed before it loops.
    setTimeout: () => 0,
    clearTimeout: () => {},
    onFocus: () => () => {},
  };
  return { env, calls, store, replaced };
}

async function first(env: FeedEnv): Promise<{ read: HubRead; stop: () => void }> {
  return new Promise((done, fail) => {
    const stop = hubFeed(env).start(
      (read) => done({ read, stop }),
      (message) => fail(new Error(message)),
    );
  });
}

describe('hubFeed', () => {
  const CODE = 'ab'.repeat(16);

  it('trades the code of the link for a session, keeps it in the tab and reads the archive with it', async () => {
    const { env, calls, store, replaced } = fakeEnv({ hash: `#pair=${CODE}` });
    const { read, stop } = await first(env);
    stop();
    expect(read.state).toBe('ready');
    expect(store.get(TOKEN_KEY)).toBe('T1');
    // The code left the address bar.
    expect(replaced).toEqual(['/']);
    expect(calls[0]).toMatchObject({ url: '/auth/exchange', method: 'POST', auth: null });
    expect(calls[1]).toMatchObject({ url: '/api/telemetry/snapshot', auth: 'Bearer T1' });
  });

  it('takes the session of the tab after a reload and asks for no code', async () => {
    const { env, calls } = fakeEnv({ stored: 'T0' });
    const { read, stop } = await first(env);
    stop();
    expect(read.state).toBe('ready');
    expect(calls.map((c) => c.url)).not.toContain('/auth/exchange');
    expect(calls[0]).toMatchObject({ url: '/api/telemetry/snapshot', auth: 'Bearer T0' });
  });

  it('reads again once the stream is open, so a change before it is not lost', async () => {
    const { env, calls } = fakeEnv({ stored: 'T0' });
    const { stop } = await first(env);
    for (let i = 0; i < 50 && calls.filter((c) => c.url === '/api/telemetry/snapshot').length < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    stop();
    const reads = calls.filter((c) => c.url === '/api/telemetry/snapshot');
    expect(reads).toHaveLength(2);
    // The second read names what it has: nothing changed, so the hub says 304.
    expect(reads[1]!.ifNoneMatch).toBe('"abc"');
    expect(calls.findIndex((c) => c.url === '/api/telemetry/events')).toBeLessThan(calls.lastIndexOf(reads[1]!));
  });

  it('tells a page that went nothing more, also not what was on its way', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { env } = fakeEnv({ stored: 'T0', snapshotGate: gate });
    const reads: HubRead[] = [];
    const stop = hubFeed(env).start(
      (read) => reads.push(read),
      () => {},
    );
    await new Promise((r) => setTimeout(r, 10));
    stop();
    open();
    await new Promise((r) => setTimeout(r, 10));
    expect(reads).toEqual([]);
  });

  it('without a session it says so and asks nothing', async () => {
    const { env, calls } = fakeEnv();
    const { read, stop } = await first(env);
    stop();
    expect(read).toEqual({ state: 'no_session' });
    expect(calls).toEqual([]);
  });

  it('a session the hub no longer knows is forgotten', async () => {
    const { env, store } = fakeEnv({ stored: 'OLD', snapshotStatus: 401 });
    const { read, stop } = await first(env);
    stop();
    expect(read).toEqual({ state: 'no_session' });
    expect(store.has(TOKEN_KEY)).toBe(false);
  });
});
