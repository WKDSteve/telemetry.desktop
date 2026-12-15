// The folder the page reads: choosing it (the kit's picker, or a folder input where the browser has none) and walking
// it. The page only reads. Every local file shares the origin file://, so the folders used before are kept in a database
// of this page's own name, and no other is ever opened.

import { pickFolder as kitPickFolder, pickerSupport, type DirHandleLike, type FileHandleLike, type PickerWindow } from 'appkit-web/folder';
import { inputFolderSupport, pickFolderByInput, type InputDocument } from 'appkit-web/folder-input';
import { readFile, wanted } from '../lib/telemetry/read';
import type { NamespaceRecord, Skipped } from '../lib/telemetry/types';

// The picker's id allows letters, digits, '_' and '-' only (File System Access API), so no dot here.
export const PICKER_ID = 'telemetry-web-folder';
export const HANDLES_DB = 'telemetry.web';

/** A walk stops after this many files, so a wrong pick (a whole drive) ends instead of reading for minutes. */
export const MAX_FILES = 20_000;
/** Folders a walk never enters: they hold no telemetry and can be huge. */
const SKIP_DIRS = new Set(['.git', 'node_modules', '.cache']);

export type Pick = { kind: 'picked'; folder: DirHandleLike } | { kind: 'cancelled' } | { kind: 'failed'; message: string };

/** The picker where the browser has one, else a folder input (Firefox, Safari). */
export async function chooseFolder(win: PickerWindow & { document?: InputDocument }): Promise<Pick> {
  if (pickerSupport(win) === 'ok') {
    const result = await kitPickFolder(win, { id: PICKER_ID, mode: 'read' });
    if (result.kind === 'picked') return { kind: 'picked', folder: result.handle };
    if (result.kind === 'cancelled') return { kind: 'cancelled' };
    return { kind: 'failed', message: result.message };
  }
  if (win.document && inputFolderSupport(win.document)) {
    const result = await pickFolderByInput(win.document);
    if (result.kind === 'picked') return { kind: 'picked', folder: result.folder };
    if (result.kind === 'cancelled') return { kind: 'cancelled' };
    if (result.kind === 'empty') return { kind: 'failed', message: 'Der Ordner ist leer.' };
    if (result.kind === 'no_paths') return { kind: 'failed', message: 'Dieser Browser nennt die Pfade der Dateien nicht.' };
    return { kind: 'failed', message: result.message };
  }
  return { kind: 'failed', message: 'Dieser Browser kann keinen Ordner öffnen.' };
}

export interface FolderRead {
  folder: string;
  records: NamespaceRecord[];
  skipped: Skipped[];
  /** Files looked at (also those not ours). */
  files: number;
  /** The walk stopped at MAX_FILES. */
  truncated: boolean;
}

const decoder = new TextDecoder('utf-8');

/** Reads every telemetry file below `folder`. Paths start with the folder's own name, `/` separated. */
export async function readFolder(folder: DirHandleLike, maxFiles = MAX_FILES): Promise<FolderRead> {
  const out: FolderRead = { folder: folder.name, records: [], skipped: [], files: 0, truncated: false };
  const walk = async (dir: DirHandleLike, prefix: string): Promise<void> => {
    const entries: (FileHandleLike | DirHandleLike)[] = [];
    for await (const entry of dir.values()) entries.push(entry);
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (out.truncated) return;
      const path = `${prefix}/${entry.name}`;
      if (entry.kind === 'directory') {
        if (!SKIP_DIRS.has(entry.name)) await walk(entry, path);
        continue;
      }
      out.files++;
      if (out.files > maxFiles) {
        out.truncated = true;
        return;
      }
      let file;
      try {
        file = await entry.getFile();
      } catch (error) {
        out.skipped.push({ path, reason: `nicht lesbar (${error instanceof Error ? error.message : 'Fehler'})` });
        continue;
      }
      if (!wanted(entry.name, file.size)) continue;
      const result = readFile(path, decoder.decode(await file.arrayBuffer()));
      if (result.kind === 'record') out.records.push(result.record);
      else if (result.kind === 'skipped') out.skipped.push(result.skipped);
    }
  };
  await walk(folder, folder.name);
  return out;
}
