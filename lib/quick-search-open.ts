/**
 * BOUNDARY (module 7, Shell: opening quick search). The small part that is always loaded; the search itself is not here.
 * Inputs: a key press, and the page as it is. Outputs: `quickSearchShortcut` (what a key press means), `requestQuickSearch` (the menu's
 * button asks) and `onQuickSearchRequest` (components/quick-search.tsx, mounted once by the app's frame, listens).
 * Must not change: Ctrl+K / Cmd+K is left to a rich text field and to anything that has already used it, and never opens a second dialog on
 * top of an open one. It reads no records and imports nothing, so the frame stays light.
 */

const OPEN_EVENT = "quick-search-open";

/** Anything open that holds the keyboard: the shared dialogs and drawers, the premium (native) ones, and the tour. */
const OPEN_DIALOG = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[aria-modal="true"]',
  "dialog[open]",
].join(",");

export function dialogIsOpen(root: ParentNode = document): boolean {
  return root.querySelector(OPEN_DIALOG) !== null;
}

type Press = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "defaultPrevented" | "target">;

/**
 * "open": open quick search. "hold": the shortcut was pressed while a dialog is open; nothing happens, and the browser does not take the
 * person off to its address bar either. null: not ours (another key, a rich text field, or already used by something else).
 */
export function quickSearchShortcut(event: Press, dialogOpen: () => boolean = dialogIsOpen): "open" | "hold" | null {
  if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return null;
  const target = event.target as Element | null;
  if (target?.closest?.('[contenteditable]:not([contenteditable="false"])')) return null;
  return dialogOpen() ? "hold" : "open";
}

/** The Search button: opens quick search wherever the person is. */
export function requestQuickSearch(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function onQuickSearchRequest(open: () => void): () => void {
  window.addEventListener(OPEN_EVENT, open);
  return () => window.removeEventListener(OPEN_EVENT, open);
}
