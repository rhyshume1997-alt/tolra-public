"use client";

/**
 * BOUNDARY (module 7, Shell: quick search). Mounted once, by components/dashboard-shell.tsx, for every signed-in page.
 * Inputs: Ctrl+K / Cmd+K, and the menu's Search button (lib/quick-search-open). Outputs: the dialog, and the search inside it
 * (components/quick-search-palette.tsx), which is only downloaded the first time it is opened. Until it is in, a plain text box stands in for it.
 * Must not change: nothing is fetched until the person opens it; there is a text box with the focus in it from the first moment, so what is typed
 * is never lost, never presses Close and never reaches the page behind; the search starts from what was typed while it downloaded; closing gives
 * the focus back to where it was.
 */
import { type ComponentType, useCallback, useEffect, useRef, useState } from "react";

import { QuickSearchBox } from "@/components/quick-search-box";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { onQuickSearchRequest, quickSearchShortcut } from "@/lib/quick-search-open";

type Palette = ComponentType<{ onClose: () => void; startWith?: string }>;
const loadPalette = (): Promise<Palette> => import("@/components/quick-search-palette").then((module) => module.QuickSearchPalette);

/** Where the focus goes when what had it is gone (the drawer's button on a phone): the menu's Search button, or the button that opens the menu. */
const FOCUS_INSTEAD = '[data-testid="quick-search-button"], header [aria-label="Open menu"]';

function giveFocusBack(to: HTMLElement | null) {
  const instead = [...document.querySelectorAll<HTMLElement>(FOCUS_INSTEAD)];
  for (const element of [to, ...instead]) {
    if (!element?.isConnected || element === document.body) continue;
    element.focus(); // does nothing on a hidden one
    if (document.activeElement === element) return;
  }
}

export function QuickSearch({ load = loadPalette }: { load?: () => Promise<Palette> }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [Search, setSearch] = useState<Palette | null>(null);
  const [failed, setFailed] = useState(false);
  /** Typed since it was opened, before the search was there to take it. */
  const [typed, setTyped] = useState("");
  const cameFrom = useRef<HTMLElement | null>(null);

  const fetchPalette = useCallback(() => {
    setFailed(false);
    load().then((palette) => setSearch(() => palette), () => setFailed(true));
  }, [load]);

  useEffect(() => {
    const show = () => {
      cameFrom.current = document.activeElement as HTMLElement | null;
      setTyped("");
      setOpen(true);
    };
    const onKey = (event: KeyboardEvent) => {
      const meaning = quickSearchShortcut(event);
      if (!meaning) return;
      event.preventDefault();
      if (meaning === "open") show();
    };
    window.addEventListener("keydown", onKey);
    const stopListening = onQuickSearchRequest(show);
    return () => { window.removeEventListener("keydown", onKey); stopListening(); };
  }, []);

  useEffect(() => { if (open && !Search) fetchPalette(); }, [open, Search, fetchPalette]);

  const close = useCallback(() => setOpen(false), []);

  // Keep the shortcut live. Mount the dialog on first use and preserve its close/focus lifecycle.
  if (open === null) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Near the top of the screen, so a phone's keyboard never covers the box or the first results. */}
      <DialogContent
        data-testid="quick-search"
        className="top-4 max-w-xl translate-y-0 gap-3 p-4 sm:p-5"
        onCloseAutoFocus={(event) => { event.preventDefault(); giveFocusBack(cameFrom.current); }}
      >
        <div className="pr-10">
          <DialogTitle>Quick search</DialogTitle>
          <DialogDescription>Find a record by its number or name.</DialogDescription>
        </div>
        {Search ? <Search onClose={close} startWith={typed} /> : (
          <>
            <QuickSearchBox value={typed} onType={setTyped} />
            {failed ? (
              <div role="alert" className="space-y-3 text-sm text-ink">
                <p>Search could not be loaded. Check your connection and try again. If you are online, reload the page.</p>
                <Button type="button" variant="outline" onClick={fetchPalette}>Try again</Button>
              </div>
            ) : <p role="status" className="text-sm text-muted-foreground">Loading search...</p>}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
