"use client";

/**
 * BOUNDARY (module 2, Job Board): what changes for every row at once: a change being saved (its buttons wait), and which machines are in use or
 * paused (the machine pickers show it). Inputs: both, from the board. Outputs: `WhileSaving` and `useMachineUse`, for the parts that show them.
 * Must not change: these two are never a row's own props. A row whose props are the same is not drawn again (components/jobs/job-board-row), so
 * pressing Finish on one job redraws the waiting buttons and pickers only, not every row on the screen.
 */
import { type ReactNode, createContext, useContext } from "react";

import type { InUseRow, PausedRow } from "@/lib/machine-runs";

/** Who holds each machine now, and the machines last paused on another job, by machine id. */
export type MachineUse = { inUse: Map<string, InUseRow>; paused: Map<string, PausedRow> };

const Saving = createContext(false);
const Machines = createContext<MachineUse>({ inUse: new Map(), paused: new Map() });

/** Around the rows. `machineUse` is made in one useMemo in the page. */
export function BoardNow({ saving, machineUse, children }: { saving: boolean; machineUse: MachineUse; children: ReactNode }) {
  return <Saving.Provider value={saving}><Machines.Provider value={machineUse}>{children}</Machines.Provider></Saving.Provider>;
}

/** A button (or other control) that can't be used while a change is being saved. */
export function WhileSaving({ children }: { children: (saving: boolean) => ReactNode }) {
  return children(useContext(Saving));
}

export const useMachineUse = () => useContext(Machines);
