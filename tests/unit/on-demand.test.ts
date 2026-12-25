// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shared UI): what the two on-demand forms share (components/ui/on-demand). Each form's own behaviour is proved in
 * jobs-board-parts.test.ts (dialog) and sales-fast-parts.test.ts (panel).
 * Must not change: one lost request goes unseen where a part asks twice; a lasting failure is said in the part's own place and can be tried
 * again; nothing is fetched ahead without a connection; and a part fetched ahead is on the screen in the very draw that asks for it.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dialogOnDemand, panelOnDemand, warmWhenIdle } from "@/components/ui/on-demand";

const Part = () => createElement("p", null, "Here");
let root: Root;
let host: HTMLElement;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 5)); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("components/ui/on-demand", () => {
  it("a panel that asks twice gets over one lost request; two in a row are said, and Try again brings it", async () => {
    let lose = 1;
    const load = vi.fn(async () => { if (lose) { lose -= 1; throw new Error("Loading chunk 3 failed"); } return Part; });
    const Panel = panelOnDemand(load, { askTwice: true });
    await act(async () => root.render(createElement(Panel)));
    await settle();
    expect(host.textContent).toBe("Here");
    expect(load).toHaveBeenCalledTimes(2);

    lose = 2;
    const Other = panelOnDemand(load, { askTwice: true });
    await act(async () => root.render(createElement(Other)));
    await settle();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("couldn't be loaded");
    await act(async () => host.querySelector("button")!.click());
    await settle();
    expect(host.textContent).toBe("Here");
  });

  it("two places that need the same part at once share one fetch", async () => {
    const load = vi.fn(async () => Part);
    const Panel = panelOnDemand(load);
    await act(async () => root.render(createElement("div", null, createElement(Panel), createElement(Panel))));
    await settle();
    expect(host.textContent).toBe("HereHere");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("is fetched ahead when idle, but not without a connection; then a tap shows it with no second fetch", async () => {
    vi.stubGlobal("requestIdleCallback", (run: () => void) => { run(); return 1; });
    vi.stubGlobal("cancelIdleCallback", () => undefined);
    const load = vi.fn(async () => Part);
    const Dialog = dialogOnDemand<{ open: boolean; onClose: () => void }>(load, (props) => props.open);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    warmWhenIdle([Dialog]);
    expect(load).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    warmWhenIdle([Dialog]);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    const onClose = () => undefined;
    await act(async () => root.render(createElement(Dialog, { open: false, onClose })));
    expect(host.textContent).toBe("");
    act(() => root.render(createElement(Dialog, { open: true, onClose })));
    expect(host.textContent).toBe("Here");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("isn't fetched ahead on a device set to save data; the tap still fetches it", async () => {
    const load = vi.fn(async () => Part);
    const Dialog = dialogOnDemand<{ open: boolean; onClose: () => void }>(load, (props) => props.open);
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
    try {
      warmWhenIdle([Dialog]);
      await new Promise((done) => setTimeout(done, 2_100)); // jsdom has no requestIdleCallback: past the two seconds waited instead
      expect(load).not.toHaveBeenCalled();
      await act(async () => root.render(createElement(Dialog, { open: true, onClose: () => undefined })));
      await settle();
      expect(host.textContent).toBe("Here");
    } finally {
      Reflect.deleteProperty(navigator, "connection");
    }
  });
});
