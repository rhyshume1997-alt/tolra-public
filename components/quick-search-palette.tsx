"use client";

/**
 * BOUNDARY (module 7, Shell: the search inside the quick search dialog). Downloaded only when quick search is opened (components/quick-search.tsx).
 * Inputs: what is typed (`startWith`: what already was, while this downloaded), the signed-in person, their company and view (lib/use-user), the pages that open for them (lib/use-destinations).
 * Outputs: a search box with a list of results (lib/quick-search); choosing one goes to the record, or to its page when the page can't open one
 * record, and the top bar names that page at once (lib/nav-pending). Already on that page: the box stays open and says to look for it in the list there.
 * Must not change: nothing is asked for until the company's menu settings are known (they decide the categories); an answer to an earlier search is
 * never shown; the focus stays in the box while the arrows move through the list; no amount is ever shown.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { QuickSearchBox } from "@/components/quick-search-box";
import { startNavigation } from "@/lib/nav-pending";
import { useOrgSettings } from "@/lib/org-settings";
import {
  MIN_QUERY, QUICK_SEARCH_DEBOUNCE_MS, RESULTS_PER_CATEGORY, normaliseQuery, openCategories, runQuickSearch,
  type QuickAnswer, type QuickClient, type QuickResult,
} from "@/lib/quick-search";
import { supabase } from "@/lib/supabase";
import { useCanOpen } from "@/lib/use-destinations";
import { useUser } from "@/lib/use-user";
import { cn } from "@/lib/utils";

const inWords = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "");

export function QuickSearchPalette({ onClose, startWith = "" }: { onClose: () => void; startWith?: string }) {
  const router = useRouter();
  const { profile } = useUser();
  const organizationId = profile?.organization_id ?? null;
  const { loaded } = useOrgSettings();
  const canOpen = useCanOpen();
  const categories = useMemo(() => (loaded ? openCategories(canOpen) : []), [canOpen, loaded]);
  const [typed, setTyped] = useState(startWith);
  const term = normaliseQuery(typed);
  const longEnough = term.length >= MIN_QUERY;
  /** The answer, with the search it belongs to: one that belongs to another search is as good as none. */
  const [found, setFound] = useState<{ search: string; answer: QuickAnswer } | null>(null);
  const [active, setActive] = useState(0);
  /** Said in place of the count of results, for the search it belongs to: the page of the one chosen is already open. */
  const [hint, setHint] = useState<{ search: string; text: string } | null>(null);
  const ids = useId();
  const list = useRef<HTMLDivElement>(null);
  // Everything the reads depend on, so a change of person, view or company while it is open is a new search as well.
  const search = JSON.stringify([organizationId, categories.map((category) => category.key), term]);

  useEffect(() => {
    setActive(0);
    setFound(null);
    setHint(null);
    if (!longEnough || !loaded) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const answer = supabase
        ? await runQuickSearch(supabase as unknown as QuickClient, organizationId, term, categories, controller.signal)
        : { groups: [], failed: [], allFailed: true };
      if (!controller.signal.aborted) setFound({ search, answer });
    }, QUICK_SEARCH_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
    // `search` stands for the company, the categories and the words.
  }, [search, longEnough, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const answer = found?.search === search ? found.answer : null;
  const results = answer?.groups.flatMap((group) => group.results.map((result) => ({ page: group.label, result }))) ?? [];
  const optionId = (index: number) => `${ids}-option-${index}`;

  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [active]);

  /** The pages read the record out of their address once, when they open: on the page that is already open, it is opened afresh. */
  function go({ href, opensList, title }: QuickResult, page: string) {
    const alreadyThere = href.split("?")[0] === window.location.pathname;
    if (alreadyThere && opensList) {
      setHint({ search, text: `You're already on the ${page} page. Look for ${title} in the list.` });
      return;
    }
    onClose();
    if (alreadyThere) {
      window.location.assign(href);
      return;
    }
    startNavigation(href);
    router.push(href);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === "ArrowDown") setActive((active + 1) % results.length);
    else if (event.key === "ArrowUp") setActive((active - 1 + results.length) % results.length);
    else if (event.key === "Enter") go(results[active].result, results[active].page);
    else return;
    event.preventDefault();
  }

  const alreadyOpen = hint?.search === search ? hint.text : null;
  const status = alreadyOpen ?? (!longEnough ? `Type at least ${MIN_QUERY} characters.`
    : !answer ? "Searching..."
      : answer.allFailed ? ""
        : results.length ? `${results.length} ${results.length === 1 ? "result" : "results"}`
          : `No matches for \u201c${term}\u201d.`);
  let index = -1;

  return (
    <>
      <QuickSearchBox
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={results.length > 0}
        aria-controls={`${ids}-list`}
        aria-activedescendant={results.length ? optionId(active) : undefined}
        aria-describedby={`${ids}-status`}
        placeholder={categories.length ? "Number, customer or name" : "Search"}
        value={typed}
        onType={setTyped}
        onKeyDown={onKeyDown}
      />
      <p id={`${ids}-status`} role="status" data-testid="quick-search-status" className={cn("text-sm", alreadyOpen ? "font-medium text-ink" : "text-muted-foreground", !status && "sr-only")}>{status}</p>
      {answer?.failed.length ? (
        <p role="alert" data-testid="quick-search-failed" className="text-sm text-red-700">
          {answer.allFailed ? "Search could not reach the server. Check your connection and try again." : `${inWords(answer.failed)} could not be searched just now. Try again in a moment.`}
        </p>
      ) : null}
      <div ref={list} id={`${ids}-list`} role="listbox" aria-label="Results" className={cn("-mx-2 max-h-[50dvh] overflow-y-auto overscroll-contain", !results.length && "hidden")}>
        {answer?.groups.map((group) => (
          <div key={group.key} role="group" aria-labelledby={`${ids}-${group.key}`} data-testid={`quick-search-${group.key}`}>
            <div id={`${ids}-${group.key}`} className="label-mono px-2 pb-1 pt-3 text-muted-foreground">
              {group.label}{group.results.length === RESULTS_PER_CATEGORY ? ` (first ${RESULTS_PER_CATEGORY})` : ""}
            </div>
            {group.results.map((result) => {
              index += 1;
              const at = index;
              return (
                <div
                  key={result.id}
                  id={optionId(at)}
                  role="option"
                  aria-selected={at === active}
                  data-testid="quick-search-result"
                  onMouseMove={() => { if (at !== active) setActive(at); }}
                  onMouseDown={(event) => event.preventDefault()} // the box keeps the focus
                  onClick={() => go(result, group.label)}
                  className={cn("flex min-h-11 cursor-pointer flex-col justify-center rounded-lg px-2 py-1.5 text-sm", at === active && "bg-muted")}
                >
                  <span className="truncate font-medium text-ink">{result.title}</span>
                  {result.detail || result.opensList ? (
                    <span className="truncate text-xs text-muted-foreground">{[result.detail, result.opensList ? `Opens the ${group.label} page` : ""].filter(Boolean).join(" \u00b7 ")}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
