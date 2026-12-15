// Packs the page of the web variant into one file.
//
//   pnpm web:build            (= vite build --mode web, then this)
//   node web/pack.mjs [--dist=<folder of vite build --mode web>] [--out=<folder>]    (from ui/)
//
// In:  dist-web/index.web.html with its one script and its one style.
// Out: <out>/telemetry.html and <out>/SHA256SUMS. Everything is in the file, with the kit's strict Content-Security-Policy
//      as a meta tag (no request, no worker, no WASM). The page is opened from disk (file://) and needs no server.
// The build refuses a file whose shell loads anything; what the script does at run time is checked by the browser test
// (e2e-web/), which opens the file and watches every request.

import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble as assemblePage, CSP_STRICT, readDist as readKitDist, verifyShell as verifyKitShell, writePage } from 'appkit-web/pack';

const ui = join(dirname(fileURLToPath(import.meta.url)), '..');

export const CSP = CSP_STRICT;
export const FILE = 'telemetry.html';

/** The single file. */
export function assemble({ css, js, build }) {
  return assemblePage({ css, js, partIds: [], parts: {}, csp: CSP, title: 'telemetry', comment: `telemetry-desktop web variant, build ${build}` });
}

/** What the page without the contents of its scripts and styles may not hold; empty when it is fine. */
export function verifyShell(html) {
  return verifyKitShell(html, { partIds: [] });
}

function commit() {
  try {
    return execFileSync('git', ['-C', ui, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function main() {
  const arg = (name, fallback) => {
    const given = process.argv.find((a) => a.startsWith(`--${name}=`));
    return resolve(given ? given.slice(name.length + 3) : fallback);
  };
  const dist = arg('dist', join(ui, 'dist-web'));
  const out = arg('out', dist);
  const { js, css } = readKitDist(dist, 'index.web.html');
  const html = assemble({ css, js, build: commit() });
  const problems = verifyShell(html);
  if (problems.length) {
    for (const p of problems) console.error('pack: ' + p);
    process.exit(1);
  }
  const sha = writePage(out, FILE, html);
  console.log(`${sha}  ${join(out, FILE)} (${html.length} bytes: script ${js.length}, style ${css.length})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
