/**
 * BOUNDARY (module 7, shared UI).
 * Inputs: optional Storage handle and root HTMLElement (defaults to window.localStorage and document.documentElement).
 * Output: pure helpers for Tolra's per-device opt-in dark mode ("light" by default, toggled via "dark" class on <html>).
 * Must not change: default mode is always "light" when unset, invalid, or storage is unavailable; never reads/writes
 * database or company settings; never throws in SSR or private-browsing contexts.
 */

export const THEME_STORAGE_KEY = "tolra-theme";
export const THEME_CHANGE_EVENT = "tolra-theme-change";

export type ThemeMode = "light" | "dark";

export function parseThemeMode(raw: string | null | undefined): ThemeMode {
  return raw === "dark" ? "dark" : "light";
}

export function toggleThemeMode(current: ThemeMode): ThemeMode {
  return current === "dark" ? "light" : "dark";
}

export function readStoredTheme(storage?: Pick<Storage, "getItem"> | null): ThemeMode {
  try {
    const store = storage !== undefined ? storage : typeof window !== "undefined" ? window.localStorage : null;
    if (!store) return "light";
    return parseThemeMode(store.getItem(THEME_STORAGE_KEY));
  } catch {
    return "light";
  }
}

export function saveThemeMode(mode: ThemeMode, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    const store = storage !== undefined ? storage : typeof window !== "undefined" ? window.localStorage : null;
    store?.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or private-mode access errors; in-memory mode still applies for this session.
  }
}

export type ThemeRoot = {
  classList: Pick<DOMTokenList, "add" | "remove">;
  setAttribute?: (name: string, value: string) => void;
};

export function applyThemeMode(mode: ThemeMode, root?: ThemeRoot | null): ThemeMode {
  const target = root !== undefined ? root : typeof document !== "undefined" ? document.documentElement : null;
  if (target) {
    if (mode === "dark") {
      target.classList.add("dark");
    } else {
      target.classList.remove("dark");
    }
    target.setAttribute?.("data-theme", mode);
  }
  return mode;
}

export function notifyThemeChange(mode: ThemeMode): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_CHANGE_EVENT, { detail: mode }));
  } catch {
    // Ignore environments without CustomEvent support.
  }
}
