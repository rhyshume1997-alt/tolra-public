// @vitest-environment jsdom
/** Clarify's To box (components/rfq/clarify-recipients.tsx): the reply's own addresses stay, people can only be added (Neon #769 M1). */
import { createElement, type ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClarifyTo, useReplyRecipients, type ReplyRecipients } from "@/components/rfq/clarify-recipients";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let state: ReplyRecipients;
function Probe({ id }: { id: string | undefined }): ReactElement {
  state = useReplyRecipients(id);
  return createElement(ClarifyTo, { state });
}

let release: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal("fetch", (url: string) => new Promise<Response>((resolve) => {
    release = () => resolve(new Response(JSON.stringify({ to: ["buyer@example.test"], subject: "Re: RFQ" }), { status: 200 }));
    void url;
  }));
});
afterEach(() => { vi.unstubAllGlobals(); release = undefined; document.body.innerHTML = ""; });

async function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(Probe, { id: "e1" })); });
  return { host, root };
}

describe("useReplyRecipients / ClarifyTo", () => {
  it("while the list is loading there is no To and the box is off, so Send can't go and a late answer can't overwrite typing", async () => {
    const { host, root } = await mount();
    expect(state.loading).toBe(true);
    expect(state.to).toBeNull();
    expect(host.querySelector<HTMLInputElement>("[data-testid=clarify-to]")!.disabled).toBe(true);
    await act(async () => { release!(); });
    expect(state.loading).toBe(false);
    expect(host.querySelector<HTMLInputElement>("[data-testid=clarify-to]")!.disabled).toBe(false);
    act(() => root.unmount());
  });

  it("the reply's own address is shown and always in To; added people are added to it, never replacing it", async () => {
    const { host, root } = await mount();
    await act(async () => { release!(); });
    expect(host.querySelector("[data-testid=clarify-to-fixed]")!.textContent).toContain("buyer@example.test");
    expect(state.to).toEqual(["buyer@example.test"]);
    await act(async () => { state.setText("Jo@Example.test; jo@example.test, buyer@example.test"); });
    expect(state.to).toEqual(["buyer@example.test", "jo@example.test"]);
    await act(async () => { state.setText(""); });
    expect(state.to).toEqual(["buyer@example.test"]);
    await act(async () => { state.setText("not an address"); });
    expect(state.to).toBeNull();
    act(() => root.unmount());
  });

  it("a list that couldn't be read leaves no To (nothing can be sent)", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "nope" }), { status: 502 }));
    const { root } = await mount();
    expect(state.problem).toBe("nope");
    expect(state.to).toBeNull();
    act(() => root.unmount());
  });
});
