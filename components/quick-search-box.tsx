"use client";

/**
 * BOUNDARY (module 7, Shell: the text box of quick search). One box for both of its places, so it looks the same and stays put when the second
 * takes over: the dialog while the search is still downloading (components/quick-search.tsx), then the search (components/quick-search-palette.tsx).
 * Inputs: the text, and what the place adds (the list it controls, the keys). Outputs: what is typed.
 * Must not change: it takes the focus when it appears, with the caret after any text already typed; it is part of every page, so it stays light
 * and never imports lib/quick-search.
 */
import { type ComponentProps, useLayoutEffect, useRef } from "react";
import { Search } from "lucide-react";

import { MAX_QUERY } from "@/lib/global-search";

export function QuickSearchBox({ value, onType, ...rest }: { value: string; onType: (typed: string) => void } & Omit<ComponentProps<"input">, "value" | "onChange" | "ref">) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const box = input.current;
    box?.setSelectionRange(box.value.length, box.value.length);
  }, []);
  return (
    <div className="relative">
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} />
      <input
        ref={input}
        autoFocus
        type="text"
        inputMode="search"
        enterKeyHint="go"
        aria-label="Quick search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={MAX_QUERY}
        placeholder="Search"
        {...rest}
        value={value}
        onChange={(event) => onType(event.target.value)}
        data-testid="quick-search-input"
        className="h-11 w-full rounded-lg border border-input bg-surface pl-9 pr-3 text-base text-ink outline-none placeholder:text-muted-foreground focus-visible:border-brand-accent focus-visible:ring-3 focus-visible:ring-brand-accent/15"
      />
    </div>
  );
}
