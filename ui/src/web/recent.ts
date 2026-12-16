// The folders read before, to read again with one click. Only a browser with the folder picker (Chrome, Edge) can
// keep them: its folder handle can be stored in IndexedDB, also by a file opened from disk, and asked again for its
// permission. A folder from a file input (Firefox, Safari) is no handle and cannot be kept, so there the list stays
// empty instead of naming folders it cannot open. Only the handles are kept, never what the files hold.

import { grantAccess, permissionOf, type DirHandle, type DirHandleLike, type RecentFolders } from 'appkit-web/folder';
import type { Pick } from './folder';

/** What a click on the folder will meet: read at once, a question of the browser, refused, or no folder any more. */
export type Access = 'granted' | 'prompt' | 'denied' | 'gone';

export interface RecentView {
  id: string;
  name: string;
  /** When it was read last, ms since the epoch (0: unknown). */
  lastUsed: number;
  access: Access;
}

export interface RecentList {
  /** The folders, the one read last first, each with the permission it has now. */
  list(): Promise<RecentView[]>;
  /** From a click: asks the browser for the permission again where it dropped it. */
  open(id: string): Promise<Pick>;
  /** After a folder was read: it moves up, or comes in. Folders that are no handle are left out. */
  remember(folder: DirHandleLike): Promise<void>;
  forget(id: string): Promise<void>;
  clear(): Promise<void>;
}

/** Whether `folder` is a handle the browser can keep and ask again, not a folder of a file input. */
export function storable(folder: DirHandleLike): folder is DirHandle {
  const h = folder as Partial<DirHandle>;
  return typeof h.queryPermission === 'function' && typeof h.requestPermission === 'function';
}

export function recentList(store: RecentFolders, now: () => number): RecentList {
  return {
    async list() {
      const entries = await store.list();
      // All at once: a browser that does not answer holds each look for the time limit of permissionOf, not in turn.
      return Promise.all(
        entries.map(async (e) => ({ id: e.id, name: e.name, lastUsed: e.lastUsed, access: await permissionOf(e.handle, 'read') })),
      );
    },
    async open(id) {
      const entry = (await store.list()).find((e) => e.id === id);
      if (!entry) return { kind: 'failed', message: 'Dieser Ordner steht nicht mehr in der Liste.' };
      let access = await permissionOf(entry.handle, 'read');
      if (access === 'prompt') access = await grantAccess(entry.handle, 'read');
      if (access === 'gone') return { kind: 'failed', message: `Den Ordner „${entry.name}“ gibt es nicht mehr. Entferne ihn aus der Liste.` };
      if (access !== 'granted') return { kind: 'failed', message: `Der Browser gibt den Ordner „${entry.name}“ nicht frei. Wähle ihn neu oder entferne ihn.` };
      return { kind: 'picked', folder: entry.handle };
    },
    async remember(folder) {
      if (!storable(folder)) return;
      // The list is a convenience: a browser that cannot keep it must not keep the person from the folder just read.
      try {
        await store.remember(folder, now());
      } catch {
        // the next start simply does not list this folder
      }
    },
    forget: (id) => store.forget(id),
    async clear() {
      for (const entry of await store.list()) await store.forget(entry.id);
    },
  };
}
