"use client";
/**
 * BOUNDARY (module 7, shared UI).
 * Inputs: none (reads/writes per-device localStorage preference via lib/theme-mode.ts).
 * Output: ThemeModeSync (root synchroniser, renders nothing) and ThemeToggle (icon button in Topbar).
 * Must not change: Light mode is always the default for first-time visitors and tests; never touches server state,
 * company settings, or print appearance (dark styles are scoped to @media screen in app/globals.css).
 */

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
  type ThemeMode,
  applyThemeMode,
  notifyThemeChange,
  readStoredTheme,
  saveThemeMode,
  toggleThemeMode,
} from "@/lib/theme-mode";

function useThemeMode() {
  const [mode, setMode] = useState<ThemeMode>("light");

  useEffect(() => {
    const sync = () => {
      const stored = readStoredTheme();
      applyThemeMode(stored);
      setMode(stored);
    };
    sync();

    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === THEME_STORAGE_KEY) sync();
    };
    const onThemeEvent = (event: Event) => {
      const detail = (event as CustomEvent<ThemeMode>).detail;
      const next = detail === "dark" ? "dark" : "light";
      applyThemeMode(next);
      setMode(next);
    };

    window.addEventListener("storage", onStorage);
    window.addEventListener(THEME_CHANGE_EVENT, onThemeEvent);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeEvent);
    };
  }, []);

  const toggle = () => {
    const next = toggleThemeMode(mode);
    saveThemeMode(next);
    applyThemeMode(next);
    setMode(next);
    notifyThemeChange(next);
  };

  return { mode, toggle };
}

/** Root-level client synchroniser so dark mode applies immediately on every route (including loading skeletons). */
export function ThemeModeSync() {
  useEffect(() => {
    const sync = () => {
      applyThemeMode(readStoredTheme());
    };
    sync();
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === THEME_STORAGE_KEY) sync();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return null;
}

/** Topbar icon button for switching between Light (default) and Dark mode on this device. */
export function ThemeToggle() {
  const { mode, toggle } = useThemeMode();
  const isDark = mode === "dark";
  const label = isDark ? "Switch to light mode" : "Switch to dark mode";

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={toggle}
      aria-label={label}
      aria-pressed={isDark}
      title={label}
      data-testid="theme-toggle"
      data-theme-mode={mode}
    >
      {isDark ? <Sun className="size-[18px]" strokeWidth={1.75} /> : <Moon className="size-[18px]" strokeWidth={1.75} />}
    </Button>
  );
}
