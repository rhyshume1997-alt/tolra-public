/**
 * BOUNDARY (module 7, Shared UI): subtle tactile haptic feedback on user tap/press.
 * Inputs: HapticStyle ("light" | "medium" | "selection").
 * Outputs: triggers device haptic feedback on supported touch devices (Android Vibration API, or iOS Safari 18+ switch input fallback).
 * Must not change: zero external dependencies; strictly no-op on SSR, desktop pointers without vibration, or prefers-reduced-motion;
 * never steals focus, never alters layout or accessibility tree, and never throws.
 */

export type HapticStyle = "light" | "medium" | "selection";

const VIBRATE_MS: Record<HapticStyle, number> = {
  selection: 6,
  light: 10,
  medium: 16,
};

let iosSwitchLabel: HTMLLabelElement | null = null;

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function isCoarsePointer(): boolean {
  try {
    return typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

/**
 * Lazily creates one hidden, inert <label><input type="checkbox" switch /></label> pair for iOS Safari 18+ haptics.
 * Off-screen, aria-hidden, tabIndex=-1, pointer-events:none so it cannot affect layout, focus, or screen readers.
 */
function ensureIosSwitchLabel(): HTMLLabelElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (iosSwitchLabel && document.body.contains(iosSwitchLabel)) return iosSwitchLabel;

  const id = "tolra-haptic-switch";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.setAttribute("aria-hidden", "true");
  label.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;clip-path:inset(50%);top:0;left:0;";

  const input = document.createElement("input");
  input.id = id;
  input.type = "checkbox";
  input.setAttribute("switch", "");
  input.tabIndex = -1;
  input.setAttribute("aria-hidden", "true");

  label.appendChild(input);
  document.body.appendChild(label);
  iosSwitchLabel = label;
  return label;
}

/** Triggers a subtle haptic tap inside a user gesture. Safe to call anywhere; silently no-ops when unsupported. */
export function triggerHaptic(style: HapticStyle = "light"): void {
  if (typeof window === "undefined") return;
  if (prefersReducedMotion()) return;

  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(VIBRATE_MS[style]);
      return;
    }
  } catch {
    // Fall through cleanly if the browser blocks vibration.
  }

  if (!isCoarsePointer()) return;
  try {
    const label = ensureIosSwitchLabel();
    label?.click();
  } catch {
    // Progressive enhancement only: never break button interaction.
  }
}

/** Test-only cleanup so unit tests start with a clean DOM state. */
export function resetHapticHelperForTests(): void {
  if (iosSwitchLabel?.parentNode) iosSwitchLabel.parentNode.removeChild(iosSwitchLabel);
  iosSwitchLabel = null;
}
