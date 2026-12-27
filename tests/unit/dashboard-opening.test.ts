// Inputs are the authenticated request and RLS results. The optional opening counts must fail closed and never cross tenants.
import { describe, expect, it, vi } from "vitest";
import { readOpeningCounts } from "@/lib/server/dashboard-opening";

const guard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/auth", () => ({ createSupabaseServerClient: guard }));

const scope = JSON.stringify(["staff", "org"]);

function fixture() {
  const session = { user_id: "staff", organization_id: "org", role: "office", hidden_sections: [], support: false, platform_admin: false, secondary_role: null, needs_choice: false };
  const settings = { organization_id: "org", hidden_columns: {} };
  const results: Record<string, unknown> = {
    my_session: session, has_org_role: true,
    dashboard_rfqs_to_quote: { outstanding: 12 }, dashboard_open_quotes: { open_count: 17 }, current_user_organization_id: "org",
  };
  const rpc = vi.fn((name: string) => ({ data: results[name], error: null }));
  const from = vi.fn((table: string) => {
    const query = {
      select: () => query, eq: () => query, order: () => query, or: () => query, count: 3,
      maybeSingle: () => ({ data: settings }),
      range: (offset: number) => ({ data: offset ? [] : table === "record_archive_state" ? [{ record_id: "archived" }] : [{ id: "archived", status: "sent" }] }),
      ilike: () => query, in: () => query,
    };
    return query;
  });
  guard.mockResolvedValue({ auth: { getUser: () => ({ data: { user: { id: "staff" } } }) }, rpc, from });
  return { session, settings, results, rpc, from };
}

describe("opening dashboard figures", () => {
  it("uses the office guard and excludes manually archived quotes", async () => {
    const { rpc } = fixture();
    expect(await readOpeningCounts(scope)).toEqual({ userId: "staff", orgId: "org", rfqs: 12, quotes: 16, jobs: 3 });
    expect(rpc).toHaveBeenCalledWith("has_org_role", { allowed_roles: ["office"] });
  });

  it("offers the early picker only for a writable session with verified, all-visible settings", async () => {
    const { session, settings } = fixture();
    expect((await readOpeningCounts(scope))?.canPick).toBeUndefined();
    Object.assign(session, { read_only: false });
    expect((await readOpeningCounts(scope))?.canPick).toBe(true);
    Object.assign(settings, { hidden_columns: { dashboard: [] } });
    expect((await readOpeningCounts(scope))?.canPick).toBe(true);
    Object.assign(session, { read_only: true });
    expect((await readOpeningCounts(scope))?.canPick).toBeUndefined();
    Object.assign(session, { read_only: false });
    for (const hidden_columns of [null, [], { dashboard: false }, { dashboard: {} }]) {
      Object.assign(settings, { hidden_columns });
      expect((await readOpeningCounts(scope))?.canPick).toBeUndefined();
    }
  });

  it("offers only visible office destinations with the same quote outcomes as the dashboard", async () => {
    const { settings, results } = fixture();
    Object.assign(settings, { hidden_nav: ["quotes"], company_profile: { private: "never serialize" } });
    results.dashboard_quote_outcomes = { accepted: 3, rejected: 1, sent: 4, expired: 2, expired_sent: 2 };
    const opening = await readOpeningCounts(scope);
    expect(opening?.links).toEqual(["/rfq", "/jobs"]);
    expect(opening?.quotes90?.outcomes.map((row) => row.count)).toEqual([3, 4, 2, 1]);
    expect(opening?.quotes90?.winRate).toBe(50);
    expect(JSON.stringify(opening)).not.toContain("never serialize");
  });

  it("omits links and the optional chart on malformed settings or aggregate results", async () => {
    const { settings, results } = fixture();
    Object.assign(settings, { hidden_nav: [null] });
    results.dashboard_quote_outcomes = { accepted: 3, rejected: 0, sent: 1, expired: 2, expired_sent: -1 };
    const opening = await readOpeningCounts(scope);
    expect(opening?.links).toBeUndefined();
    expect(opening?.quotes90).toBeUndefined();
    expect(opening?.quotes).toBe(16);
  });

  it("waits for independent identity verification before reading any figures", async () => {
    const { rpc, from } = fixture();
    let resolveIdentity!: (answer: unknown) => void;
    const pending = new Promise((resolve) => { resolveIdentity = resolve; });
    guard.mockResolvedValueOnce({ rpc, from }).mockResolvedValueOnce({ auth: { getUser: () => pending } });
    const reading = readOpeningCounts(scope);
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith("my_session"));
    expect(rpc).not.toHaveBeenCalledWith("dashboard_rfqs_to_quote");
    expect(from).not.toHaveBeenCalled();
    resolveIdentity({ data: { user: { id: "other" } }, error: null });
    expect(await reading).toBeNull();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["my_session", "has_org_role"]);
    expect(from).not.toHaveBeenCalled();
  });

  it("returns nothing on authorization failure", async () => {
    fixture().results.has_org_role = false;
    expect(await readOpeningCounts(scope)).toBeNull();
  });

  it.each([
    { user_id: "other" }, { role: "viewer" }, { organization_id: null }, { support: true },
    { platform_admin: true }, { secondary_role: "workshop" }, { hidden_sections: ["quotes"] }, { needs_choice: true },
  ])("does not query any business data for %o", async (change) => {
    const { session, rpc, from } = fixture();
    Object.assign(session, change);
    expect(await readOpeningCounts(scope)).toBeNull();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["my_session", "has_org_role"]);
    expect(from).not.toHaveBeenCalled();
  });

  it("discards results on a company change, mis-scoped settings, or hidden tiles", async () => {
    const { from } = fixture();
    expect(await readOpeningCounts(JSON.stringify(["staff", "other"]))).toBeNull();
    expect(from).not.toHaveBeenCalled();
    fixture().results.current_user_organization_id = "other";
    expect(await readOpeningCounts(scope)).toBeNull();
    fixture().settings.organization_id = "other";
    expect(await readOpeningCounts(scope)).toBeNull();
    fixture().settings.hidden_columns = { dashboard: ["open-quotes"] };
    expect(await readOpeningCounts(scope)).toBeNull();
  });

  it("does not turn an unavailable or invalid answer into a zero", async () => {
    fixture().results.dashboard_open_quotes = { open_count: null };
    expect(await readOpeningCounts(scope)).toBeNull();
    fixture().rpc.mockImplementation(() => { throw new Error("offline"); });
    expect(await readOpeningCounts(scope)).toBeNull();
  });
});

