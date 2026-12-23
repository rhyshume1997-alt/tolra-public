import { describe, expect, it } from "vitest";
import { sentState } from "@/lib/inbox/sent-state";

describe("sentState", () => {
  it("never calls anything Delivered", () => {
    for (const status of ["drafted", "copied", "sent_manually", "sent_via_system", "sending", "failed"]) {
      for (const d of [null, "delivered", "not_delivered", "something"]) {
        const s = sentState(status, d, "x");
        expect(`${s.label} ${s.detail}`).not.toMatch(/(?<!not )\bdelivered\b/i);
      }
    }
  });
  it("sent via system is Sent with delivery not confirmed", () => {
    expect(sentState("sent_via_system", null)).toMatchObject({ label: "Sent", tone: "warn" });
    expect(sentState("sent_via_system", null).detail).toContain("Delivery not confirmed");
  });
  it("a matched bounce is Not delivered", () => {
    expect(sentState("sent_via_system", "not_delivered", "Mailbox not found")).toMatchObject({ label: "Not delivered", tone: "bad" });
  });
  it("drafts and failures are plain", () => {
    expect(sentState("drafted", null).label).toBe("Draft not sent");
    expect(sentState("copied", null).label).toBe("Draft not sent");
    expect(sentState("failed", null).label).toBe("Not sent");
    expect(sentState("sending", null).detail).toContain("not confirmed");
    expect(sentState("sent_manually", null).detail).toContain("Delivery not confirmed");
  });
});
