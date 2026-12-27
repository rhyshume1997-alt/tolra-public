// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { getCompanyProfile, loadCompanyProfile, resetCompanyProfile, useCompanyEditor } from "@/lib/company";

const { read, download } = vi.hoisted(() => ({ read: vi.fn(), download: vi.fn() }));
vi.mock("@/lib/demo", () => ({ DEMO_MODE: false }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: () => ({ select: () => ({ maybeSingle: read }) }),
    storage: { from: () => ({ download }) },
  },
}));

let root: ReturnType<typeof createRoot>;
let editor: ReturnType<typeof useCompanyEditor>;
let finishLogo: () => void;
function Probe({ org }: { org: string }) {
  editor = useCompanyEditor(org);
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  read.mockResolvedValue({ data: { organization_id: "a", company_profile: { name: "Alpha", vatRegistered: false, addressLines: ["Test"], logoPath: "a/logo.png" } } });
  download.mockImplementation(() => new Promise((resolve) => {
    finishLogo = () => resolve({ data: new Blob(["logo"], { type: "image/png" }) });
  }));
});
afterEach(() => {
  act(() => root.unmount());
  resetCompanyProfile();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("lets the verified company edit before the image arrives while printing waits", async () => {
  await act(async () => root.render(createElement(Probe, { org: "a" })));
  expect(editor).toMatchObject({ loading: false, logoLoading: true, profile: { name: "Alpha" } });
  expect(getCompanyProfile).toThrow();
  await act(async () => { finishLogo(); await loadCompanyProfile(); });
  expect(editor.logoLoading).toBe(false);
  expect(getCompanyProfile().logoSrc).toMatch(/^data:image\/png/);
});

it("hides mismatched rows and ignores a late image after sign-out", async () => {
  await act(async () => root.render(createElement(Probe, { org: "b" })));
  expect(editor).toMatchObject({ loading: true, profile: null, unavailable: true });
  const pending = loadCompanyProfile();
  await act(async () => { resetCompanyProfile(); finishLogo(); await pending; });
  expect(editor.profile).toBeNull();
  expect(getCompanyProfile).toThrow();
});

it("keeps the editor disabled on a failed read", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  read.mockResolvedValueOnce({ error: new Error("offline") });
  await act(async () => root.render(createElement(Probe, { org: "a" })));
  expect(editor).toMatchObject({ loading: true, unavailable: true, profile: null });
});

it("permits first setup after a successful empty read", async () => {
  read.mockResolvedValueOnce({ data: null });
  await act(async () => root.render(createElement(Probe, { org: "a" })));
  expect(editor).toMatchObject({ loading: false, unavailable: false, profile: null });
});