it("leaves the normal dashboard in place if verification stalls", async () => {
  vi.useFakeTimers();
  try {
    guard.mockReturnValueOnce(new Promise(() => {}));
    const pending = readOpeningCounts(scope);
    await vi.advanceTimersByTimeAsync(450);
    expect(await pending).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it.each([["org", 500, true], ["other", 500, false], ["org", 700, false]] as const)(
  "bounds the final tenant check for %s at %ims after identity verification",
  async (org, delay, available) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const { rpc, from } = fixture();
      guard.mockResolvedValueOnce({
        from,
        rpc: (name: string) => name === "current_user_organization_id"
          ? new Promise((resolve) => setTimeout(() => resolve({ data: org }), delay))
          : rpc(name),
      });
      const pending = readOpeningCounts(scope);
      await vi.advanceTimersByTimeAsync(610);
      expect(Boolean(await pending)).toBe(available);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([["org", 100, true], ["other", 100, false], ["org", 200, false]] as const)(
  "allows only the last tenant check to finish just beyond 600ms (%s, %ims)",
  async (org, delay, expected) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const { rpc, from } = fixture();
      guard.mockResolvedValueOnce({
        from,
        rpc(name: string) {
          if (name === "dashboard_open_quotes") return new Promise(resolve => setTimeout(() => resolve(rpc(name)), 550));
          if (name === "current_user_organization_id") return new Promise(resolve => setTimeout(() => resolve({ data: org }), delay));
          return rpc(name);
        },
      });
      const pending = readOpeningCounts(scope);
      await vi.advanceTimersByTimeAsync(735);
      expect(Boolean(await pending)).toBe(expected);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("does not extend a stalled aggregate read", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const { rpc, from } = fixture();
    guard.mockResolvedValueOnce({ from, rpc: (name: string) => name === "dashboard_open_quotes" ? new Promise(() => {}) : rpc(name) });
    const pending = readOpeningCounts(scope);
    await vi.advanceTimersByTimeAsync(600);
    expect(await pending).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [700, "org", true], [700, "other", false], [900, "org", false],
] as const)("a streamed opening waits for delayed figures (%ims) and verifies the final company %s", async (delay, org, expected) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const { rpc, from } = fixture();
    guard.mockResolvedValueOnce({
      from,
      rpc(name: string) {
        if (name === "dashboard_open_quotes") return new Promise(resolve => setTimeout(() => resolve(rpc(name)), delay));
        if (name === "current_user_organization_id") return new Promise(resolve => setTimeout(() => resolve({ data: org }), 110));
        return rpc(name);
      },
    });
    const pending = readOpeningCounts(scope, true);
    await vi.advanceTimersByTimeAsync(1051);
    expect(Boolean(await pending)).toBe(expected);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the streamed aggregate budget separate from the time spent confirming the user", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const { rpc, from } = fixture();
    guard.mockResolvedValueOnce({
      from,
      rpc(name: string) {
        const delay = name === "my_session" ? 260 : name === "dashboard_open_quotes" ? 740 : 0;
        return delay ? new Promise(resolve => setTimeout(() => resolve(rpc(name)), delay)) : rpc(name);
      },
    });
    const pending = readOpeningCounts(scope, true);
    await vi.advanceTimersByTimeAsync(1001);
    expect((await pending)?.quotes).toBe(16);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each([["org", 600, true], ["other", 600, false], ["org", 800, false]] as const)(
  "streaming still requires a matching session (%s) within the verification window (%ims)",
  async (organization_id, delay, expected) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const { rpc, from, session } = fixture();
      guard.mockResolvedValueOnce({
        from,
        rpc(name: string) {
          if (name !== "my_session") return rpc(name);
          return new Promise(resolve => setTimeout(() => resolve({ data: { ...session, organization_id } }), delay));
        },
      });
      const pending = readOpeningCounts(scope, true);
      await vi.advanceTimersByTimeAsync(500);
      expect(rpc).not.toHaveBeenCalledWith("dashboard_rfqs_to_quote");
      await vi.advanceTimersByTimeAsync(250);
      expect(Boolean(await pending)).toBe(expected);
    } finally {
      vi.useRealTimers();
    }
  },
);
