// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shared UI): the room kept for a part still being read (components/ui/held-room). Inputs: made-up people and heights.
 * Outputs: pass/fail that the room is last time's, is given up as soon as the part is in, and is never another person's, company's or width's.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { A_SCREENFUL, HeldRoom, ROOMS_KEY, keepRoom, roomFor } from "@/components/ui/held-room";

const h = vi.hoisted(() => ({ org: "org-a", id: "sam" }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: { id: h.id, organization_id: h.org } }) }));

let root: Root, host: HTMLDivElement;
const draw = (props: Partial<Parameters<typeof HeldRoom>[0]>) => act(async () => { root.render(createElement(HeldRoom, { place: "list", waiting: true, ...props })); await new Promise((done) => setTimeout(done, 40)); });
const box = () => host.querySelector<HTMLElement>("[data-room=list]")!;

beforeAll(() => { (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => {
  h.org = "org-a"; h.id = "sam"; window.localStorage.clear(); window.innerWidth = 1000; window.innerHeight = 800;
  host = document.body.appendChild(document.createElement("div")); root = createRoot(host);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(320);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe("the room kept for a part still being read", () => {
  it("is the usual room on a first visit, never more than the screen, and goes when the part is in", async () => {
    await draw({ usual: A_SCREENFUL });
    expect(box().style.minHeight).toBe("800px");
    await draw({ usual: A_SCREENFUL, waiting: false, children: "Rows" });
    expect(box().style.minHeight).toBe("");
    expect(box().textContent).toBe("Rows");
  });

  it("is as tall as the part was last time", async () => {
    await draw({ waiting: false, children: "Rows" });
    await vi.waitFor(() => expect(roomFor("org-a:sam", "list", A_SCREENFUL)).toBe(320));
    await act(async () => root.unmount()); root = createRoot(host);
    await draw({ usual: A_SCREENFUL });
    expect(box().style.minHeight).toBe("320px");
  });

  it("a second wait on the same visit keeps the height the part really had, not the first visit's guess, and never more than the screen", async () => {
    await draw({ usual: A_SCREENFUL });
    await draw({ usual: A_SCREENFUL, waiting: false, children: "Rows" });
    await draw({ usual: A_SCREENFUL });
    expect(box().style.minHeight).toBe("320px");
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(5000);
    await draw({ usual: A_SCREENFUL, waiting: false, children: "Many rows" });
    await draw({ usual: A_SCREENFUL });
    expect(box().style.minHeight).toBe("800px");
  });

  it("shows a message at once, room kept or not, and does not take a failed read's height for the usual one", async () => {
    await draw({ usual: A_SCREENFUL, children: "Couldn't load this." });
    expect(box().textContent).toBe("Couldn't load this.");
    await draw({ usual: A_SCREENFUL, waiting: false, failed: true, children: "Couldn't load this." });
    expect(box().style.minHeight).toBe("");
    expect(window.localStorage.getItem(ROOMS_KEY)).toBeNull();
  });

  it("draws the filler only while room is kept, and takes no place when there is nothing in it", async () => {
    await draw({ usual: 100, filler: "..." });
    expect(box().textContent).toBe("...");
    await draw({ usual: 0, waiting: false, filler: "..." });
    expect(box().textContent).toBe("");
    expect(box().className).toContain("empty:hidden");
  });

  it("never uses another person's, another company's or another width's room, and keeps only pixels", () => {
    keepRoom("org-a:sam", "list", 320);
    expect(roomFor("org-a:alex", "list", 50)).toBe(50);
    expect(roomFor("org-b:sam", "list", 50)).toBe(50);
    window.innerWidth = 400;
    expect(roomFor("org-a:sam", "list", 50)).toBe(50);
    window.innerWidth = 1000;
    expect(roomFor("org-a:sam", "list", 50)).toBe(320);
    keepRoom("org-b:alex", "list", 90);
    expect(JSON.parse(window.localStorage.getItem(ROOMS_KEY)!)).toEqual({ owner: "org-b:alex", width: 1000, rooms: { list: 90 } });
    expect(roomFor(null, "list", 50)).toBe(50);
  });

  it("falls back to the usual room when storage holds nonsense or is blocked", () => {
    window.localStorage.setItem(ROOMS_KEY, "{not json");
    expect(roomFor("org-a:sam", "list", 50)).toBe(50);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(() => keepRoom("org-a:sam", "list", 10)).not.toThrow();
  });
});
