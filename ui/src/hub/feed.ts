// The page served by the hub (telemetry-hub): the same page as the web variant, but the files come from the hub, which
// reads the archive its settings name and says when it changed. The hub sends the texts as they are on disk; they are
// read here with the very reader the web variant uses for a folder it picked, so both show the same thing.
//
// The session: the hub's link carries a pairing code in the fragment (`telemetry-desktop open`, or the start from
// hub-desktop); it is traded for a session token at once and kept in the storage of this tab, so a reload keeps it.

import { ApiError, HubClient } from 'appkit-ui/client';
import { takePairingCode, type HistoryLike, type LocationLike } from 'appkit-ui/pair';
import { backoffSeconds, readStream, StreamRefused, type SseMessage } from 'appkit-ui/sse';
import { readFile } from '../lib/telemetry/read';
import type { FolderRead } from '../web/folder';

/** Where the routes of this app live (`IDENTITY.route` of telemetry-hub). */
export const API = '/api/telemetry';
/** The key of the session in the storage of the tab. */
export const TOKEN_KEY = 'telemetry-desktop.session';

/** `GET /api/telemetry/snapshot` (`telemetry.archive`, schema 1). */
export interface ArchiveDoc {
  schema: 1;
  kind: 'telemetry.archive';
  state: 'ready' | 'no_archive' | 'missing';
  folder: string | null;
  files: { path: string; text: string }[];
  skipped: { path: string; reason: string }[];
  seen: number;
  truncated: boolean;
}

/** What the page is told: the folder as it reads one, or why there is none. */
export type HubRead =
  | { state: 'ready'; read: FolderRead }
  | { state: 'no_archive' }
  | { state: 'missing'; folder: string | null }
  | { state: 'no_session' };

/** A folder of `GET /api/telemetry/recent`: the one that is read, or one used before. Never its whole path. */
export interface HubFolder {
  id: string;
  name: string;
  parent: string | null;
  there: boolean;
  current: boolean;
}

/** What the page asks of the hub: follow it, and stop when the page goes; switch between the folders used before. */
export interface HubFeed {
  start(onRead: (read: HubRead) => void, onError: (message: string) => void): () => void;
  /** Empty before the session is there. */
  folders(): Promise<HubFolder[]>;
  /** The hub reads this folder from now on; the stream of `start` tells what is in it. */
  open(id: string): Promise<void>;
  forget(id: string): Promise<void>;
}

/** The refusals of `open` and `forget`, in the words of the page. */
const REFUSALS: Record<string, string> = {
  folder_gone: 'Diesen Ordner gibt es nicht mehr. Entferne ihn aus der Liste.',
  unknown_folder: 'Dieser Ordner steht nicht mehr in der Liste.',
  folder_in_use: 'Der gelesene Ordner bleibt in der Liste.',
};

/** The snapshot as the web variant's `readFolder` would have read the same folder. */
export function toFolderRead(doc: ArchiveDoc): FolderRead {
  const out: FolderRead = {
    folder: doc.folder ?? '',
    records: [],
    skipped: doc.skipped.map((s) => ({ path: s.path, reason: s.reason })),
    // The page says "stopped after n - 1 files" for a walk that stopped: the hub counts the files it looked at.
    files: doc.truncated ? doc.seen + 1 : doc.seen,
    truncated: doc.truncated,
  };
  for (const file of doc.files) {
    const result = readFile(file.path, file.text);
    if (result.kind === 'record') out.records.push(result.record);
    else if (result.kind === 'skipped') out.skipped.push(result.skipped);
  }
  return out;
}

