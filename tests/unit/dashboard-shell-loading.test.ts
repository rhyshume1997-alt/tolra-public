/**
 * BOUNDARY (Module 7 — Shared UI & Shell).
 * Inputs: components/dashboard-shell.tsx source.
 * Outputs: regression guard ensuring the loading shell mounts UiV2Skin and preserves bg-canvas + desk:pl-[248px] geometry so screens never jump or flash legacy styling while loading.
 * Must not change: auth/offline error handling or print:p-0 / pb-28 clearance.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const shellSource = readFileSync(path.resolve(__dirname, "../../components/dashboard-shell.tsx"), "utf8");

describe("DashboardShell loading state prevents layout jump and v2 style flash", () => {
  it("mounts UiV2Skin and uses bg-canvas with the 248px desktop sidebar offset during loading", () => {
    const start = shellSource.indexOf("if (loading)");
    const end = shellSource.indexOf("if (!isSupabaseConfigured)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const loadingBlock = shellSource.slice(start, end);
    expect(loadingBlock).toContain("<UiV2Skin />");
    expect(loadingBlock).toContain("bg-canvas");
    expect(loadingBlock).toContain("desk:pl-[248px]");
    expect(loadingBlock).toContain("w-[248px]");
    expect(loadingBlock).not.toContain("bg-slate-50");
  });

  it("the page is drawn with quick search listening from the start; only the parts that float over it come after, and never later than the wait", () => {
    const frame = shellSource.slice(shellSource.indexOf("<Topbar />"));
    const after = frame.slice(frame.indexOf("<AfterThePage>"), frame.indexOf("</AfterThePage>"));
    expect(frame.indexOf("<QuickSearch />")).toBeGreaterThan(-1);
    expect(frame.indexOf("<QuickSearch />")).toBeLessThan(frame.indexOf("<AfterThePage>"));
    for (const part of ["<ToolyFloat />", "<RaiseIssueButton />", "<AdminTour "]) expect(after).toContain(part);
    for (const notice of ["<DisplayNamePrompt />", "<OfflineBanner />", "<CompanySetupGuide "]) expect(after).not.toContain(notice);
    expect(shellSource).toContain("window.requestIdleCallback(draw, { timeout: EXTRAS_WAIT_MS })");
  });
});
