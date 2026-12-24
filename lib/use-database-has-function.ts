"use client";

/**
 * BOUNDARY (shared, database features): whether a function a proposal adds is in the database yet.
 * Inputs: its name, and whether the screen needs to know. Outputs: true once the database has said yes; false while asking, before the update
 * is applied and after a failed question. Must not change: a button that needs the function shows only on true.
 */
import { useEffect, useState } from "react";

import { type ProbedFunction, databaseHasFunction } from "@/lib/db-features";

export function useDatabaseHasFunction(name: ProbedFunction, enabled = true): boolean {
  const [present, setPresent] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void databaseHasFunction(name).then((value) => { if (active) setPresent(value); });
    return () => { active = false; };
  }, [name, enabled]);
  return enabled && present;
}
