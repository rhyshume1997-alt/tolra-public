/**
 * BOUNDARY (module 3, Quotes): which quotes get a card on a long list (lib/quotes/card-groups). Inputs: made-up quotes. Output: pass / fail only.
 * Must not change: the cards drawn are the first ones when reading down the page, and a heading's number is every quote of that status.
 */
import { describe, expect, it } from "vitest";

import { cardGroups } from "@/lib/quotes/card-groups";
import { STATUS_ORDER, STATUS_STYLES } from "@/lib/quotes/quote-model";

const ORDER = ["draft", "sent", "accepted"] as const;
/** "s9 d8": quote 9 is sent, quote 8 is a draft, in the order the list gives them. */
const list = (text: string) => text.split(" ").map((ref) => ({ ref, status: ORDER.find((status) => status[0] === ref[0])! }));
const ALL = list("s9 d8 s7 a6 d5 s4");
const drawn = (limit: number, quotes = ALL) => cardGroups(quotes, ORDER, limit).map((group) => `${group.status} (${group.total}): ${group.items.map((quote) => quote.ref).join(" ")}`);

describe("cardGroups", () => {
  it("groups by status in the order asked for, each group in the order it was given", () => {
    expect(drawn(100)).toEqual(["draft (2): d8 d5", "sent (3): s9 s7 s4", "accepted (1): a6"]);
    expect(drawn(6)).toEqual(drawn(100));
  });

  it("stops at the limit, part way through a group, and still gives that group's full number", () => {
    expect(drawn(3)).toEqual(["draft (2): d8 d5", "sent (3): s9"]);
    expect(drawn(1)).toEqual(["draft (2): d8"]);
  });

  it("leaves a group out until the limit reaches its first card", () => {
    expect(drawn(2)).toEqual(["draft (2): d8 d5"]);
    expect(drawn(5)).toEqual(["draft (2): d8 d5", "sent (3): s9 s7 s4"]);
  });

  it("leaves out a status with no quotes, and draws nothing for an empty list or a limit of none", () => {
    expect(drawn(100, list("a1 d2"))).toEqual(["draft (1): d2", "accepted (1): a1"]);
    expect(cardGroups([], ORDER, 100)).toEqual([]);
    expect(drawn(0)).toEqual([]);
    expect(drawn(-1)).toEqual([]);
  });

  it("whatever the limit, draws that many of the list as it reads in full, and leaves the list itself alone", () => {
    const before = structuredClone(ALL);
    const reading = (limit: number) => cardGroups(ALL, ORDER, limit).flatMap((group) => group.items.map((quote) => quote.ref));
    for (let limit = 0; limit <= ALL.length + 1; limit += 1) expect(reading(limit), `limit ${limit}`).toEqual(reading(100).slice(0, limit));
    expect(ALL).toEqual(before);
  });

  it("every status a quote can have is in the page's order, so none is missed and the bar's number is the number of cards", () => {
    expect([...STATUS_ORDER].sort()).toEqual(Object.keys(STATUS_STYLES).sort());
  });
});
