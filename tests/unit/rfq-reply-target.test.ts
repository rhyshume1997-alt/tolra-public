/**
 * Review #772 M3: with p184 a thread's replies share its rfq_id, so the RFQ page's Reply must open a fixed e-mail, not whichever row came
 * last from the database. replyTargetByRfq picks the latest e-mail received for each RFQ, whatever order the rows arrive in. Pure.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { replyTargetByRfq } from "@/lib/rfq-reply-target";

const rows = [
  { id: "e-first", rfq_id: "r1", received_at: "2026-12-01T09:00:00Z" },
  { id: "e-latest", rfq_id: "r1", received_at: "2026-12-03T09:00:00Z" },
  { id: "e-middle", rfq_id: "r1", received_at: "2026-12-02T09:00:00Z" },
  { id: "e-other", rfq_id: "r2", received_at: "2026-12-01T09:00:00Z" },
  { id: "e-none", rfq_id: null, received_at: "2026-12-04T09:00:00Z" },
];

describe("replyTargetByRfq: Reply opens the latest e-mail received for the RFQ", () => {
  it("the latest by received time, in every order the rows can arrive", () => {
    const orders = [rows, [...rows].reverse(), [rows[1], rows[0], rows[3], rows[2], rows[4]]];
    for (const order of orders) expect([...replyTargetByRfq(order)].sort()).toEqual([["r1", "e-latest"], ["r2", "e-other"]]);
  });

  it("a tie on time is settled by id, and a row without a time never beats one with a time", () => {
    const tie = [{ id: "b", rfq_id: "r", received_at: "2026-12-01T09:00:00Z" }, { id: "a", rfq_id: "r", received_at: "2026-12-01T09:00:00Z" }];
    expect(replyTargetByRfq(tie).get("r")).toBe("b");
    expect(replyTargetByRfq([...tie].reverse()).get("r")).toBe("b");
    expect(replyTargetByRfq([{ id: "dated", rfq_id: "r", received_at: "2026-12-01T09:00:00Z" }, { id: "undated", rfq_id: "r" }]).get("r")).toBe("dated");
  });

  it("the RFQ page reads received_at and uses it (not a plain Map over the rows)", () => {
    const page = readFileSync(path.resolve(__dirname, "../../app/(dashboard)/rfq/page.tsx"), "utf8");
    expect(page).toContain('select("id, rfq_id, received_at")');
    expect(page).toContain("setInboundByRfq(replyTargetByRfq(inboundRows ?? []));");
  });
});
