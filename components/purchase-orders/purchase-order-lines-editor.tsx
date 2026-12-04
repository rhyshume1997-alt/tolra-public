"use client";

/**
 * BOUNDARY (Module 4 — Purchase Orders): extracted multi-line editor and read-only line summary for Purchase Orders.
 * Inputs: editable PoLineDraft[] with onChange callback (editor), or stored StoredPoItem[] (view summary).
 * Outputs: accessible line-item rows preserving row-1 placeholders/names ("Description", "Qty", "Unit price (ex VAT)")
 * for 1-line backwards-compatibility, plus an optional "+ Add line" / remove-line control.
 * Must not change: default 1-line open state keeps identical fields/placeholders to the legacy form; never renders edit controls when disabled.
 */
import { Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { gbp } from "@/lib/money";
import {
  MAX_PO_LINES,
  type PoLineDraft,
  type StoredPoItem,
  emptyPoLine,
  nextPoLineKey,
  poItemSummaryLines,
} from "@/lib/purchase-order-lines";

type EditorProps = {
  lines: PoLineDraft[];
  onChange: (next: PoLineDraft[]) => void;
  disabled?: boolean;
  testIdPrefix?: string;
};

export function PurchaseOrderLinesEditor({ lines, onChange, disabled = false, testIdPrefix = "po-lines" }: EditorProps) {
  function updateLine(key: number, patch: Partial<Omit<PoLineDraft, "key">>) {
    onChange(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  function addLine() {
    if (disabled || lines.length >= MAX_PO_LINES) return;
    onChange([...lines, emptyPoLine(nextPoLineKey(lines))]);
  }

  function removeLine(key: number) {
    if (disabled || lines.length <= 1) return;
    onChange(lines.filter((line) => line.key !== key));
  }

  return (
    <div className="space-y-2" data-testid={testIdPrefix}>
      {lines.map((line, index) => {
        const lineTotal = Math.round((Number(line.qty) || 0) * (Number(line.unitPrice) || 0) * 100) / 100;
        return (
          <div key={line.key} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_5.5rem_8.5rem_auto] md:items-center" data-testid={`${testIdPrefix}-row-${index}`}>
            <Input
              name={index === 0 ? "description" : `description_${index}`}
              aria-label={lines.length === 1 ? "Description" : `Line ${index + 1} description`}
              maxLength={500}
              placeholder="Description"
              value={line.description}
              disabled={disabled}
              required
              onChange={(event) => updateLine(line.key, { description: event.target.value })}
            />
            <Input
              name={index === 0 ? "qty" : `qty_${index}`}
              aria-label={lines.length === 1 ? "Qty" : `Line ${index + 1} qty`}
              type="number"
              step="0.001"
              min="0"
              inputMode="decimal"
              placeholder="Qty"
              value={line.qty}
              disabled={disabled}
              required
              onChange={(event) => updateLine(line.key, { qty: event.target.value })}
            />
            <Input
              name={index === 0 ? "unit_price" : `unit_price_${index}`}
              aria-label={lines.length === 1 ? "Unit price (ex VAT)" : `Line ${index + 1} unit price (ex VAT)`}
              type="number"
              step="0.01"
              min="0"
              inputMode="decimal"
              placeholder="Unit price (ex VAT)"
              value={line.unitPrice}
              disabled={disabled}
              required
              onChange={(event) => updateLine(line.key, { unitPrice: event.target.value })}
            />
            <div className="flex items-center justify-between gap-2 md:justify-end">
              {lines.length > 1 ? (
                <span className="text-xs font-medium tabular-nums text-slate-600">{gbp(lineTotal)}</span>
              ) : null}
              {lines.length > 1 && !disabled ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Remove line ${index + 1}`}
                  onClick={() => removeLine(line.key)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
      {!disabled ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={lines.length >= MAX_PO_LINES}
            onClick={addLine}
            data-testid={`${testIdPrefix}-add`}
          >
            <Plus className="mr-1 size-3.5" /> Add line
          </Button>
          {lines.length > 1 ? <span className="text-xs text-slate-500">{lines.length} lines</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Read-only line-items table for the Purchase Order View dialog. Renders nothing when a legacy PO has no stored items. */
export function PurchaseOrderLinesView({ items }: { items?: readonly StoredPoItem[] | null }) {
  const rows = poItemSummaryLines(items);
  if (!rows.length) return null;

  return (
    <div className="space-y-1.5" data-testid="po-view-lines">
      <p className="font-semibold text-slate-900">Line items ({rows.length})</p>
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full border-collapse text-xs">
          <thead className="bg-slate-50 text-left text-slate-600">
            <tr>
              <th className="border-b px-2.5 py-1.5 font-medium">Description</th>
              <th className="border-b px-2.5 py-1.5 text-right font-medium">Qty</th>
              <th className="border-b px-2.5 py-1.5 text-right font-medium">Unit</th>
              <th className="border-b px-2.5 py-1.5 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.index} className="border-b last:border-b-0">
                <td className="px-2.5 py-1.5 align-top text-slate-900">{row.description}</td>
                <td className="px-2.5 py-1.5 text-right align-top tabular-nums text-slate-700">{row.qty}</td>
                <td className="px-2.5 py-1.5 text-right align-top tabular-nums text-slate-700">{gbp(row.unitPrice)}</td>
                <td className="px-2.5 py-1.5 text-right align-top font-medium tabular-nums text-slate-900">{gbp(row.lineTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
