// Settings wiring audit (agent A): every per-company feature switch is a positive marker in organization_settings.hidden_nav.
// Proves, with no database: marker text is pinned and unique, every switch is OFF by default (no row, empty list, wrong case, near-miss),
// ON only for the exact marker, per-company isolation (one company's list never turns on another's), switching on/off keeps every other
// entry and never touches another marker, supplier-side switches are admin-only, and the Settings card renders and saves every switch.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { nextHiddenNav } from "@/components/jobs/jobs-reports-settings-card";
import { nextBookFromCostingHiddenNav, bookFromCostingEnabled, BOOK_FROM_COSTING_ON_MARKER, canSwitchBookFromCosting } from "@/lib/costing/book-from-costing-switch";
import { INBOX_FLOW_ON_MARKER, canSeeInbox, canSwitchInboxFlow, inboxFlowEnabled, inboxFlowOnFor, inboxFlowSwitchChange } from "@/lib/integrations/microsoft/inbox-flow-switch";
import { inboxFlowOnFor as rfqInboxFlowOnFor, rfqCustomerParam } from "@/lib/rfq-intake/inbox-flow-switch";
import {
  GOODS_IN_ON_MARKER, MATERIAL_CERTS_ON_MARKER, SUPPLIER_BILLS_ON_MARKER, SUPPLIER_QUOTES_ON_MARKER, SUPPLIER_SIDE_SWITCHES,
  canSwitchSupplierSide, canUseSupplierSide, supplierSideSwitchChange, switchOn,
} from "@/lib/supplier-side/switches";
import { INBOX_FLOW_SWITCH } from "@/lib/inbox-flow-switch";
import { NAV_TOGGLES } from "@/lib/org-settings";

const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");

describe("marker text is pinned (stored once used; the SQL gates read the same text)", () => {
  it("supplier-side and inbox/costing markers", () => {
    expect(GOODS_IN_ON_MARKER).toBe("goods-in:on");
    expect(MATERIAL_CERTS_ON_MARKER).toBe("material-certs:on");
    expect(SUPPLIER_BILLS_ON_MARKER).toBe("supplier-bills:on");
    expect(SUPPLIER_QUOTES_ON_MARKER).toBe("supplier-quotes:on");
    expect(INBOX_FLOW_ON_MARKER).toBe("inbox-flow:on");
    expect(INBOX_FLOW_SWITCH).toBe(INBOX_FLOW_ON_MARKER);
    expect(BOOK_FROM_COSTING_ON_MARKER).toBe("book-from-costing:on");
  });

  it("the three copies of the inbox-flow marker agree, and the SQL gate p184 checks the same text", () => {
    expect(read("lib/rfq-intake/inbox-flow-switch.ts")).toContain('INBOX_FLOW_ON_MARKER = "inbox-flow:on"');
    expect(read("lib/rfq-intake/attachments-server.ts")).toContain('INBOX_FLOW_ON_MARKER = "inbox-flow:on"');
    expect(read("supabase/proposals/p184_inbox_threading.sql")).toContain("'inbox-flow:on' = ANY (s.hidden_nav)");
  });

  it("the supplier-side SQL proposals gate on the same marker text the app writes", () => {
    expect(read("supabase/proposals/p191_goods_in.sql")).toContain("goods-in:on");
    expect(read("supabase/proposals/p193_supplier_bills.sql")).toContain("supplier-bills:on");
  });

  it("every supplier-side row has a unique ':on' marker, a label and help, and no marker equals a menu key", () => {
    const markers = SUPPLIER_SIDE_SWITCHES.map((row) => row.marker);
    expect(new Set(markers).size).toBe(markers.length);
    expect(markers).toEqual([GOODS_IN_ON_MARKER, MATERIAL_CERTS_ON_MARKER, SUPPLIER_BILLS_ON_MARKER, SUPPLIER_QUOTES_ON_MARKER]);
    const navKeys = new Set(NAV_TOGGLES.map((item) => item.key));
    for (const row of SUPPLIER_SIDE_SWITCHES) {
      expect(row.marker).toMatch(/^[a-z-]+:on$/);
      expect(row.label.length).toBeGreaterThan(0);
      expect(row.help.length).toBeGreaterThan(0);
      expect(navKeys.has(row.marker)).toBe(false);
    }
  });
});

