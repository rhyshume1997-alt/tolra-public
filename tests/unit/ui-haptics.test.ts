/**
 * @vitest-environment jsdom
 * BOUNDARY (module 7, Shared UI haptics & tap feel): verifies lib/ui/haptics.ts across Android Vibration API,
 * iOS Safari switch fallback, prefers-reduced-motion suppression, desktop no-op, and UI/CSS wiring.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetHapticHelperForTests, triggerHaptic } from "@/lib/ui/haptics";

function mockMatchMedia(matchesMap: Record<string, boolean>) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: Boolean(matchesMap[query]),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe("lib/ui/haptics triggerHaptic", () => {
  beforeEach(() => {
    resetHapticHelperForTests();
    mockMatchMedia({});
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      writable: true,
      value: undefined,
    });
  });

  afterEach(() => {
    resetHapticHelperForTests();
    vi.restoreAllMocks();
  });

  it("uses navigator.vibrate with crisp durations when supported", () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, writable: true, value: vibrate });

    triggerHaptic("selection");
    triggerHaptic("light");
    triggerHaptic("medium");

    expect(vibrate).toHaveBeenNthCalledWith(1, 6);
    expect(vibrate).toHaveBeenNthCalledWith(2, 10);
    expect(vibrate).toHaveBeenNthCalledWith(3, 16);
  });

  it("suppresses haptics completely under prefers-reduced-motion: reduce", () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, writable: true, value: vibrate });
    mockMatchMedia({ "(prefers-reduced-motion: reduce)": true, "(pointer: coarse)": true });

    triggerHaptic("light");
    expect(vibrate).not.toHaveBeenCalled();
    expect(document.getElementById("tolra-haptic-switch")).toBeNull();
  });

  it("uses a single hidden inert switch label click on coarse-pointer browsers without navigator.vibrate (iOS Safari fallback)", () => {
    mockMatchMedia({ "(pointer: coarse)": true });

    triggerHaptic("light");
    const input = document.getElementById("tolra-haptic-switch") as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input?.type).toBe("checkbox");
    expect(input?.hasAttribute("switch")).toBe(true);
    expect(input?.tabIndex).toBe(-1);
    expect(input?.getAttribute("aria-hidden")).toBe("true");
    expect(input?.checked).toBe(true);

    triggerHaptic("light");
    expect(document.querySelectorAll("#tolra-haptic-switch").length).toBe(1);
    expect(input?.checked).toBe(false);
  });

  it("is a quiet no-op on desktop fine pointers without navigator.vibrate", () => {
    mockMatchMedia({ "(pointer: coarse)": false });
    triggerHaptic("light");
    expect(document.getElementById("tolra-haptic-switch")).toBeNull();
  });

  it("never throws if navigator.vibrate throws", () => {
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      writable: true,
      value: vi.fn(() => { throw new Error("blocked"); }),
    });
    expect(() => triggerHaptic("medium")).not.toThrow();
  });
});

describe("mobile-native tap feel and button haptics wiring", () => {
  const root = path.resolve(__dirname, "../..");
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");

  it("globals.css disables gray tap highlight, kills 300ms tap delay, and avoids double-scaling premium buttons", () => {
    const css = read("app/globals.css");
    expect(css).toContain("-webkit-tap-highlight-color: transparent");
    expect(css).toContain("touch-action: manipulation");
    expect(css).toContain('button:not([data-slot="button"], [data-premium-button], [aria-haspopup])');
  });

  it("shared Button, premium Button, and Sidebar nav links all trigger haptics while Sidebar keeps prefetch={false}", () => {
    const shared = read("components/ui/button.tsx");
    const premium = read("components/ui/premium/Button.tsx");
    const sidebar = read("components/sidebar.tsx");

    expect(shared).toContain('triggerHaptic(variant === "destructive" ? "medium" : "light")');
    expect(premium).toContain('data-premium-button="true"');
    expect(premium).toContain('triggerHaptic(variant === "danger" || variant === "dangerSolid" ? "medium" : "light")');
    expect(sidebar).toContain('triggerHaptic("selection")');
    expect(sidebar).toContain("prefetch={false}");
  });
});
