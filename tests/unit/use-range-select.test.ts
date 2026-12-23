// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, shared list ticks): lib/use-range-select.ts, its rules alone and with real tick boxes in a table and in cards.
 * Pins: a Shift-click changes only the rows on screen between the two clicks, to the state the clicked row takes; no start on screen means a
 * plain click; no page text stays selected; Space with Shift works; the newest rows and ticks are always the ones used.
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SelectBox } from "@/components/ui/select-box";
import { keysBetween, tickClick, useRangeSelect, withTicks } from "@/lib/use-range-select";

const rows = ["a", "b", "c", "d", "e"];

describe("the rules", () => {
  it("finds the rows between two clicks in screen order, whichever came first", () => {
    expect(keysBetween(rows, "b", "d")).toEqual(["b", "c", "d"]);
    expect(keysBetween(rows, "d", "b")).toEqual(["b", "c", "d"]);
    expect(keysBetween(rows, "c", "c")).toEqual(["c"]);
    expect(keysBetween(rows, null, "c")).toBeNull();
    expect(keysBetween(rows, "gone", "c")).toBeNull();
    expect(keysBetween(rows, "b", "gone")).toBeNull();
  });
  it("ticks or unticks without listing a key twice or touching the others", () => {
    expect(withTicks(["z", "b"], ["a", "b", "c"], true)).toEqual(["z", "b", "a", "c"]);
    expect(withTicks(["z", "b", "a"], ["a", "b", "c"], false)).toEqual(["z"]);
  });
  it("keeps the start of the range after a Shift-click and moves it on a plain click", () => {
    expect(tickClick({ visibleKeys: rows, anchor: "b", key: "d", shift: true })).toEqual({ keys: ["b", "c", "d"], anchor: "b" });
    expect(tickClick({ visibleKeys: rows, anchor: "b", key: "d", shift: false })).toEqual({ keys: ["d"], anchor: "d" });
    expect(tickClick({ visibleKeys: rows, anchor: "gone", key: "d", shift: true })).toEqual({ keys: ["d"], anchor: "d" });
  });
});

let root: Root;
let host: HTMLElement;
let ticked: string[] = [];
let show: (visible: string[]) => void = () => undefined;
let resetAnchor: () => void = () => undefined;
let set: (keys: string[]) => void = () => undefined;

function List({ cards }: { cards: boolean }) {
  const [visible, setVisible] = useState(rows);
  const [selected, setSelected] = useState<string[]>([]);
  const range = useRangeSelect({ visibleKeys: visible, setSelected, anyTicked: selected.length > 0 });
  ticked = selected;
  show = setVisible;
  set = setSelected;
  resetAnchor = range.resetAnchor;
  const box = (key: string) => createElement(SelectBox, { "aria-label": key, checked: selected.includes(key), onChange: (event) => range.onTick(key, event) });
  return cards
    ? createElement("div", null, visible.map((key) => createElement("article", { key }, box(key), key)))
    : createElement("table", null, createElement("tbody", null, visible.map((key) => createElement("tr", { key }, createElement("td", null, box(key)), createElement("td", null, key)))));
}
const open = (cards = false) => act(async () => root.render(createElement(List, { cards })));
const click = (key: string, init: MouseEventInit = {}) => act(async () => {
  host.querySelector(`input[aria-label="${key}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...init }));
});
const shiftClick = (key: string) => click(key, { shiftKey: true });
const key = (type: "keydown" | "keyup", name: string, shiftKey: boolean) => act(async () => { window.dispatchEvent(new KeyboardEvent(type, { key: name, shiftKey })); });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe.each([["table rows", false], ["cards", true]])("in %s", (_name, cards) => {
  it("ticks, then unticks, everything between the two clicks", async () => {
    await open(cards);
    await click("b");
    await shiftClick("d");
    expect(ticked).toEqual(["b", "c", "d"]);
    await click("e");
    await click("c");
    expect(ticked).toEqual(["b", "d", "e"]);
    // The range takes the state the clicked row is changing to: d is ticked, so c to d is unticked.
    await shiftClick("d");
    expect(ticked).toEqual(["b", "e"]);
  });
});

describe("useRangeSelect", () => {
  it("follows a new order on screen, and skips rows that are no longer drawn", async () => {
    await open();
    await click("a");
    await act(async () => show(["e", "a", "d", "b"]));
    await shiftClick("b");
    expect(ticked).toEqual(["a", "d", "b"]);
  });
  it("is a plain click when the start is filtered out, and the clicked row starts the next range", async () => {
    await open();
    await click("a");
    await act(async () => show(["b", "c", "d"]));
    await shiftClick("d");
    expect(ticked).toEqual(["a", "d"]);
    await shiftClick("b");
    expect([...ticked].sort()).toEqual(["a", "b", "c", "d"]);
  });
  it("is a plain click after resetAnchor", async () => {
    await open();
    await click("a");
    resetAnchor();
    await shiftClick("c");
    expect(ticked).toEqual(["a", "c"]);
  });
  it("forgets the start once no tick is left, whatever unticked them, but not while others remain", async () => {
    await open();
    await click("a");
    await act(async () => set([]));
    await shiftClick("c");
    expect(ticked).toEqual(["c"]);
    await act(async () => set(["e"]));
    await shiftClick("a");
    expect(ticked).toEqual(["e", "a", "b", "c"]);
  });
  it("two clicks before the page draws again are both kept", async () => {
    await open();
    await act(async () => {
      for (const name of ["a", "c"]) host.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!.click();
    });
    expect(ticked).toEqual(["a", "c"]);
  });
  it("leaves no page text selected", async () => {
    await open();
    await click("a");
    window.getSelection()!.selectAllChildren(host);
    expect(window.getSelection()!.rangeCount).toBe(1);
    await shiftClick("c");
    expect(window.getSelection()!.rangeCount).toBe(0);
  });
  it("works for Space with Shift held, also when the browser doesn't mark the click; a mouse click speaks for itself", async () => {
    await open();
    await click("a", { detail: 0 });
    await click("b", { detail: 0, shiftKey: true });
    expect(ticked).toEqual(["a", "b"]);
    await key("keydown", "Shift", true);
    await click("d", { detail: 0 });
    expect(ticked).toEqual(["a", "b", "c", "d"]);
    await key("keyup", "Shift", false);
    await click("e", { detail: 0 });
    await key("keydown", "Shift", true);
    await click("a");
    expect(ticked).toEqual(["b", "c", "d", "e"]);
    await act(async () => { window.dispatchEvent(new Event("blur")); });
    await click("d", { detail: 0 });
    expect(ticked).toEqual(["b", "c", "e"]);
  });
});
