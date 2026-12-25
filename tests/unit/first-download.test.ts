// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, shared UI): what every page brings with it before it can be used, followed through the source's own imports, and the list
 * view that is drawn once. Inputs: the source files, and a small list on a pretend browser. Outputs: pass or fail.
 * Must not change: the pages outside the dashboard never carry its menu, its settings or the database code; the validation library isn't part of
 * the dashboard's frame; there is one ValidationError; server and browser draw the same first picture of a list. The sizes themselves are
 * measured on a finished build by tests/perf/bundle.mjs.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { act, createElement } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const who = vi.hoisted(() => ({ user: { id: "u" } }));
vi.mock("@/lib/use-user", () => ({ useUser: () => who }));

import { EARLY_READ_ADDRESSES } from "@/lib/early-read-addresses";
import { EARLY_READ_PAGES } from "@/lib/early-read-pages";
import * as schemas from "@/lib/validation/schemas";
import { ValidationError } from "@/lib/validation/validation-error";
import { useViewMode, viewModeKey } from "@/lib/view-mode";

const ROOT = path.resolve(__dirname, "../..");
const find = (file: string) => ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => path.join(ROOT, file + end)).find((full) => /\.tsx?$/.test(full) && existsSync(full));

/** Every file and package an entry brings with it: static imports only, types left out. */
function broughtBy(entry: string): Set<string> {
  const seen = new Set<string>();
  const follow = (full: string) => {
    const name = path.relative(ROOT, full);
    if (seen.has(name)) return;
    seen.add(name);
    const code = readFileSync(full, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*(import|export) type [^;]*;/gm, "");
    for (const [, from] of code.matchAll(/^\s*(?:import|export)\s(?:[^;"']*?\sfrom\s)?["']([^"']+)["']/gm)) {
      const next = from.startsWith("@/") ? find(from.slice(2)) : from.startsWith(".") ? find(path.relative(ROOT, path.resolve(path.dirname(full), from))) : undefined;
      if (next) follow(next);
      else seen.add(from);
    }
  };
  follow(find(entry)!);
  return seen;
}

describe("the first download", () => {
  it("of the pages outside the dashboard has no staff menu, settings or database code", () => {
    for (const entry of ["app/layout.tsx", "app/not-found.tsx", "app/error.tsx"]) {
      const files = broughtBy(entry);
      for (const part of ["components/sidebar.tsx", "components/dashboard-shell.tsx", "lib/org-settings.ts", "lib/use-company-ui-switch.ts", "lib/supabase.ts", "components/ui/premium/index.ts", "zod"]) expect(files, `${entry}: ${part}`).not.toContain(part);
    }
  });

  it("shares no mounted skin between the two layouts, and the not-found screen brings no code of the home page with its link", () => {
    expect(broughtBy("app/layout.tsx")).not.toContain("components/ui/ui-v2-skin.tsx");
    for (const file of ["app/(dashboard)/layout.tsx", "components/dashboard-shell.tsx"]) expect(readFileSync(path.join(ROOT, file), "utf8"), file).not.toContain("UiV2SkinOutside");
    expect(readFileSync(path.join(ROOT, "app/not-found.tsx"), "utf8")).toMatch(/^"use client";/);
  });

  it("of the dashboard's frame leaves the validation library out; a page that checks a form still has it", () => {
    expect(broughtBy("app/(dashboard)/layout.tsx")).toContain("lib/supabase-business.ts");
    expect(broughtBy("app/(dashboard)/layout.tsx")).not.toContain("zod");
    expect(broughtBy("app/(dashboard)/quotes/page.tsx")).toContain("zod");
  });

  it("of the Dashboard and Business Numbers, where nothing is typed in, leaves the validation library out", () => {
    for (const entry of ["app/(dashboard)/dashboard/page.tsx", "app/(dashboard)/numbers/page.tsx"]) expect(broughtBy(entry), entry).not.toContain("zod");
  });

  it("the file that runs before React, on every page, brings nothing but the addresses it looks for: the ones that have a read of their own", () => {
    expect([...broughtBy("instrumentation-client")].sort()).toEqual(["instrumentation-client.ts", "lib/early-read-addresses.ts"]);
    expect([...EARLY_READ_ADDRESSES].sort()).toEqual(Object.keys(EARLY_READ_PAGES).sort());
    // The sign-in code itself stays out of what is only fetched for a page that reads ahead: the person's own provider is the frame's.
    expect(broughtBy("lib/confirmed-reads.ts")).not.toContain("lib/use-user.ts");
  });

  it("there is one ValidationError, whichever file it comes from", () => {
    expect(schemas.ValidationError).toBe(ValidationError);
    expect(() => schemas.parseOrThrow(schemas.requiredText, "")).toThrow(ValidationError);
    expect(schemas.userMessage(new ValidationError("Pick a supplier first."))).toBe("Pick a supplier first.");
  });
});

describe("the view a list was left in", () => {
  let root: Root | null = null;
  let host: HTMLElement;
  let drawn: string[] = [];
  let choose: (mode: "cards" | "list" | "table") => void = () => undefined;
  const List = () => { const [view, setView] = useViewMode("quotes", "cards"); choose = setView; drawn.push(view); return createElement("p", null, view); };

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    window.localStorage.clear();
    who.user = { id: "u" };
    drawn = [];
    host = document.body.appendChild(document.createElement("div"));
  });
  afterEach(async () => { await act(async () => root?.unmount()); root = null; host.remove(); vi.restoreAllMocks(); });

  it("is drawn once when the page is opened from inside the app", async () => {
    window.localStorage.setItem(viewModeKey("u", "quotes"), "table");
    root = createRoot(host);
    await act(async () => root!.render(createElement(List)));
    expect(drawn).toEqual(["table"]);
  });

  it("starts with what the server drew on a full page load, then shows it, with no hydration mistake", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    host.innerHTML = renderToString(createElement(List));
    expect(host.textContent).toBe("cards");
    window.localStorage.setItem(viewModeKey("u", "quotes"), "table");
    drawn = [];
    const recovered = vi.fn();
    await act(async () => { root = hydrateRoot(host, createElement(List), { onRecoverableError: recovered }); });
    expect(drawn[0]).toBe("cards");
    expect(host.textContent).toBe("table");
    expect(recovered).not.toHaveBeenCalled();
    expect(said).not.toHaveBeenCalled();
  });

  it("changes on a tap, also where nothing can be remembered, and belongs to the person", async () => {
    root = createRoot(host);
    await act(async () => root!.render(createElement(List)));
    await act(async () => choose("list"));
    expect(host.textContent).toBe("list");
    expect(window.localStorage.getItem(viewModeKey("u", "quotes"))).toBe("list");
    who.user = { id: "someone-else" };
    await act(async () => root!.render(createElement(List)));
    expect(host.textContent).toBe("cards");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("private window"); });
    await act(async () => choose("table"));
    expect(host.textContent).toBe("table");
  });
});
