"use client";

/**
 * BOUNDARY (Module J — Document templates): Responsive visual HTML preview of a sample document (`classic`, `modern`, or
 * `minimal`) used on mobile / iOS Safari browsers where inline `<iframe src="blob:...">` PDF previews render blank.
 *
 * Inputs: `sample` (from sampleDocument), `design` ("classic" | "modern" | "minimal"), `colour` (whether brand colour is on),
 * and `company` (logo, brandPrimary, terms, footer contacts).
 * Outputs: a crisp, read-only, single-column-safe miniature preview matching the selected design and company colours,
 * with zero network requests and zero @react-pdf/renderer bundle dependency.
 * Must not change: sample data comes only from sampleDocument(); never reads or writes database state.
 */
import { footerContactRows, type CompanyProfile } from "@/lib/company";
import type { SampleDocument } from "@/lib/document-templates/sample-documents";
import { documentTotals, fromPence, gbp, toPence } from "@/lib/money";

const MONO_ACCENT = "#111111";
const FALLBACK_BRAND = "#1e3472";

function resolveAccent(company: CompanyProfile, design: string, colour: boolean): string {
  if (design === "classic" || !colour) return MONO_ACCENT;
  return /^#[0-9a-f]{6}$/i.test(company.brandPrimary) ? company.brandPrimary.toLowerCase() : FALLBACK_BRAND;
}

function inkOn(hex: string): "#000000" | "#ffffff" {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  return lum > 0.179 ? "#000000" : "#ffffff";
}

function documentMeta(sample: SampleDocument): {
  title: string;
  number: string;
  meta: Array<[string, string]>;
  partyLabel: string;
  partyLines: string[];
  priced: boolean;
  lines: Array<{ description: string; quantity: number; unitPrice?: number }>;
  carriage: number;
  payments?: number;
} {
  switch (sample.type) {
    case "quote":
      return {
        title: "QUOTATION",
        number: sample.data.number,
        meta: [["Date", sample.data.date], ["Valid until", sample.data.validUntil ?? ""]],
        partyLabel: "Bill To",
        partyLines: sample.data.billTo,
        priced: true,
        lines: sample.data.lineItems,
        carriage: sample.data.carriage ?? 0,
      };
    case "invoice":
      return {
        title: "INVOICE",
        number: sample.data.number,
        meta: [["Date", sample.data.date]],
        partyLabel: "Bill To",
        partyLines: sample.data.billTo,
        priced: true,
        lines: sample.data.lineItems,
        carriage: sample.data.carriage ?? 0,
        payments: sample.data.payments,
      };
    case "purchase_order":
      return {
        title: "PURCHASE ORDER",
        number: sample.data.number,
        meta: [["Date", sample.data.date], ["Required by", sample.data.requiredBy ?? ""]],
        partyLabel: "Supplier",
        partyLines: sample.data.supplier,
        priced: true,
        lines: sample.data.lineItems,
        carriage: 0,
      };
    case "delivery_note":
      return {
        title: "DELIVERY NOTE",
        number: sample.data.number,
        meta: [["Ship date", sample.data.shipDate ?? ""], ["Via", sample.data.shipVia ?? ""]],
        partyLabel: "Deliver To",
        partyLines: sample.data.billTo,
        priced: false,
        lines: sample.data.items,
        carriage: 0,
      };
  }
}

