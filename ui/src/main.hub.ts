// The page the hub serves (telemetry-hub, embedded from ui/dist): the same page as the web variant, the files from the
// hub. The tokens and base rules of appkit-ui first, the palette of this app between them (generated from its icon), the
// page's own rules after them.

import 'appkit-ui/tokens.css';
import './palette.css';
import 'appkit-ui/base.css';
import './page.css';
import { mount } from 'svelte';
import logo from '../../assets/icons/telemetry-desktop/telemetry-desktop-small.svg?url';
import { hubFeed } from './hub/feed';
import WebPage from './web/WebPage.svelte';

declare const __WEB_BUILD__: string | null;

const target = document.getElementById('app');
if (target === null) throw new Error('#app is missing');

document.head.append(Object.assign(document.createElement('link'), { rel: 'icon', href: logo }));

const hub = hubFeed({
  fetch: (input, init) => window.fetch(input, init),
  location: window.location,
  history: window.history,
  session: window.sessionStorage,
  setTimeout: (run, ms) => window.setTimeout(run, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  onFocus: (run) => {
    const seen = () => {
      if (document.visibilityState === 'visible') run();
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  },
});

mount(WebPage, { target, props: { hub, mark: logo, build: __WEB_BUILD__ } });
