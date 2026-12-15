<!--
  A sortable data table (modern-web-guidance "sortable-table", "responsive-table"): a button in each sortable column
  header, aria-sort on the sorted header only, numbers compared as numbers and text with Intl.Collator, one status
  message per sort and no aria-live on the table. The rows are keyed, so a sort moves the existing rows instead of
  building new ones. The header buttons use click: invoker commands are only newly available, and click is the
  fallback the guide names.
-->
<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import type { Column } from './table';


  interface Props {
    caption: string;
    columns: Column<T>[];
    rows: T[];
    rowKey: (row: T) => string;
    /** The column sorted at the start and its direction. */
    initial?: { id: string; direction: 'ascending' | 'descending' };
    /** The first cell of a row, when it should be more than text (a button that opens the row). */
    first?: Snippet<[T]>;
    selected?: string | null;
  }

  let { caption, columns, rows, rowKey, initial, first, selected = null }: Props = $props();

  const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
  const id = `t-${Math.random().toString(36).slice(2, 9)}`;

  // The sort state starts from `initial` and is the table's own after that.
  // svelte-ignore state_referenced_locally
  let sortId = $state(initial?.id ?? columns[0]?.id ?? '');
  // svelte-ignore state_referenced_locally
  let direction = $state<'ascending' | 'descending'>(initial?.direction ?? 'descending');
  let status = $state('');

  const sorted = $derived.by(() => {
    const col = columns.find((c) => c.id === sortId);
    if (!col) return rows;
    const factor = direction === 'ascending' ? 1 : -1;
    const keyed = rows.map((row) => ({ row, v: col.value(row) }));
    keyed.sort((a, b) => {
      if (a.v === null && b.v === null) return 0;
      if (a.v === null) return 1;
      if (b.v === null) return -1;
      const cmp = col.type === 'number' ? (a.v as number) - (b.v as number) : collator.compare(String(a.v), String(b.v));
      return factor * cmp;
    });
    return keyed.map((k) => k.row);
  });

  function sortBy(col: Column<T>) {
    direction = sortId === col.id && direction === 'ascending' ? 'descending' : 'ascending';
    sortId = col.id;
    status = `Sortiert nach ${col.label}, ${direction === 'ascending' ? 'aufsteigend' : 'absteigend'}, ${rows.length} Zeilen`;
  }

  function text(col: Column<T>, row: T): string {
    if (col.show) return col.show(row);
    const v = col.value(row);
    return v === null ? '—' : String(v);
  }
</script>

<!-- The scroll region must be reachable by keyboard to scroll (modern-web-guidance responsive-table). -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="wrap" role="region" aria-labelledby="{id}-cap" tabindex="0">
  <table>
    <caption id="{id}-cap">{caption}</caption>
    <thead>
      <tr>
        {#each columns as col (col.id)}
          <th scope="col" class:num={col.type === 'number'} aria-sort={sortId === col.id ? direction : undefined}>
            <button type="button" onclick={() => sortBy(col)}>
              {col.label}<span class="dir" aria-hidden="true"></span>
            </button>
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each sorted as row (rowKey(row))}
        <tr class:selected={selected !== null && selected === rowKey(row)}>
          {#each columns as col, i (col.id)}
            {#if i === 0}
              <th scope="row" class={col.mark?.(row)} title={col.title?.(row)}>
                {#if first}{@render first(row)}{:else}{text(col, row)}{/if}
              </th>
            {:else}
              <td class:num={col.type === 'number'} class={col.mark?.(row)} title={col.title?.(row)}>{text(col, row)}</td>
            {/if}
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
</div>
<p class="sr-only" role="status">{status}</p>

<style>
  .wrap {
    overflow: auto;
    max-inline-size: 100%;
    max-block-size: min(70vh, 900px);
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
  }
  .wrap:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  table {
    border-collapse: separate;
    border-spacing: 0;
    inline-size: 100%;
    min-inline-size: 40rem;
    font-variant-numeric: tabular-nums;
  }
  caption {
    text-align: start;
    padding: 0.5rem 0.75rem;
    font-weight: 600;
  }
  thead th {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    background: var(--surface-2);
    text-align: start;
    font-weight: 600;
    padding: 0;
    border-block-end: 1px solid var(--line);
    white-space: nowrap;
  }
  thead th.num {
    text-align: end;
  }
  thead button {
    all: unset;
    box-sizing: border-box;
    display: block;
    inline-size: 100%;
    min-block-size: 24px;
    padding: 0.4rem 0.75rem;
    cursor: pointer;
    text-align: inherit;
  }
  thead button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .dir::after {
    content: '';
    display: inline-block;
    inline-size: 1em;
  }
  th[aria-sort='ascending'] .dir::after {
    content: ' ▲';
  }
  th[aria-sort='descending'] .dir::after {
    content: ' ▼';
  }
  tbody th,
  td {
    padding: 0.3rem 0.75rem;
    border-block-end: 1px solid var(--line);
    text-align: start;
    font-weight: normal;
    vertical-align: top;
  }
  tbody th {
    position: sticky;
    inset-inline-start: 0;
    background: var(--surface);
    max-inline-size: 28rem;
    overflow-wrap: anywhere;
  }
  td.num {
    text-align: end;
    white-space: nowrap;
  }
  tr.selected th,
  tr.selected td {
    background: var(--accent-soft);
  }
  .wrap :global(.warn) {
    color: var(--warn);
    font-weight: 600;
  }
  .wrap :global(.bad) {
    color: var(--bad);
    font-weight: 600;
  }
  .wrap :global(.muted) {
    color: var(--muted);
  }
  .sr-only {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
