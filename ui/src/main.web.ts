// The page of the web variant: one HTML file opened from disk, the data a folder the person chose. No server; nothing
// here or below reaches the network, and the policy of the page forbids it. The tokens and base rules of appkit-ui
// first, the palette of this app between them (generated from its icon), the page's own rules after them.

import 'appkit-ui/tokens.css';
import './palette.css';
import 'appkit-ui/base.css';
import './page.css';
import { idbKeyValue, pickerSupport, RecentFolders, type PickerWindow } from 'appkit-web/folder';
import type { InputDocument } from 'appkit-web/folder-input';
import { mount } from 'svelte';
import logo from '../../assets/icons/telemetry-web/telemetry-web-small.svg?url';
import { chooseFolder, HANDLES_DB, readFolder } from './web/folder';
import { recentList } from './web/recent';
import WebPage from './web/WebPage.svelte';

declare const __WEB_BUILD__: string | null;

const target = document.getElementById('app');
if (target === null) throw new Error('#app is missing');

// The shell may name no file, so the icon of the tab comes in here, as a data: URL.
document.head.append(Object.assign(document.createElement('link'), { rel: 'icon', href: logo }));

const win = window as unknown as PickerWindow & { document: InputDocument };

// Only where the picker hands out handles the browser can keep (Chrome, Edge); a database of this page's own name.
const recent =
  pickerSupport(win) === 'ok' && typeof window.indexedDB !== 'undefined'
    ? recentList(new RecentFolders(idbKeyValue(window.indexedDB, HANDLES_DB)), Date.now)
    : undefined;

mount(WebPage, {
  target,
  props: {
    choose: () => chooseFolder(win),
    read: (picked) => readFolder(picked.folder),
    recent,
    build: __WEB_BUILD__,
  },
});