/** The answer of the hub, as the page shows it. */
export function toHubRead(doc: ArchiveDoc): HubRead {
  if (doc.state === 'no_archive') return { state: 'no_archive' };
  if (doc.state === 'missing') return { state: 'missing', folder: doc.folder };
  return { state: 'ready', read: toFolderRead(doc) };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface FeedEnv {
  fetch: typeof fetch;
  location: LocationLike;
  history: HistoryLike;
  session: StorageLike;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  /** Called with a function to run when the window gets the focus back; returns the function that stops that. */
  onFocus: (run: () => void) => () => void;
}

function safe<T>(work: () => T): T | null {
  try {
    return work();
  } catch {
    return null;
  }
}

/** The feed of the hub this page came from. */
export function hubFeed(env: FeedEnv): HubFeed {
  const client = new HubClient(env.fetch, API);

  const change = async (route: 'open' | 'forget', id: string): Promise<void> => {
    try {
      await client.post(client.route(route), { id });
    } catch (e) {
      const known = e instanceof ApiError ? REFUSALS[e.code] : undefined;
      throw known ? new Error(known) : e;
    }
  };

  return {
    async folders() {
      if (!client.hasToken) return [];
      return (await client.json<{ folders: HubFolder[] }>(client.route('recent'))).folders;
    },
    open: (id) => change('open', id),
    forget: (id) => change('forget', id),
    start(onRead, onError) {
      const stop = new AbortController();
      let etag: string | null = null;
      let timer: unknown = null;

      const forget = () => {
        safe(() => env.session.removeItem(TOKEN_KEY));
        client.setToken(null);
        stop.abort();
        onRead({ state: 'no_session' });
      };
      client.onUnauthorized = forget;

      const load = async () => {
        const result = await client.snapshot(etag);
        // A page that went (or a session that ended) meanwhile is told nothing more.
        if (stop.signal.aborted || result.kind === 'not_modified') return;
        etag = result.etag;
        onRead(toHubRead(result.doc as ArchiveDoc));
      };

      // One read at a time, in order: a read asked for while one runs is made once after it, so an older answer never
      // comes last and replaces a newer one.
      let running: Promise<void> | null = null;
      let again = false;
      const refresh = (): Promise<void> => {
        if (running) {
          again = true;
          return running;
        }
        running = (async () => {
          try {
            do {
              again = false;
              await load();
            } while (again && !stop.signal.aborted);
          } finally {
            running = null;
          }
        })();
        return running;
      };

      const follow = async () => {
        let attempt = 0;
        while (!stop.signal.aborted) {
          try {
            await readStream(
              env.fetch,
              client.eventsUrl,
              client.bearer,
              {
                onOpen: () => {
                  attempt = 0;
                  // What changed between the last read and this stream has no event: read again (a 304 when
                  // nothing did). This covers the start and every new stream after a break.
                  void refresh().catch(report);
                },
                onMessage: (message: SseMessage) => {
                  if (message.event === 'archive' || message.event === 'resync') void refresh().catch(report);
                },
              },
              stop.signal,
            );
          } catch (e) {
            if (e instanceof StreamRefused && e.status === 401) {
              forget();
              return;
            }
          }
          if (stop.signal.aborted) return;
          // A pause before the next stream; it reads again once it is open.
          await new Promise<void>((done) => {
            timer = env.setTimeout(done, backoffSeconds(attempt++) * 1000);
          });
        }
      };

      const report = (e: unknown) => {
        if (stop.signal.aborted) return;
        onError(e instanceof ApiError ? `Der Hub antwortet nicht: ${e.message}` : e instanceof Error ? e.message : String(e));
      };

      void (async () => {
        // Never during `start` itself: its caller gets the function that stops the feed first.
        await Promise.resolve();
        if (stop.signal.aborted) return;
        try {
          const code = takePairingCode(env.location, env.history);
          let token = safe(() => env.session.getItem(TOKEN_KEY));
          if (code !== null) {
            token = await client.exchange(code);
            safe(() => env.session.setItem(TOKEN_KEY, token as string));
          }
          if (token === null) {
            onRead({ state: 'no_session' });
            return;
          }
          client.setToken(token);
          await refresh();
          if (stop.signal.aborted) return;
          void follow();
        } catch (e) {
          report(e);
        }
      })();

      // A window that got the focus back asks for a scan; the stream tells what it found.
      const unfocus = env.onFocus(() => {
        if (client.hasToken && !stop.signal.aborted) void client.rescan().catch(() => {});
      });

      return () => {
        stop.abort();
        unfocus();
        if (timer !== null) env.clearTimeout(timer);
      };
    },
  };
}
