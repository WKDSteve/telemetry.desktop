// The pairs of machine names the person put together, kept for the next visit of the page. Only the text of the field is
// kept. A browser that refuses its storage (a private window, a blocked file page) simply does not remember.

export const ALIASES_KEY = 'telemetry.aliases';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** `storage` is a function: in some browsers even reading `window.localStorage` throws. */
export function loadAliases(storage: () => Store): string {
  try {
    return storage().getItem(ALIASES_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveAliases(storage: () => Store, text: string): void {
  try {
    if (text.trim() === '') storage().removeItem(ALIASES_KEY);
    else storage().setItem(ALIASES_KEY, text);
  } catch {
    // not remembered: the field still works
  }
}
