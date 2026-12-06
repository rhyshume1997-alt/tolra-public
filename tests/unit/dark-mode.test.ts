/**
 * BOUNDARY (module 7, shared UI).
 * Inputs: lib/theme-mode.ts, components/theme-toggle.tsx, components/topbar.tsx, components/ui/premium/tokens.ts, app/layout.tsx, app/globals.css.
 * Output: unit and guardrail assertions for Tolra's opt-in per-device Dark Mode.
 * Must not change: Light mode remains the default; dark CSS stays scoped to @media screen (print stays crisp white paper);
 * dark contrast meets WCAG AA; premium.module.css stays untouched.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ThemeModeSync, ThemeToggle } from "@/components/theme-toggle";
import { premiumTokens } from "@/components/ui/premium";
import {
  THEME_STORAGE_KEY,
  applyThemeMode,
  parseThemeMode,
  readStoredTheme,
  saveThemeMode,
  toggleThemeMode,
  type ThemeRoot,
} from "@/lib/theme-mode";

function hexLum(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.7222 * b;
}

function contrastRatio(bg: string, fg: string): number {
  const l1 = hexLum(bg);
  const l2 = hexLum(fg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("lib/theme-mode", () => {
  it("defaults strictly to light when unset, invalid, or storage throws", () => {
    expect(parseThemeMode(null)).toBe("light");
    expect(parseThemeMode(undefined)).toBe("light");
    expect(parseThemeMode("")).toBe("light");
    expect(parseThemeMode("system")).toBe("light");
    expect(parseThemeMode("DARK")).toBe("light");
    expect(parseThemeMode("dark")).toBe("dark");

    const brokenStorage = {
      getItem: () => { throw new Error("SecurityError"); },
      setItem: () => { throw new Error("QuotaExceededError"); },
    };
    expect(readStoredTheme(null)).toBe("light");
    expect(readStoredTheme(brokenStorage)).toBe("light");
    expect(() => saveThemeMode("dark", brokenStorage)).not.toThrow();
  });

  it("persists and toggles theme mode cleanly in storage", () => {
    const map = new Map<string, string>();
    const memoryStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };

    expect(readStoredTheme(memoryStorage)).toBe("light");
    expect(toggleThemeMode("light")).toBe("dark");
    expect(toggleThemeMode("dark")).toBe("light");

    saveThemeMode("dark", memoryStorage);
    expect(map.get(THEME_STORAGE_KEY)).toBe("dark");
    expect(readStoredTheme(memoryStorage)).toBe("dark");

    saveThemeMode("light", memoryStorage);
    expect(readStoredTheme(memoryStorage)).toBe("light");
  });

  it("applies and removes only the dark class on the root element without disturbing existing classes", () => {
    const classes = new Set<string>(["h-full", "antialiased"]);
    const attrs = new Map<string, string>();
    const root: ThemeRoot = {
      classList: {
        add: (...names: string[]) => names.forEach((n) => classes.add(n)),
        remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      },
      setAttribute: (k, v) => attrs.set(k, v),
    };

    applyThemeMode("dark", root);
    expect(classes.has("dark")).toBe(true);
    expect(classes.has("h-full")).toBe(true);
    expect(classes.has("antialiased")).toBe(true);
    expect(attrs.get("data-theme")).toBe("dark");

    applyThemeMode("light", root);
    expect(classes.has("dark")).toBe(false);
    expect([...classes].sort()).toEqual(["antialiased", "h-full"]);
    expect(attrs.get("data-theme")).toBe("light");
  });
});

describe("ThemeToggle and wiring", () => {
  it("renders light-by-default toggle button with accessible label and pressed state", () => {
    const html = renderToStaticMarkup(createElement(ThemeToggle));
    expect(html).toContain('data-testid="theme-toggle"');
    expect(html).toContain('data-theme-mode="light"');
    expect(html).toContain('aria-label="Switch to dark mode"');
    expect(html).toContain('aria-pressed="false"');
    expect(renderToStaticMarkup(createElement(ThemeModeSync))).toBe("");
  });

  it("mounts ThemeToggle in Topbar and ThemeModeSync in RootLayout without inline scripts", () => {
    const topbar = readFileSync("components/topbar.tsx", "utf8");
    const layout = readFileSync("app/layout.tsx", "utf8");
    expect(topbar).toContain("<ThemeToggle />");
    expect(layout).toContain("<ThemeModeSync />");
    expect(layout).not.toContain("<script");
  });

  it("exposes stable tolra-ui-tokens marker on premiumTokens so dark mode overrides --ui-* tokens reliably", () => {
    expect(premiumTokens.split(" ")).toContain("tolra-ui-tokens");
  });
});

describe("Dark mode CSS guardrails", () => {
  const css = readFileSync("app/globals.css", "utf8");

  it("wraps both .dark tokens and the DARK MODE overrides inside @media screen so printing always stays light paper", () => {
    expect(css).toMatch(/@media screen \{\s*\.dark \{/);
    const darkSection = css.slice(css.indexOf("DARK MODE (module 7"));
    expect(darkSection).toContain("@media screen {");
    expect(darkSection).toContain("html.dark.tolra-ui-tokens");
    expect(darkSection).toContain("html.dark .tolra-ui-tokens");
    expect(darkSection).toContain("--ui-surface: #111a2e;");
    expect(darkSection).toContain("--ui-ink: #e8eef8;");
  });

  it("defines Tolra canvas, surface, ink, and line tokens in .dark with WCAG AA+ contrast", () => {
    const darkBlock = css.slice(css.indexOf("@media screen {\n  .dark {"), css.indexOf("@layer base"));
    expect(darkBlock).toContain("--canvas: #0b1120;");
    expect(darkBlock).toContain("--surface: #111a2e;");
    expect(darkBlock).toContain("--ink: #e8eef8;");
    expect(darkBlock).toContain("--muted-foreground: #93a4bf;");
    expect(darkBlock).toContain("--line: #263552;");
    expect(darkBlock).toContain("--sidebar: var(--brand);");

    // Verify primary and muted ink meet WCAG AA (>= 4.5:1) on both canvas and card surface.
    expect(contrastRatio("#0b1120", "#e8eef8")).toBeGreaterThanOrEqual(12);
    expect(contrastRatio("#111a2e", "#e8eef8")).toBeGreaterThanOrEqual(12);
    expect(contrastRatio("#0b1120", "#93a4bf")).toBeGreaterThanOrEqual(6);
    expect(contrastRatio("#111a2e", "#93a4bf")).toBeGreaterThanOrEqual(5.5);
  });

  it("keeps live document paper previews white and excludes brand sidebar and selection bar from legacy overrides", () => {
    const darkSection = css.slice(css.indexOf("DARK MODE (module 7"));
    expect(darkSection).toContain('html.dark [data-testid="document-html-preview"]');
    expect(darkSection).toContain("background-color: #ffffff;");
    expect(darkSection).toContain('[data-testid="selection-bar"][data-selected="true"]');
    expect(darkSection).toContain('aside, aside *');
  });
});
