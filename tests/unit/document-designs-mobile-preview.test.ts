// @vitest-environment jsdom
/**
 * Unit tests for Module J mobile / iOS Safari Document Designs preview:
 * - canDisplayInlinePdf() returns false on iOS/iPadOS/Android/pdfViewerEnabled=false and true on desktop.
 * - On iOS Safari, DocumentDesignsCard renders the responsive HTML preview + Open sample PDF link instead of a blank iframe.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseDocumentTemplates } from "@/lib/document-templates/document-template-settings";
import { canDisplayInlinePdf } from "@/lib/document-templates/preview-support";

vi.mock("@react-pdf/renderer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@react-pdf/renderer")>()),
  pdf: () => ({ toBlob: async () => new Blob(["%PDF"]) }),
}));
vi.mock("@/lib/document-templates/document-template-store", () => ({
  loadDocumentTemplates: async () => parseDocumentTemplates({ enabled: false }),
  saveDocumentTemplates: async () => parseDocumentTemplates({ enabled: false }),
}));
vi.mock("@/lib/company", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/company")>()),
  loadCompanyProfile: async () => (await import("../support/document-template-fixtures")).FIXTURE_COMPANY,
}));
vi.mock("@/lib/supabase-business", () => ({ getCurrentOrganizationId: async () => "org-1" }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => undefined }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { DocumentDesignsCard } from "@/components/document-templates/document-designs-card";

describe("canDisplayInlinePdf", () => {
  it("returns false for iPhone, iPad, iPadOS (MacIntel + touch), Android, and pdfViewerEnabled=false", () => {
    expect(canDisplayInlinePdf({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15" })).toBe(false);
    expect(canDisplayInlinePdf({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" })).toBe(false);
    expect(canDisplayInlinePdf({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 5 })).toBe(false);
    expect(canDisplayInlinePdf({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36" })).toBe(false);
    expect(canDisplayInlinePdf({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", pdfViewerEnabled: false })).toBe(false);
  });

  it("returns true for desktop browsers with inline PDF viewing", () => {
    expect(canDisplayInlinePdf({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0", platform: "MacIntel", maxTouchPoints: 0, pdfViewerEnabled: true })).toBe(true);
    expect(canDisplayInlinePdf({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/130.0", pdfViewerEnabled: true })).toBe(true);
  });
});

describe("DocumentDesignsCard on iPhone Safari", () => {
  let host: HTMLDivElement;
  let root: Root;
  const origUA = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

  const settle = async () => {
    for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  };

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      configurable: true,
    });
    URL.createObjectURL = () => "blob:mobile-preview";
    URL.revokeObjectURL = () => undefined;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(createElement(DocumentDesignsCard)); });
    for (let i = 0; i < 100 && !host.querySelector('[data-testid="open-pdf-preview"]'); i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    await settle();
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    if (origUA) Object.defineProperty(window.navigator, "userAgent", origUA);
  });

  it("renders the live HTML preview and Open sample PDF link instead of a blank iframe", async () => {
    expect(host.querySelector("iframe")).toBeNull();
    const preview = host.querySelector('[data-testid="document-html-preview"]');
    expect(preview).toBeTruthy();
    expect(preview?.getAttribute("data-design")).toBe("classic");
    expect(preview?.textContent).toContain("QUOTATION");
    expect(preview?.textContent).toContain("QUO-0001");

    const openLink = host.querySelector<HTMLAnchorElement>('[data-testid="open-pdf-preview"]');
    expect(openLink?.getAttribute("href")).toBe("blob:mobile-preview");
    expect(openLink?.getAttribute("download")).toBe("sample-quote-classic.pdf");

    // Switching design updates the HTML preview live without saving.
    const modernRadio = [...host.querySelectorAll<HTMLLabelElement>("label")]
      .find((l) => l.querySelector('input[type="radio"]') && l.textContent?.startsWith("Modern"))!
      .querySelector("input")!;
    await act(async () => { modernRadio.click(); });
    await settle();
    expect(host.querySelector('[data-testid="document-html-preview"]')?.getAttribute("data-design")).toBe("modern");
  });
});