export function DocumentDesignHtmlPreview({
  sample,
  company,
  design,
  colour,
}: {
  sample: SampleDocument;
  company: CompanyProfile;
  design: string;
  colour: boolean;
}) {
  const accent = resolveAccent(company, design, colour);
  const accentInk = inkOn(accent);
  const doc = documentMeta(sample);
  const logo = company.logoSrc ?? company.logoUrl;
  const totals = doc.priced
    ? documentTotals(
        doc.lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice ?? 0, vatPct: 20 })),
        doc.carriage,
        { vatEnabled: true },
      )
    : null;
  const balance = totals && doc.payments !== undefined
    ? fromPence(Math.max(0, toPence(totals.total) - toPence(doc.payments)))
    : totals?.total ?? 0;
  const contacts = footerContactRows(company);
  const isClassic = design === "classic";
  const isModern = design === "modern";
  const isMinimal = design === "minimal";

  return (
    <div
      data-testid="document-html-preview"
      data-design={design}
      className="mx-auto w-full max-w-full overflow-hidden rounded border border-slate-200 bg-white p-4 text-[11px] leading-snug text-slate-900 shadow-xs"
    >
      {/* Header */}
      <div className={`flex flex-wrap items-start justify-between gap-3 ${isClassic ? "border-b-2 border-slate-900 pb-3" : isModern ? "pb-3" : "pb-4"}`}>
        <div className="min-w-0">
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- displays in-memory data URL or org storage logo
            <img src={logo} alt={company.name} className="max-h-10 max-w-[140px] object-contain" />
          ) : (
            <p className="text-sm font-bold" style={{ color: isModern ? accent : "#111111" }}>
              {company.name}
            </p>
          )}
        </div>
        <div className="text-right">
          <p
            className={isMinimal ? "text-base font-normal tracking-[0.18em]" : "text-base font-bold tracking-tight"}
            style={{ color: isClassic ? "#111111" : accent }}
          >
            {doc.title}
          </p>
          {isMinimal ? <div className="ml-auto mt-1 h-0.5 w-8" style={{ backgroundColor: accent }} /> : null}
          <p className="mt-1 font-semibold text-slate-800">{doc.number}</p>
          {doc.meta.filter(([, v]) => Boolean(v)).map(([k, v]) => (
            <p key={k} className="text-[10px] text-slate-500">
              {k}: <span className="font-medium text-slate-800">{v}</span>
            </p>
          ))}
        </div>
      </div>

      {isModern ? <div className="mb-3 h-0.5 w-full" style={{ backgroundColor: accent }} /> : null}

      {/* Address block */}
      <div className={`my-3 grid gap-2 sm:grid-cols-2 ${isClassic ? "rounded-none border border-slate-300 p-2" : ""}`}>
        <div className="min-w-0">
          <p
            className="text-[9px] font-bold uppercase tracking-wider"
            style={{ color: isModern ? accent : "#64748b" }}
          >
            {doc.partyLabel}
          </p>
          {doc.partyLines.map((line, i) => (
            <p key={i} className="truncate text-[10px] text-slate-800">{line}</p>
          ))}
        </div>
        {company.addressLines.length ? (
          <div className="min-w-0 sm:text-right">
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">From</p>
            {company.addressLines.slice(0, 4).map((line, i) => (
              <p key={i} className="truncate text-[10px] text-slate-600">{line}</p>
            ))}
          </div>
        ) : null}
      </div>

      {/* Line items table */}
      <div className="overflow-x-auto">
        <table className={`w-full border-collapse text-left text-[10px] ${isClassic ? "border border-slate-400" : ""}`}>
          <thead>
            <tr
              style={isModern ? { backgroundColor: accent, color: accentInk } : undefined}
              className={
                isClassic
                  ? "border-b border-slate-400 bg-slate-100 font-bold text-slate-900"
                  : isMinimal
                    ? "border-b border-slate-900 font-semibold text-slate-900"
                    : "font-semibold"
              }
            >
              <th className="px-2 py-1.5">Description</th>
              <th className="px-2 py-1.5 text-right">Qty</th>
              {doc.priced ? <th className="px-2 py-1.5 text-right">Total</th> : null}
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((line, i) => (
              <tr
                key={i}
                className={
                  isClassic
                    ? "border-b border-slate-300"
                    : isMinimal
                      ? "border-b border-slate-200/80"
                      : "border-b border-slate-200"
                }
              >
                <td className="px-2 py-1.5 text-slate-800">{line.description}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{line.quantity}</td>
                {doc.priced ? (
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {gbp(line.quantity * (line.unitPrice ?? 0))}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Totals */}
      {totals ? (
        <div className="mt-3 flex justify-end">
          <div className={`w-full max-w-[190px] space-y-1 text-[10px] tabular-nums ${isClassic ? "border border-slate-400 p-2" : ""}`}>
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span>{gbp(totals.subtotal)}</span>
            </div>
            {doc.carriage ? (
              <div className="flex justify-between text-slate-600">
                <span>Carriage</span>
                <span>{gbp(totals.carriage)}</span>
              </div>
            ) : null}
            <div className="flex justify-between text-slate-600">
              <span>VAT (20%)</span>
              <span>{gbp(totals.vat)}</span>
            </div>
            <div
              className="flex justify-between border-t border-slate-300 pt-1 text-[11px] font-bold"
              style={{ color: isClassic ? "#111111" : accent }}
            >
              <span>{doc.payments !== undefined ? "Balance Due" : "Total"}</span>
              <span>{gbp(balance)}</span>
            </div>
          </div>
        </div>
      ) : null}

      {/* Footer contacts */}
      {contacts.length ? (
        <div className="mt-3 border-t border-slate-200 pt-2 text-[9px] text-slate-500">
          {contacts.slice(0, 2).map(([label, value]) => (
            <span key={label} className="mr-3 inline-block">
              <strong className="font-medium text-slate-600">{label}:</strong> {value}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