describe("off by default, on only for the exact marker", () => {
  const nearMisses = ["Goods-In:on", "goods-in:off", "goods-in", " goods-in:on", "goods-in:on ", "goods in:on", "ui-goods-in-v2:on"];
  it.each(SUPPLIER_SIDE_SWITCHES.map((row) => row.marker))("%s", (marker) => {
    expect(switchOn(undefined, marker)).toBe(false);
    expect(switchOn(null, marker)).toBe(false);
    expect(switchOn([], marker)).toBe(false);
    expect(switchOn(nearMisses.map((m) => m.replace("goods-in", marker.replace(":on", ""))), marker)).toBe(false);
    expect(switchOn(["customers", marker], marker)).toBe(true);
  });

  it("inbox flow and book-from-costing are off for no row, empty, wrong case and near misses", () => {
    for (const list of [undefined, null, [], ["Inbox-Flow:on"], ["inbox-flow"], ["inbox-flow:off"]] as Array<string[] | null | undefined>) {
      expect(inboxFlowEnabled(list)).toBe(false);
    }
    for (const list of [undefined, null, [], ["Book-From-Costing:on"], ["book-from-costing"]] as Array<string[] | null | undefined>) {
      expect(bookFromCostingEnabled(list)).toBe(false);
    }
    expect(inboxFlowEnabled(["x", "inbox-flow:on"])).toBe(true);
    expect(bookFromCostingEnabled(["x", "book-from-costing:on"])).toBe(true);
  });
});

describe("saving: on then off keeps every other entry and never touches another marker", () => {
  const others = ["sales-orders:on", "customers", "inbox-flow:on", "supplier-bills:on", "ui-v2:off"];
  it.each(SUPPLIER_SIDE_SWITCHES.map((row) => row.marker))("%s", (marker) => {
    const base = others.filter((entry) => entry !== marker);
    const on = nextHiddenNav(base, supplierSideSwitchChange(marker, true));
    expect(on).toEqual([...base, marker]);
    expect(switchOn(on, marker)).toBe(true);
    // idempotent: switching on twice stores one marker
    expect(nextHiddenNav(on, supplierSideSwitchChange(marker, true)).filter((entry) => entry === marker)).toHaveLength(1);
    const off = nextHiddenNav(on, supplierSideSwitchChange(marker, false));
    expect(off).toEqual(base);
    expect(switchOn(off, marker)).toBe(false);
    // the other three markers are unaffected by this one's change
    for (const other of SUPPLIER_SIDE_SWITCHES.map((row) => row.marker).filter((m) => m !== marker)) {
      expect(switchOn(off, other)).toBe(switchOn(base, other));
      expect(switchOn(on, other)).toBe(switchOn(base, other));
    }
  });

  it("inbox flow and book-from-costing", () => {
    const base = ["customers", "goods-in:on"];
    const inboxOn = nextHiddenNav(base, inboxFlowSwitchChange(true));
    expect(inboxOn).toEqual([...base, "inbox-flow:on"]);
    expect(nextHiddenNav(inboxOn, inboxFlowSwitchChange(false))).toEqual(base);
    const bookOn = nextBookFromCostingHiddenNav(base, true);
    expect(bookOn).toEqual([...base, "book-from-costing:on"]);
    expect(nextBookFromCostingHiddenNav(bookOn, true)).toEqual(bookOn); // no duplicate
    expect(nextBookFromCostingHiddenNav(bookOn, false)).toEqual(base);
    expect(Object.isFrozen(base)).toBe(false);
    expect(base).toEqual(["customers", "goods-in:on"]); // never mutated
  });
});

