<!--
  The web variant: pick a folder, see its exports by machine, one export's namespaces, one namespace's functions.
  Everything is computed here from the files read (lib/telemetry); nothing leaves the page.
-->
<script lang="ts">
  import { commitsByNamespace, groupRecords, type ExportGroup } from '../lib/telemetry/archive';
  import { byCalls, summarize, type NamespaceSummary } from '../lib/telemetry/metrics';
  import type { FnRow, NamespaceRecord } from '../lib/telemetry/types';
  import type { FolderRead, Pick } from './folder';
  import { count, DASH, fmtBucket, fmtCommit, fmtHost, fmtInt, fmtMs, fmtSource, fmtTime } from './format';
  import SortTable from './SortTable.svelte';
  import type { Column } from './table';
  // The mark of the page, from assets/icons of this repository (rule APP-11); a data: URL in the single file.
  import logo from '../../../assets/icons/telemetry-web/telemetry-web-small.svg?url';

  interface Props {
    choose: () => Promise<Pick>;
    read: (folder: Pick & { kind: 'picked' }) => Promise<FolderRead>;
    build: string | null;
  }

  let { choose, read, build }: Props = $props();

  let loaded = $state<FolderRead | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let exportDir = $state<string | null>(null);
  let namespace = $state<string | null>(null);

  const machines = $derived(loaded ? groupRecords(loaded.records) : []);
  const exports = $derived(machines.flatMap((m) => m.exports));
  const commits = $derived(commitsByNamespace(machines));
  const current = $derived(exports.find((e) => e.dir === exportDir) ?? null);
  const record = $derived(current?.records.find((r) => r.namespace === namespace) ?? null);

  async function pick() {
    error = null;
    const picked = await choose();
    if (picked.kind === 'cancelled') return;
    if (picked.kind === 'failed') {
      error = picked.message;
      return;
    }
    busy = true;
    try {
      loaded = await read(picked);
      const first = groupRecords(loaded.records).flatMap((m) => m.exports);
      exportDir = first.length > 0 ? first[first.length - 1]!.dir : null;
      namespace = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  interface ExportRow {
    group: ExportGroup;
    calls: number;
    errors: number;
  }
  const exportRows = $derived(
    exports.map((group) => {
      let calls = 0;
      let errors = 0;
      for (const r of group.records) {
        const s = summarize(r);
        calls += s.calls;
        errors += s.errors;
      }
      return { group, calls, errors } satisfies ExportRow;
    }),
  );

  function atText(g: ExportGroup): string {
    if (g.at_from === 'file') return fmtTime(g.at, true);
    if (g.at_from === 'name') return `${fmtTime(g.at)} (Ordnername)`;
    if (g.at_from === 'name-guess') return `${fmtTime(g.at)} (Ordnername, Tag/Monat geraten)`;
    return DASH;
  }

  const exportColumns: Column<ExportRow>[] = [
    { id: 'export', label: 'Export', type: 'text', value: (r) => r.group.dir },
    { id: 'host', label: 'Rechner', type: 'text', value: (r) => r.group.host, show: (r) => fmtHost(r.group.host), title: (r) => (r.group.host_from === 'path' ? 'aus dem Ordner darüber' : r.group.host_from === 'file' ? 'aus den Dateien (host)' : undefined) },
    { id: 'at', label: 'Zeitpunkt', type: 'number', value: (r) => r.group.at, show: (r) => atText(r.group), mark: (r) => (r.group.at_from === 'name-guess' ? 'warn' : undefined) },
    { id: 'source', label: 'Quelle', type: 'text', value: (r) => r.group.sources.map(fmtSource).join(', ') },
    { id: 'ns', label: 'Namespaces', type: 'number', value: (r) => r.group.records.length, show: (r) => fmtInt(r.group.records.length) },
    { id: 'calls', label: 'Aufrufe', type: 'number', value: (r) => r.calls, show: (r) => fmtInt(r.calls) },
    { id: 'errors', label: 'Fehler', type: 'number', value: (r) => r.errors, show: (r) => fmtInt(r.errors), mark: (r) => (r.errors > 0 ? 'bad' : undefined) },
  ];

  interface NsRow {
    record: NamespaceRecord;
    s: NamespaceSummary;
    commits: string[];
  }
  const nsRows = $derived(current ? current.records.map((record) => ({ record, s: summarize(record), commits: commits.get(record.namespace) ?? [] }) satisfies NsRow) : []);

  function codeTitle(r: NsRow): string | undefined {
    if (r.commits.length > 1) return `Gemischte Code-Stände über die Exporte: ${r.commits.map((c) => c.slice(0, 7)).join(', ')}`;
    if (r.s.commit === null) return 'Kein Code-Stand in den Daten (info.commit)';
    return r.s.branch ? `Branch ${r.s.branch}` : undefined;
  }

  const nsColumns: Column<NsRow>[] = [
    { id: 'ns', label: 'Namespace', type: 'text', value: (r) => r.record.namespace },
    { id: 'calls', label: 'Aufrufe', type: 'number', value: (r) => r.s.calls, show: (r) => fmtInt(r.s.calls) },
    { id: 'errors', label: 'Fehler', type: 'number', value: (r) => r.s.errors, show: (r) => fmtInt(r.s.errors), mark: (r) => (r.s.errors > 0 ? 'bad' : undefined) },
    { id: 'fns', label: 'Funktionen', type: 'number', value: (r) => r.s.functions, show: (r) => fmtInt(r.s.functions) },
    { id: 'wrapped', label: 'Gewrappt', type: 'number', value: (r) => r.record.wrapped, show: (r) => fmtInt(r.record.wrapped), title: () => 'Nur im Markdown-Kopf; die JSON-Daten kennen die gewrappten Funktionen noch nicht' },
    { id: 'max', label: 'Max', type: 'number', value: (r) => r.s.max_ms, show: (r) => fmtMs(r.s.max_ms) },
    { id: 'out', label: '≥ 1 s', type: 'number', value: (r) => r.s.outliers, show: (r) => fmtInt(r.s.outliers), mark: (r) => ((r.s.outliers ?? 0) > 0 ? 'warn' : undefined) },
    { id: 'sessions', label: 'Sitzungen', type: 'number', value: (r) => r.record.sessions, show: (r) => fmtInt(r.record.sessions) },
    { id: 'since', label: 'Sammelt seit', type: 'number', value: (r) => r.record.started_at, show: (r) => fmtTime(r.record.started_at, true) },
    {
      id: 'commit',
      label: 'Code-Stand',
      type: 'text',
      value: (r) => r.s.commit,
      show: (r) => (r.commits.length > 1 ? `${fmtCommit(r.s.commit)} (gemischt)` : fmtCommit(r.s.commit)),
      title: codeTitle,
      mark: (r) => (r.commits.length > 1 ? 'warn' : r.s.commit === null ? 'muted' : undefined),
    },
  ];

  const fnColumns: Column<FnRow>[] = [
    { id: 'key', label: 'Funktion', type: 'text', value: (f) => f.key },
    { id: 'calls', label: 'Aufrufe', type: 'number', value: (f) => f.calls, show: (f) => fmtInt(f.calls) },
    { id: 'errors', label: 'Fehler', type: 'number', value: (f) => f.errors, show: (f) => fmtInt(f.errors), mark: (f) => (f.errors > 0 ? 'bad' : undefined) },
    { id: 'mean', label: 'Ø', type: 'number', value: (f) => f.mean_ms, show: (f) => fmtMs(f.mean_ms) },
    { id: 'max', label: 'Max', type: 'number', value: (f) => f.max_ms, show: (f) => fmtMs(f.max_ms) },
    { id: 'median', label: 'Median', type: 'number', value: (f) => f.median_bucket, show: (f) => fmtBucket(f.median_bucket) },
    { id: 'out', label: '≥ 1 s', type: 'number', value: (f) => f.outliers, show: (f) => fmtInt(f.outliers), mark: (f) => ((f.outliers ?? 0) > 0 ? 'warn' : undefined) },
  ];

  const fnRows = $derived(record ? byCalls(record.functions) : []);
</script>

<header>
  <h1 translate="no"><img src={logo} alt="" width="28" height="28" />telemetry</h1>
  <p class="lead">Laufzeit-Telemetrie von runtime-analysis.nvim: Rechner, Exporte und Code-Stände nebeneinander.</p>
  <div class="actions">
    <button type="button" class="primary" onclick={pick} disabled={busy}>{busy ? 'Lese …' : 'Ordner wählen'}</button>
    {#if build}<span class="muted">Build {build}</span>{/if}
  </div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</header>

<main>
  {#if !loaded}
    <p class="hint">
      Wähle einen Ordner mit Telemetrie-Dateien, etwa <code>_Telemetry</code> des tasks-vault, einen Export von
      <code>:RATelemetry export-all</code> oder den Store <code>runtime-analysis.nvim/telemetry</code>. Gelesen wird nur
      auf diesem Rechner; die Seite sendet nichts.
    </p>
  {:else}
    <p class="summary" data-testid="summary">
      <strong>{loaded.folder}</strong>: {count(loaded.files, 'Datei', 'Dateien')}, {count(loaded.records.length, 'Namespace-Datei', 'Namespace-Dateien')},
      {fmtInt(machines.length)} Rechner, {fmtInt(exports.length)} Exporte.
    </p>
    {#if loaded.truncated}
      <p class="warn" role="alert">Abgebrochen nach {fmtInt(loaded.files - 1)} Dateien: ist das der richtige Ordner?</p>
    {/if}
    {#if loaded.skipped.length > 0}
      <details class="skipped">
        <summary>{count(loaded.skipped.length, 'Datei', 'Dateien')} übersprungen</summary>
        <ul>
          {#each loaded.skipped as s (s.path)}<li><code>{s.path}</code>: {s.reason}</li>{/each}
        </ul>
      </details>
    {/if}

    {#if exports.length === 0}
      <p class="hint">In diesem Ordner liegen keine Telemetrie-Dateien.</p>
    {:else}
      <section aria-labelledby="h-exports">
        <h2 id="h-exports">Rechner und Exporte</h2>
        <SortTable caption="Exporte je Rechner" columns={exportColumns} rows={exportRows} rowKey={(r) => r.group.dir} initial={{ id: 'at', direction: 'ascending' }} selected={exportDir}>
          {#snippet first(r)}
            <button type="button" class="link" aria-pressed={exportDir === r.group.dir} onclick={() => ((exportDir = r.group.dir), (namespace = null))}>{r.group.dir}</button>
          {/snippet}
        </SortTable>
      </section>
    {/if}

    {#if current}
      <section aria-labelledby="h-ns">
        <h2 id="h-ns">Namespaces in {current.name} <span class="muted">({fmtHost(current.host)})</span></h2>
        {#if current.sources.includes('markdown')}
          <p class="note">Aus Markdown gelesen: ohne Tageswerte, das Mittel auf zwei Stellen gerundet, Max und Median erst in neueren Exporten.</p>
        {/if}
        {#key current.dir}
          <SortTable caption="Namespaces von {current.dir}" columns={nsColumns} rows={nsRows} rowKey={(r) => r.record.namespace} initial={{ id: 'calls', direction: 'descending' }} selected={namespace}>
            {#snippet first(r)}
              <button type="button" class="link" aria-pressed={namespace === r.record.namespace} onclick={() => (namespace = r.record.namespace)}>{r.record.namespace}</button>
            {/snippet}
          </SortTable>
        {/key}
      </section>
    {/if}

    {#if record}
      <section aria-labelledby="h-fn">
        <h2 id="h-fn">Funktionen von {record.namespace}</h2>
        <p class="meta">
          {fmtSource(record.source)} · <code>{record.path}</code>
          {#if record.day_count !== null}· {fmtInt(record.day_count)} Tage mit Tageswerten{/if}
          {#if Object.keys(record.info).length > 0}· {Object.entries(record.info).map(([k, v]) => `${k}=${v}`).join(' · ')}{/if}
        </p>
        {#key record.path}
          <SortTable caption="Funktionen von {record.namespace}" columns={fnColumns} rows={fnRows} rowKey={(f) => f.key} initial={{ id: 'calls', direction: 'descending' }} />
        {/key}
      </section>
    {/if}
  {/if}
</main>

<style>
  header,
  main {
    max-inline-size: 90rem;
    margin-inline: auto;
    padding-inline: 1rem;
  }
  header {
    padding-block: 1rem 0.5rem;
  }
  h1 {
    margin: 0;
    font-size: 1.5rem;
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  h2 {
    font-size: 1.15rem;
    margin-block: 1.5rem 0.5rem;
  }
  .lead,
  .hint,
  .note,
  .meta {
    color: var(--muted);
    max-inline-size: 70ch;
  }
  .actions {
    display: flex;
    gap: 1rem;
    align-items: center;
  }
  .primary {
    background: var(--accent);
    color: var(--accent-text);
    border: none;
    border-radius: 6px;
    padding: 0.5rem 1rem;
    font: inherit;
    cursor: pointer;
    min-block-size: 24px;
  }
  .primary:hover {
    background: var(--accent-hover);
  }
  .primary:focus-visible,
  .link:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .primary:disabled {
    opacity: 0.6;
    cursor: progress;
  }
  .link {
    all: unset;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
    overflow-wrap: anywhere;
  }
  .link[aria-pressed='true'] {
    font-weight: 600;
    text-decoration: none;
  }
  .muted {
    color: var(--muted);
    font-weight: normal;
  }
  .error {
    color: var(--bad);
  }
  .warn {
    color: var(--warn);
  }
  .skipped {
    margin-block: 0.5rem;
  }
</style>
