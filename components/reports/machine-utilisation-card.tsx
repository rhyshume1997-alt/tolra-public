"use client";

/**
 * Machine utilisation card: actual recorded cutting hours (`machine_runs`) against each active machine's configured shift capacity
 * (`hours_per_day` x elapsed working days in the period). Machines without configured capacity or inactive machines with historical
 * runs show actual hours only (no percentage, excluded from fleet utilisation %). Export: one row per machine. No cost.
 * Must not change: calculation rules live in lib/reports/machine-utilisation.ts.
 */
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { exportSpreadsheet } from "@/lib/export-records";
import type { MachineUtilisationReport, MachineUtilisationRow } from "@/lib/reports/machine-utilisation";
import type { SheetColumn } from "@/lib/spreadsheet";

const COLUMNS: SheetColumn<MachineUtilisationRow>[] = [
  { header: "Machine", type: "text", value: (r) => r.label },
  { header: "Actual run hours", type: "number", value: (r) => r.actualHours },
  { header: "Available shift hours", type: "number", value: (r) => r.availableHours },
  { header: "Utilisation %", type: "number", value: (r) => r.utilisationPercent },
];

export function MachineUtilisationCard({ data }: { data: MachineUtilisationReport }) {
  return (
    <div className="space-y-3">
      {!data.rows.length ? (
        <p className="text-sm text-slate-500">No active machines or recorded machine runs in this period.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              {["Machine", "Actual (h)", "Available (h)", "Utilisation %"].map((h) => (
                <TableHead key={h}>{h}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((r) => (
              <TableRow key={r.machineId} data-testid="utilisation-row">
                <TableCell>{r.label}</TableCell>
                <TableCell>{r.actualHours.toFixed(2)}</TableCell>
                <TableCell>{r.availableHours === null ? "–" : r.availableHours.toFixed(2)}</TableCell>
                <TableCell>{r.utilisationPercent === null ? "–" : `${r.utilisationPercent.toFixed(1)}%`}</TableCell>
              </TableRow>
            ))}
            <TableRow data-testid="utilisation-total">
              <TableCell>Fleet total</TableCell>
              <TableCell>{data.actualHours.toFixed(2)}</TableCell>
              <TableCell>{data.availableHours > 0 ? data.availableHours.toFixed(2) : "–"}</TableCell>
              <TableCell>{data.fleetUtilisationPercent === null ? "–" : `${data.fleetUtilisationPercent.toFixed(1)}%`}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      )}
      <p className="text-xs text-slate-500">
        Recorded machine runs clipped to the selected period (overlapping runs on one machine counted once; bench runs excluded). Available shift hours use each active machine&apos;s hours/day across elapsed working days since the later of the period start or when the machine was added (UK calendar, including today). Overtime, weekend or lights-out runs can exceed 100% of standard shift capacity. Fleet % leaves out inactive or unconfigured machines.
      </p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          className="min-h-11"
          disabled={!data.rows.length}
          onClick={() => void exportSpreadsheet("csv", "Machine utilisation", COLUMNS, data.rows)}
        >
          Download CSV
        </Button>
        <Button
          variant="outline"
          className="min-h-11"
          disabled={!data.rows.length}
          onClick={() => void exportSpreadsheet("xlsx", "Machine utilisation", COLUMNS, data.rows)}
        >
          Download Excel
        </Button>
      </div>
    </div>
  );
}
