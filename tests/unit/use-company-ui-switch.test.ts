import { describe, expect, it } from "vitest";

import { UI_V2_OPT_OUT_ALL, uiSwitchResolves } from "@/lib/use-company-ui-switch";

describe("uiSwitchResolves (new design is the default)", () => {
  it("is ON for a screen marker with no markers at all", () => {
    expect(uiSwitchResolves("ui-settings-v2:on", [])).toBe(true);
  });
  it("stays ON when other markers exist", () => {
    expect(uiSwitchResolves("ui-jobs-v2:on", ["reports:on", "ui-jobs-v2:on"])).toBe(true);
  });
  it("is OFF when the company opts out of everything", () => {
    expect(uiSwitchResolves("ui-quotes-v2:on", [UI_V2_OPT_OUT_ALL])).toBe(false);
  });
  it("is OFF only for the screen that opted out", () => {
    const nav = ["ui-quotes-v2:off"];
    expect(uiSwitchResolves("ui-quotes-v2:on", nav)).toBe(false);
    expect(uiSwitchResolves("ui-jobs-v2:on", nav)).toBe(true);
  });
  it("still needs the marker for feature switches that are not screen markers", () => {
    expect(uiSwitchResolves("reports:on", [])).toBe(false);
    expect(uiSwitchResolves("reports:on", ["reports:on"])).toBe(true);
  });
});
