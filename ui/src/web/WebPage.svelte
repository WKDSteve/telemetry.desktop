<!--
  The page of both variants: see the exports of a folder by machine, one export's namespaces, one namespace's functions.
  The web variant picks the folder (`choose`, `read`); the page of the hub is given `hub`, which follows the archive the
  hub reads and hands every new state over. Everything is computed here from the files read (lib/telemetry).
-->
<script lang="ts">
  import { commitsByNamespace, groupRecords, type ExportGroup } from '../lib/telemetry/archive';
  import { loadAliases, saveAliases } from './aliases';
  import { compareRecords, inOrder, parseAliases, sideBySide, sumMachines, type DiffKind, type DiffNote, type DiffRow, type SideBySide } from '../lib/telemetry/compare';
  import { byCalls, neverCalled, summarize, type NamespaceSummary } from '../lib/telemetry/metrics';
  import type { FnRow, NamespaceRecord } from '../lib/telemetry/types';
  import type { HubFeed, HubFolder, HubRead } from '../hub/feed';
  import type { FolderRead, Pick } from './folder';
  import type { RecentList, RecentView } from './recent';
  import { count, DASH, fmtBucket, fmtCommit, fmtHost, fmtInt, fmtKnown, fmtMs, fmtPct, fmtSigned, fmtSource, fmtTime, fmtRate } from './format';
  import SortTable from './SortTable.svelte';
  import type { Column } from './table';
  // The mark of the page, from assets/icons of this repository (rule APP-11); a data: URL in the single file.
  import logo from '../../../assets/icons/telemetry-web/telemetry-web-small.svg?url';

  interface Props {
    /** The web variant: the folder the person picks. */
    choose?: () => Promise<Pick>;
    read?: (folder: Pick & { kind: 'picked' }) => Promise<FolderRead>;
    /** The folders read before (Chrome, Edge); none where the browser cannot keep a folder. */
    recent?: RecentList;
    /** The page of the hub: the archive it reads, followed. */
    hub?: HubFeed;
    /** The mark in the title: the icon of the variant (the web one by default). */
    mark?: string;
    build: string | null;
  }

  let { choose, read, recent, hub, mark = logo, build }: Props = $props();

  /** What the hub said last; `null` in the web variant and before its first answer. */
  let hubState = $state<HubRead | null>(null);

  let loaded = $state<FolderRead | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let exportDir = $state<string | null>(null);
  let namespace = $state<string | null>(null);

  /** Machines under two names, as the person put them together; remembered for the next visit. */
  let aliasText = $state(loadAliases(() => window.localStorage));
  const aliasParse = $derived(parseAliases(aliasText));

  function setAliases(text: string) {
    aliasText = text;
    saveAliases(() => window.localStorage, text);
    // An export keeps its folder, so what is open stays open; only its machine may be called otherwise.
  }

  const machines = $derived(loaded ? groupRecords(loaded.records, aliasParse.aliases) : []);
  const exports = $derived(machines.flatMap((m) => m.exports));
  const commits = $derived(commitsByNamespace(machines));
  const current = $derived(exports.find((e) => e.dir === exportDir) ?? null);
  const record = $derived(current?.records.find((r) => r.namespace === namespace) ?? null);

  /** A new state of the folder: the export and the namespace that are open stay open while they are still there. */
  /** Set while another folder of the hub is opened: archives are often all called the same, so the same path in the
      next one is not the same export. */
  let switched = false;

  function show(next: FolderRead) {
    const groups = groupRecords(next.records, aliasParse.aliases).flatMap((m) => m.exports);
    const kept = switched ? undefined : groups.find((g) => g.dir === exportDir);
    switched = false;
    loaded = next;
    if (!kept) {
      exportDir = groups.length > 0 ? groups[groups.length - 1]!.dir : null;
      namespace = null;
    } else if (!kept.records.some((r) => r.namespace === namespace)) {
      namespace = null;
    }
  }

  $effect(() => {
    if (!hub) return;
    return hub.start(
      (next) => {
        hubState = next;
        error = null;
        if (next.state === 'ready') show(next.read);
        else loaded = null;
        if (next.state !== 'no_session') void refreshFolders();
        else hubFolders = [];
      },
      (message) => (error = message),
    );
  });

  /** The folders of the hub; the list is shown once there is one to switch to. */
  let hubFolders = $state<HubFolder[]>([]);
  let hubFoldersTitle = $state<HTMLHeadingElement | null>(null);
  const switchable = $derived(hubFolders.some((f) => !f.current));

  async function refreshFolders() {
    try {
      hubFolders = (await hub?.folders()) ?? [];
    } catch {
      // the list is a convenience: a hub that cannot tell it (an older one) still shows its archive
      hubFolders = [];
    }
  }

  async function changeFolder(change: () => Promise<void> | undefined) {
    busy = true;
    error = null;
    try {
      await change();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
    await refreshFolders();
  }

  async function openFolder(id: string) {
    // Before the call: the hub announces the new archive before it answers.
    switched = true;
    await changeFolder(() => hub?.open(id));
    if (error !== null) switched = false;
  }

  async function forgetFolder(id: string) {
    await changeFolder(() => hub?.forget(id));
    // The button that had the focus is gone with its row.
    hubFoldersTitle?.focus();
  }

  const folderLabel = (f: HubFolder) => (f.parent ? `${f.parent}/${f.name}` : f.name);

  async function pick() {
    if (!choose || !read) return;
    error = null;
    await load(await choose());
  }

  /** Reads what was picked or chosen from the list; a folder read moves to the top of the list. */
  async function load(picked: Pick) {
    if (!read) return;
    if (picked.kind === 'cancelled') return;
    if (picked.kind === 'failed') {
      error = picked.message;
      await refreshRecent();
      return;
    }
    busy = true;
    try {
      exportDir = null;
      show(await read(picked));
      await recent?.remember(picked.folder);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
    await refreshRecent();
  }

  let recentItems = $state<RecentView[]>([]);

  async function refreshRecent() {
    if (!recent) return;
    try {
      recentItems = await recent.list();
    } catch {
      recentItems = [];
    }
  }

  $effect(() => {
    if (recent) void refreshRecent();
  });

  /** From the click: the browser's question for the permission needs it, so nothing comes before `open`. */
  async function openRecent(id: string) {
    if (!recent) return;
    error = null;
    await load(await recent.open(id));
  }

  async function forgetRecent(id: string) {
    await recent?.forget(id);
    await refreshRecent();
  }

  async function clearRecent() {
    await recent?.clear();
    await refreshRecent();
  }

  const ACCESS_NOTE: Record<RecentView['access'], string> = {
    granted: '',
    prompt: 'fragt nach Freigabe',
    denied: 'nicht freigegeben',
    gone: 'nicht mehr da',
  };

  /** The day a folder was read last, from ms. */
  const usedOn = (ms: number) => (ms > 0 ? fmtTime(ms / 1000) : DASH);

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
    { id: 'host', label: 'Rechner', type: 'text', value: (r) => r.group.host, show: (r) => fmtHost(r.group.host), title: (r) => (r.group.host_from === 'path' ? 'aus dem Ordner darüber' : r.group.host_from === 'file' ? 'aus den Dateien (host)' : r.group.host_from === 'alias' ? 'zugeordnet (Gleiche Rechner unter zwei Namen)' : undefined) },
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
    { id: 'wrapped', label: 'Gewrappt', type: 'number', value: (r) => r.record.wrapped, show: (r) => fmtInt(r.record.wrapped), title: () => 'Aus dem Markdown-Kopf oder aus wrapped eines Exports' },
    { id: 'never', label: 'Nie aufgerufen', type: 'number', value: (r) => r.s.never_called, show: (r) => fmtKnown(r.s.never_called, fmtInt), title: (r) => (r.s.never_called === null ? 'Nur ein Export aus einer Sitzung, in der das Plugin lief, nennt die gewrappten Funktionen' : undefined), mark: (r) => (r.s.never_called === null ? 'muted' : undefined) },
    { id: 'start', label: 'Start', type: 'number', value: (r) => r.s.startup_ms, show: (r) => fmtKnown(r.s.startup_ms, fmtMs), title: (r) => (r.record.startup ? r.record.startup.map((e) => `${e.root}: ${fmtMs(e.self_ms)}`).join(', ') : 'Nur mit telemetry.startup.autostart() in der Sitzung des Exports'), mark: (r) => (r.s.startup_ms === null ? 'muted' : undefined) },
    { id: 'perms', label: 'Aufrufe je ms Start', type: 'number', value: (r) => r.s.calls_per_ms, show: (r) => fmtKnown(r.s.calls_per_ms, fmtRate), mark: (r) => (r.s.calls_per_ms === null ? 'muted' : undefined) },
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
  const never = $derived(record ? neverCalled(record) : null);

  // --- Two states of the namespace against each other ---------------------------------------------------------------

  interface Candidate {
    record: NamespaceRecord;
    group: ExportGroup;
  }
  /** Every other file of the open namespace, in any export of any machine. */
  const candidates = $derived(
    record
      ? exports.flatMap((group) => group.records.filter((r) => r.namespace === record.namespace && r.path !== record.path).map((r) => ({ record: r, group }) satisfies Candidate))
      : [],
  );
  let compareWith = $state<string>('');
  const other = $derived(candidates.find((c) => c.record.path === compareWith) ?? null);
  /** When a file was written; a Markdown export names no time, so the day of its export folder stands in. */
  const writtenAt = (r: NamespaceRecord): number | null => r.written_at ?? exports.find((e) => e.records.includes(r))?.at ?? null;
  const pair = $derived(record && other ? inOrder(record, other.record, writtenAt) : null);
  const comparison = $derived(pair ? compareRecords(pair[0], pair[1]) : null);

  function candidateLabel(c: Candidate): string {
    return `${fmtHost(c.group.host)} · ${c.group.name} · ${atText(c.group)} · ${fmtSource(c.record.source)}`;
  }

  /** A side of the pair as the page names it: machine, export, source. */
  function sideLabel(r: NamespaceRecord): string {
    const g = exports.find((e) => e.records.includes(r));
    return g ? `${fmtHost(g.host)} · ${g.name} (${fmtSource(r.source)})` : r.path;
  }

  function noteText(n: DiffNote): string {
    switch (n.kind) {
      case 'started-differs':
        return `Zwei Sammlungen: A sammelt seit ${fmtTime(n.a, true)}, B seit ${fmtTime(n.b, true)}. Die Differenz ist kein Zeitraum, sondern der Vergleich zweier Sammlungen.`;
      case 'started-unknown':
        return 'Der Beginn der Sammlung fehlt in A oder B: ob die Differenz ein Zeitraum ist, lässt sich nicht sagen.';
      case 'code-changed':
        return `Der Code-Stand hat sich geändert: A auf ${fmtCommit(n.a)}, B auf ${fmtCommit(n.b)}.`;
      case 'code-unknown':
        return 'Der Code-Stand fehlt in A oder B (info.commit): ob sich der Code dazwischen geändert hat, ist unbekannt.';
      case 'counts-fell':
        return `${count(n.functions, 'Funktion hat', 'Funktionen haben')} in B weniger Aufrufe als in A: dazwischen wurde zurückgesetzt, oder es sind zwei Sammlungen.`;
      case 'markdown':
        return 'Markdown ist dabei: kein Mittel im Zeitraum (Markdown rundet das Mittel), der Beginn nur auf die Minute.';
    }
  }

  const KIND: Record<DiffKind, { label: string; order: number }> = {
    new: { label: 'neu', order: 0 },
    changed: { label: 'geändert', order: 1 },
    cold: { label: 'kalt', order: 2 },
  };

  const diffColumns: Column<DiffRow>[] = [
    { id: 'key', label: 'Funktion', type: 'text', value: (d) => d.key },
    { id: 'kind', label: 'Art', type: 'number', value: (d) => KIND[d.kind].order, show: (d) => KIND[d.kind].label, title: (d) => (d.kind === 'cold' ? 'Vor A aufgerufen, seitdem nicht mehr' : d.kind === 'new' ? 'In A ohne Aufruf' : undefined) },
    { id: 'a', label: 'A', type: 'number', value: (d) => d.a, show: (d) => fmtInt(d.a) },
    { id: 'b', label: 'B', type: 'number', value: (d) => d.b, show: (d) => fmtInt(d.b) },
    { id: 'delta', label: 'Δ', type: 'number', value: (d) => d.delta, show: (d) => fmtSigned(d.delta), mark: (d) => (d.delta < 0 ? 'warn' : undefined) },
    { id: 'pct', label: 'Δ %', type: 'number', value: (d) => d.delta_pct, show: (d) => fmtPct(d.delta_pct) },
    { id: 'pmean', label: 'Ø im Zeitraum', type: 'number', value: (d) => d.period_mean_ms, show: (d) => fmtMs(d.period_mean_ms), title: (d) => (d.period_timed ? `${fmtInt(d.period_timed)} gemessene Aufrufe zwischen A und B` : undefined) },
  ];

  // --- The namespace on every machine -------------------------------------------------------------------------------

  const sides = $derived(record ? sideBySide(machines, record.namespace, aliasParse.aliases) : null);
  /** The namespace and each function added up over the machines (newest export of each, aliases as one). */
  const total = $derived(sides ? sumMachines(sides) : null);
  const totalByKey = $derived(new Map((total?.rows ?? []).map((r) => [r.key, r])));
  type SideRow = SideBySide['rows'][number];
  const sideColumns = $derived<Column<SideRow>[]>([
    { id: 'key', label: 'Funktion', type: 'text', value: (r) => r.key },
    { id: 'sum-calls', label: 'Σ Aufrufe', type: 'number', value: (r) => totalByKey.get(r.key)?.calls ?? null, show: (r) => fmtInt(totalByKey.get(r.key)?.calls), title: () => 'Aufrufe aller Rechner, je Rechner der neueste Export' },
    { id: 'sum-mean', label: 'Σ Ø', type: 'number', value: (r) => totalByKey.get(r.key)?.mean_ms ?? null, show: (r) => fmtMs(totalByKey.get(r.key)?.mean_ms), title: (r) => { const t = totalByKey.get(r.key); const left = t?.unweighted ? ` (${count(t.unweighted, 'Rechner', 'Rechner')} ohne Zahl der gemessenen Aufrufe, etwa Markdown, nicht eingerechnet)` : ''; return (t?.timed ? `Mittel über ${fmtInt(t.timed)} gemessene Aufrufe, nach gemessenen Aufrufen gewichtet` : 'Kein Rechner nennt die Zahl der gemessenen Aufrufe') + left; } },
    { id: 'sum-machines', label: 'Rechner', type: 'number', value: (r) => totalByKey.get(r.key)?.machines ?? null, show: (r) => `${fmtInt(totalByKey.get(r.key)?.machines)} von ${fmtInt(total?.machines)}`, title: () => 'Auf wie vielen Rechnern die Funktion vorkommt' },
    ...(sides?.machines ?? []).flatMap((m, i): Column<SideRow>[] => [
      { id: `calls-${i}`, label: `Aufrufe ${fmtHost(m.host)}`, type: 'number', value: (r) => r.cells[i]?.calls ?? null, show: (r) => fmtInt(r.cells[i]?.calls) },
      { id: `mean-${i}`, label: `Ø ${fmtHost(m.host)}`, type: 'number', value: (r) => r.cells[i]?.mean_ms ?? null, show: (r) => fmtMs(r.cells[i]?.mean_ms) },
    ]),
  ]);
</script>

<header>
  <h1 translate="no"><img src={mark} alt="" width="28" height="28" />telemetry</h1>
  <p class="lead">Laufzeit-Telemetrie von runtime-analysis.nvim: Rechner, Exporte und Code-Stände nebeneinander.</p>
  <div class="actions">
    {#if !hub}<button type="button" class="primary" onclick={pick} disabled={busy}>{busy ? 'Lese …' : 'Ordner wählen'}</button>{/if}
    {#if hub}<span class="muted">Archiv des Hubs, aktualisiert sich selbst</span>{/if}
    {#if build}<span class="muted">Build {build}</span>{/if}
  </div>
  {#if !hub && recentItems.length > 0}
    <section class="recent" aria-labelledby="recent-title">
      <h2 id="recent-title">Zuletzt benutzt</h2>
      <ul>
        {#each recentItems as item (item.id)}
          <li>
            <button type="button" onclick={() => void openRecent(item.id)} disabled={busy || item.access === 'gone'}>
              <span class="name" translate="no">{item.name}</span>
              <span class="muted">{usedOn(item.lastUsed)}</span>
            </button>
            {#if ACCESS_NOTE[item.access]}<span class="muted">{ACCESS_NOTE[item.access]}</span>{/if}
            <button type="button" class="forget" aria-label={`${item.name} aus der Liste entfernen`} onclick={() => void forgetRecent(item.id)}>Entfernen</button>
          </li>
        {/each}
      </ul>
      <button type="button" class="clear" onclick={() => void clearRecent()}>Liste leeren</button>
    </section>
  {/if}
  {#if hub && switchable}
    <section class="recent" aria-labelledby="hub-folders-title">
      <h2 id="hub-folders-title" tabindex="-1" bind:this={hubFoldersTitle}>Zuletzt benutzt</h2>
      <ul>
        {#each hubFolders as item (item.id)}
          <li>
            <button type="button" onclick={() => void openFolder(item.id)} disabled={busy || item.current || !item.there}>
              <span class="name" translate="no">{folderLabel(item)}</span>
            </button>
            {#if item.current}<span class="muted">wird gelesen</span>{/if}
            {#if !item.there}<span class="muted">nicht mehr da</span>{/if}
            {#if !item.current}
              <button type="button" class="forget" aria-label={`${folderLabel(item)} aus der Liste entfernen`} disabled={busy} onclick={() => void forgetFolder(item.id)}>Entfernen</button>
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</header>

<main>
  {#if !loaded && hub}
    {#if hubState === null}
      <p class="hint">Verbinde mit dem Hub …</p>
    {:else if hubState.state === 'no_session'}
      <p class="warn" role="alert" data-testid="hub-state">
        Nicht verbunden. Im Terminal gibt <code>telemetry-desktop open</code> einen Link mit Anmeldung; der Hub-Desktop öffnet
        die Seite ebenso.
      </p>
    {:else if hubState.state === 'no_archive'}
      <p class="hint" data-testid="hub-state">
        Kein Archiv eingestellt. Im Terminal <code>telemetry-desktop archive &lt;Ordner&gt;</code> nennt den Ordner der
        Telemetrie-Exporte (etwa <code>_Telemetry</code> des tasks-vault), danach <code>telemetry-desktop restart</code>.
      </p>
    {:else if hubState.state === 'missing'}
      <p class="warn" data-testid="hub-state">
        Der Ordner <code>{hubState.folder ?? 'des Archivs'}</code> ist nicht da. Sobald er angelegt ist, liest der Hub ihn
        von selbst.
      </p>
    {/if}
  {:else if !loaded}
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
        <div class="field">
          <label for="aliases">Gleiche Rechner unter zwei Namen</label>
          <input
            id="aliases"
            name="aliases"
            type="text"
            value={aliasText}
            onchange={(e) => setAliases(e.currentTarget.value)}
            aria-describedby="aliases-help"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            enterkeyhint="done"
          />
          <span id="aliases-help" class="meta">Je Paar <code>alt = neu</code>, durch Komma getrennt, etwa <code>PC = DESKTOP-1</code>; gezeigt wird der Name rechts. Gilt für die ganze Seite und wird gemerkt.</span>
        </div>
        {#if aliasParse.bad.length > 0}
          <p class="warn" role="status">Kein Paar <code>alt = neu</code>, nicht verwendet: {aliasParse.bad.join(', ')}</p>
        {/if}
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

        {#if never === null}
          <p class="hint" data-testid="never">Nie aufgerufene Funktionen: unbekannt. Die Quelle nennt die gewrappten Funktionen nicht (nur ein Export aus einer Sitzung, in der das Plugin lief).</p>
        {:else if never.length === 0}
          <p class="hint" data-testid="never">Jede der {fmtInt(record.wrapped)} gewrappten Funktionen wurde aufgerufen.</p>
        {:else}
          {#key record.path}
            <details class="never" data-testid="never">
              <summary>{fmtInt(never.length)} von {fmtInt(record.wrapped)} gewrappten Funktionen nie aufgerufen</summary>
              <ul>
                {#each never as key (key)}<li><code>{key}</code></li>{/each}
              </ul>
            </details>
          {/key}
        {/if}
      </section>

      <section aria-labelledby="h-cmp">
        <h2 id="h-cmp">Vergleich zweier Stände von {record.namespace}</h2>
        {#if candidates.length === 0}
          <p class="hint">Keine zweite Datei dieses Namespace im Ordner.</p>
        {:else}
          <div class="field">
            <label for="cmp-with">Vergleichen mit</label>
            <select id="cmp-with" name="compare-with" bind:value={compareWith}>
              <option value="">(keiner)</option>
              {#each candidates as c (c.record.path)}<option value={c.record.path}>{candidateLabel(c)}</option>{/each}
            </select>
          </div>
          {#if comparison && pair}
            <p class="meta" role="status" data-testid="cmp-summary">
              A: {sideLabel(pair[0])}, B: {sideLabel(pair[1])}. {fmtInt(comparison.total_a)} → {fmtInt(comparison.total_b)} Aufrufe;
              {fmtInt(comparison.counts.new)} neu, {fmtInt(comparison.counts.changed)} geändert, {fmtInt(comparison.counts.cold)} kalt.
            </p>
            {#if comparison.notes.length > 0}
              <ul class="notes" data-testid="cmp-notes">
                {#each comparison.notes as n (n.kind)}<li class:warn={n.kind !== 'markdown'}>{noteText(n)}</li>{/each}
              </ul>
            {/if}
            {#key `${pair[0].path}|${pair[1].path}`}
              <SortTable caption="Differenz von {record.namespace}, A → B" columns={diffColumns} rows={comparison.rows} rowKey={(d) => d.key} initial={{ id: 'kind', direction: 'ascending' }} />
            {/key}
          {/if}
        {/if}
      </section>

      <section aria-labelledby="h-side">
        <h2 id="h-side">{record.namespace} auf allen Rechnern</h2>
        {#if sides && sides.machines.length > 0}
          <p class="meta" data-testid="side-machines">
            Je Rechner der neueste Export: {sides.machines.map((m) => `${fmtHost(m.host)} (${m.export.name}, ${fmtSource(m.record.source)})`).join(' · ')}
          </p>
          {#if total}
            <dl class="sum" data-testid="side-sum" aria-label="{record.namespace} summiert über alle Rechner">
              <div><dt>Rechner</dt><dd>{fmtInt(total.machines)}</dd></div>
              <div><dt>Aufrufe</dt><dd>{fmtInt(total.calls)}</dd></div>
              <div><dt>Fehler</dt><dd>{fmtInt(total.errors)}</dd></div>
              <div><dt>Funktionen</dt><dd>{fmtInt(total.functions)}</dd></div>
              <div><dt>Nie aufgerufen</dt><dd>{fmtKnown(total.never_called, fmtInt)}{#if total.never_called !== null && total.never_machines < total.machines} <span class="muted">(von {fmtInt(total.never_machines)} Rechnern)</span>{/if}</dd></div>
              <div><dt>Start</dt><dd>{fmtKnown(total.startup_ms, fmtMs)}{#if total.startup_ms !== null && total.startup_machines < total.machines} <span class="muted">(von {fmtInt(total.startup_machines)} Rechnern)</span>{/if}</dd></div>
              <div><dt>Aufrufe je ms Start</dt><dd>{fmtKnown(total.calls_per_ms, fmtRate)}</dd></div>
            </dl>
            <p class="meta">Summe: je Rechner zählt nur der neueste Export; das Mittel ist nach gemessenen Aufrufen gewichtet. „unbekannt“ heißt: kein Export nennt es, nie 0.</p>
          {/if}
          {#key sideColumns.map((c) => c.label).join('|')}
            <SortTable caption="{record.namespace} je Rechner" columns={sideColumns} rows={sides.rows} rowKey={(r) => r.key} initial={{ id: 'calls-0', direction: 'descending' }} />
          {/key}
        {/if}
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
  .recent {
    margin-block-start: 0.75rem;
  }
  .recent h2 {
    font-size: 1rem;
    margin-block: 0 0.4rem;
  }
  .recent ul {
    list-style: none;
    margin: 0 0 0.5rem;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
  }
  .recent li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }
  .recent .name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .recent .forget,
  .recent .clear {
    font-size: 0.85em;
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
  .skipped,
  .sum {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1.5rem;
    margin-block: 0.5rem;
  }
  .sum div {
    display: grid;
  }
  .sum dt {
    color: var(--muted);
    font-size: 0.85em;
  }
  .sum dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }
  .never {
    margin-block: 0.5rem;
  }
  .never ul {
    columns: 22rem;
    padding-inline-start: 1.25rem;
    overflow-wrap: anywhere;
  }
  .field {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.25rem;
    margin-block: 0.5rem 1rem;
    max-inline-size: 70ch;
  }
  .field select,
  .field input {
    font: inherit;
    font-size: max(1rem, 1em);
    min-block-size: 2.5rem;
    padding-inline: 0.5rem;
    max-inline-size: 100%;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--muted);
    border-radius: 6px;
  }
  .field input {
    inline-size: 40ch;
  }
  .field select:focus-visible,
  .field input:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .notes {
    max-inline-size: 70ch;
    padding-inline-start: 1.25rem;
  }
</style>
