// @vitest-environment jsdom
/**
 * PR 22 review fix: Enter in the accountant's address box only makes the link. The form's one submit button is "Make link only";
 * Tolra e-mails the invite only from the explicit "Invite and send e-mail" click. Rendered in jsdom with the route mocked (no network,
 * no database): the request body's `send` says which happened.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { AccountantInviteCard } from "@/components/accountant-invite-card";

let host: HTMLDivElement;
let root: Root;
let bodies: Array<{ email: string; send: boolean }>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  bodies = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return { ok: true, status: 200, json: async () => ({ email: "acct@firm.example", url: "https://app.test/invite/x", mailto: "mailto:acct@firm.example", sent: false }) };
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function drawWithAddress() {
  await act(async () => root.render(createElement(AccountantInviteCard, { offerXero: false })));
  const input = host.querySelector<HTMLInputElement>('[data-testid="accountant-invite-email"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "acct@firm.example");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}

const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;

describe("the accountant invite form", () => {
  it("Enter (the form's submit) makes the link only: nothing is e-mailed", async () => {
    const input = await drawWithAddress();
    // What the browser does on Enter in the box: submit the form through its default (only) submit button.
    await act(async () => { input.form!.requestSubmit(); });
    expect(bodies).toEqual([{ email: "acct@firm.example", connectXero: false, send: false }]);
  });
  it("\"Make link only\" asks for no e-mail; only the \"Invite and send e-mail\" click does", async () => {
    await drawWithAddress();
    await act(async () => { button("Make link only").click(); });
    expect(bodies.map((b) => b.send)).toEqual([false]);
    await drawWithAddress();
    await act(async () => { button("Invite and send e-mail").click(); });
    expect(bodies.map((b) => b.send)).toEqual([false, true]);
  });
  it("the only submit button is \"Make link only\"", async () => {
    await drawWithAddress();
    const submits = [...host.querySelectorAll('form button[type="submit"]')].map((b) => b.textContent);
    expect(submits).toEqual(["Make link only"]);
    expect(button("Invite and send e-mail").getAttribute("type")).toBe("button");
  });
});