describe("per-company isolation", () => {
  type Row = { organization_id: string; hidden_nav: string[] | null };
  const rows: Row[] = [
    { organization_id: "org-a", hidden_nav: ["inbox-flow:on", "goods-in:on"] },
    { organization_id: "org-b", hidden_nav: ["customers"] },
    { organization_id: "org-c", hidden_nav: null },
  ];
  const queries: Array<[string, string]> = [];
  const client = {
    from: (table: string) => ({
      select: () => ({
        eq: (column: string, value: string) => {
          queries.push([table, `${column}=${value}`]);
          return { maybeSingle: async () => ({ data: rows.find((row) => row.organization_id === value) ?? null, error: null }) };
        },
      }),
    }),
  };

  it("the server read is filtered to the one company asked about (both copies)", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const service = client as any;
    expect(await inboxFlowOnFor(service, "org-a")).toBe(true);
    expect(await inboxFlowOnFor(service, "org-b")).toBe(false);
    expect(await inboxFlowOnFor(service, "org-c")).toBe(false);
    expect(await inboxFlowOnFor(service, "org-none")).toBe(false);
    expect(await rfqInboxFlowOnFor(service, "org-a")).toBe(true);
    expect(await rfqInboxFlowOnFor(service, "org-b")).toBe(false);
    expect(queries.every(([table, filter]) => table === "organization_settings" && filter.startsWith("organization_id="))).toBe(true);
  });

  it("a read error, a throw, no database or no company is OFF", async () => {
    const failing = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { hidden_nav: ["inbox-flow:on"] }, error: { message: "boom" } }) }) }) }) };
    const throwing = { from: () => { throw new Error("down"); } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await inboxFlowOnFor(failing as any, "org-a")).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await inboxFlowOnFor(throwing as any, "org-a")).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await rfqInboxFlowOnFor(failing as any, "org-a")).toBe(false);
    expect(await rfqInboxFlowOnFor(null, "org-a")).toBe(false);
    expect(await rfqInboxFlowOnFor(client as never, null)).toBe(false);
  });

  it("?customer= is honoured only for a company with the switch on (behaviour enabled vs disabled)", async () => {
    const withOrg = (org: string) => ({ db: client as never, org: async () => org });
    expect(await rfqCustomerParam("  Acme Ltd ", withOrg("org-a"))).toBe("Acme Ltd");
    expect(await rfqCustomerParam("Acme Ltd", withOrg("org-b"))).toBe("");
    expect(await rfqCustomerParam("Acme Ltd", withOrg("org-c"))).toBe("");
    expect(await rfqCustomerParam("   ", withOrg("org-a"))).toBe("");
    expect(await rfqCustomerParam("x".repeat(500), withOrg("org-a"))).toHaveLength(200);
    expect(await rfqCustomerParam("Acme", { db: client as never, org: async () => { throw new Error("signed out"); } })).toBe("");
  });
});

describe("who may switch and who may use", () => {
  const roles = ["admin", "office", "workshop", "viewer", "", null, undefined, "ADMIN", "owner"];
  it("only admin switches any of them", () => {
    for (const role of roles) {
      const expected = role === "admin";
      expect(canSwitchSupplierSide(role)).toBe(expected);
      expect(canSwitchInboxFlow(role)).toBe(expected);
      expect(canSwitchBookFromCosting(role)).toBe(expected);
    }
  });
  it("supplier screens and the inbox are for admin and office only", () => {
    for (const role of roles) {
      const expected = role === "admin" || role === "office";
      expect(canUseSupplierSide(role)).toBe(expected);
      expect(canSeeInbox(role)).toBe(expected);
    }
  });
});

describe("the Settings cards are wired to the stored marker (source pins)", () => {
  it("the supplier-side card renders every switch and saves through saveOrgSettings with the kept-others merge", () => {
    const card = read("components/supplier-side/supplier-side-settings-card.tsx");
    expect(card).toContain("SUPPLIER_SIDE_SWITCHES.map");
    expect(card).toContain("saveOrgSettings({ hiddenNav: nextHiddenNav(getOrgSettingsSnapshot().hiddenNav, supplierSideSwitchChange(marker, on)) })");
    expect(card).toContain("if (!canSwitchSupplierSide(activeRole)) return null");
    expect(card).toMatch(/result\.denied/);
  });
  it("the inbox card and the book-from-costing card save the marker and are admin only", () => {
    const inbox = read("components/integrations/inbox-flow-card.tsx");
    expect(inbox).toContain("inboxFlowSwitchChange(next)");
    expect(inbox).toContain("if (!canSwitchInboxFlow(activeRole)) return null");
    const book = read("components/costing/book-from-costing-card.tsx");
    expect(book).toContain("nextBookFromCostingHiddenNav(getOrgSettingsSnapshot().hiddenNav, next)");
    expect(book).toContain("if (!canSwitchBookFromCosting(activeRole)) return null");
  });
  it("both cards are mounted on the Settings page", () => {
    const page = read("app/(dashboard)/settings/page.tsx");
    for (const tag of ["<SupplierSideSettingsCard />", "<InboxFlowCard />", "<BookFromCostingCard />"]) expect(page).toContain(tag);
  });
});
