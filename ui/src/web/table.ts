// The columns of a SortTable.

export interface Column<R> {
  id: string;
  label: string;
  type: 'number' | 'text';
  /** The value sorted by; null sorts last either way. */
  value: (row: R) => number | string | null;
  /** The text shown; the value as text when absent. */
  show?: (row: R) => string;
  title?: (row: R) => string | undefined;
  /** A class for the cell, e.g. a marker. */
  mark?: (row: R) => string | undefined;
}
