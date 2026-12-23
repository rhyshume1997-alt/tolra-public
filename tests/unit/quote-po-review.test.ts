import { describe, expect, it } from "vitest";

import { poReference } from "@/components/quotes/quote-po-review";

describe("poReference (read only comparison of PO numbers)", () => {
  it("matches the same PO regardless of spacing/case", () => {
    expect(poReference("PO 7732", ["po7732"]).state).toBe("match");
  });
  it("flags a different PO number without choosing one", () => {
    const r = poReference("7731", ["7732"]);
    expect(r.state).toBe("differs");
    expect(r.text).toContain("Check which is right");
  });
  it("says so when the e-mail has none, or the quote has none, and invents nothing", () => {
    expect(poReference("7731", []).state).toBe("none_found");
    expect(poReference(null, ["7732"]).state).toBe("quote_blank");
  });
});
