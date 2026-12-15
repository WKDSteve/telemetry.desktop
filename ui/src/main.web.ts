// The page of the web variant: one HTML file opened from disk, the data a folder the person chose. No server; nothing
// here or below reaches the network, and the policy of the page forbids it. The tokens and base rules of appkit-ui
// first, the page's own rules after them.

import 'appkit-ui/tokens.css';
import 'appkit-ui/base.css';
import './page.css';
import type { PickerWindow } from 'appkit-web/folder';
import type { InputDocument } from 'appkit-web/folder-input';
import { mount } from 'svelte';
import { chooseFolder, readFolder } from './web/folder';
import WebPage from './web/WebPage.svelte';

declare const __WEB_BUILD__: string | null;

const target = document.getElementById('app');
if (target === null) throw new Error('#app is missing');

const win = window as unknown as PickerWindow & { document: InputDocument };

mount(WebPage, {
  target,
  props: {
    choose: () => chooseFolder(win),
    read: (picked) => readFolder(picked.folder),
    build: __WEB_BUILD__,
  },
});
