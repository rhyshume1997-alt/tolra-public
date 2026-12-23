/**
 * BOUNDARY (module 4, Invoices): a customer's statement of account as a PDF, in the look of the other documents (BaseDocumentPDF's styles).
 * Inputs: the figures (lib/invoices/customer-statement-figures.ts), their version, who it is addressed to, and the company printing it.
 * Output: an A4 <Document>, as many pages as the invoices need. The version goes in the file's own details: the send route looks for it there.
 * Must not change: no money maths here, every amount is printed as given; bank details are the ones an invoice prints (paymentDetailRows);
 * unallocated credit is a line of its own, never taken off the total due; the table starts below the address, however long it is.
 */
import { Document, Image, Page, Text, View } from "@react-pdf/renderer";

import { amount, companyNameLayout, money, printedTitle, styles, titleFontSize } from "@/components/pdf/BaseDocumentPDF";
import { AGED_BUCKETS } from "@/lib/aged-debtors";
import { paymentDetailRows } from "@/lib/bank-details";
import { type CompanyProfile, footerContactRows, getCompanyProfile } from "@/lib/company";
import { fmtDate } from "@/lib/dates";
import { type StatementFigures, type StatementInvoice, daysOverdue } from "@/lib/invoices/customer-statement-figures";
import { fromPence } from "@/lib/money";

export type StatementPdfData = {
  figures: StatementFigures;
  version: string;
  /** The customer's name and address lines (lib/customers customerAddressLines). */
  billTo: string[];
  company?: CompanyProfile;
  logoSrc?: string;
};

type Column = { heading: string; width?: number; left?: boolean; value: (row: StatementInvoice) => string };
const TITLE = "Statement";
/**
 * Where the other documents print it (174 from the top, in the page's own 30 of padding), but taking up room on the page: the table starts at the
 * usual 280 after a short address and moves down for a long one.
 */
const ADDRESS_BLOCK = { marginTop: 144, marginLeft: 34.5, width: 201, minHeight: 106, paddingBottom: 10 };
const pounds = (pence: number) => amount(fromPence(pence));
const day = (value: string) => (value ? fmtDate(value) : "");

/** The Credited and Refunded columns print only when an invoice has one, so each row always adds up across. */
export function statementColumns(figures: Pick<StatementFigures, "invoices" | "asAt">): Column[] {
  return [
    { heading: "Invoice", left: true, value: (row) => row.reference },
    { heading: "Date", width: 58, value: (row) => day(row.date) },
    { heading: "Due date", width: 58, value: (row) => day(row.due) || "None" },
    { heading: "Overdue", width: 54, value: (row) => { const late = daysOverdue(row, figures.asAt); return late ? `${late} day${late === 1 ? "" : "s"}` : ""; } },
    { heading: "Total", width: 60, value: (row) => pounds(row.totalPence) },
    { heading: "Paid", width: 60, value: (row) => pounds(row.paidPence) },
    ...(figures.invoices.some((row) => row.creditedPence) ? [{ heading: "Credited", width: 60, value: (row: StatementInvoice) => pounds(row.creditedPence) }] : []),
    ...(figures.invoices.some((row) => row.refundedPence) ? [{ heading: "Refunded", width: 60, value: (row: StatementInvoice) => pounds(row.refundedPence) }] : []),
    { heading: "Balance", width: 64, value: (row) => pounds(row.balancePence) },
  ];
}

const cellStyle = (column: Column, index: number) => [column.width ? { width: column.width } : { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }, index > 0 ? styles.cellLeft : {}];

export function StatementPDF({ data }: { data: StatementPdfData }) {
  const { figures } = data;
  const company = data.company ?? getCompanyProfile();
  const logo = data.logoSrc ?? company.logoSrc;
  const columns = statementColumns(figures);
  const payment = paymentDetailRows(company.bankDetails);
  const keyValues = [
    ["Date", fmtDate(figures.asAt)],
    ["Invoices", String(figures.invoices.length)],
    ["Overdue", money(fromPence(figures.overduePence))],
    ["Total due", money(fromPence(figures.totalDuePence))],
  ];
  const notes = [
    ...(figures.creditPence ? ["The credit on your account hasn't been taken off the total due."] : []),
    ...(figures.unconfirmed ? ["Some older invoices are still being checked and aren't on this statement."] : []),
    "Please check this statement and tell us if anything is missing.",
  ];
  return (
    <Document title={`${TITLE} ${figures.customer} ${figures.asAt}`} author={company.name} creator={company.name} keywords={data.version}>
      <Page size="A4" style={styles.page}>
        <Text style={[styles.companyName, companyNameLayout(company.documentName)]}>{company.documentName}</Text>
        <Text style={[styles.title, { fontSize: titleFontSize(TITLE) }]}>{printedTitle(TITLE)}</Text>
        <View style={styles.keyValueBox}>
          {keyValues.map(([label, value], index) => (
            <View key={label} style={[styles.kvRow, index > 0 ? styles.kvRowBorder : {}]}>
              <Text style={styles.kvLabel}>{label}</Text>
              <Text style={styles.kvValue}>{value}</Text>
            </View>
          ))}
        </View>
        {/* react-pdf Image: a PDF primitive, not an HTML img, so it has no alt attribute. */}
        {/* eslint-disable-next-line jsx-a11y/alt-text */}
        {logo ? <Image src={logo} style={styles.logo} /> : (
          <View style={styles.logoFallback}><Text style={styles.logoFallbackText}>{company.name}</Text></View>
        )}
        <View style={ADDRESS_BLOCK}>
          <Text style={styles.addressHeading}>Statement To:</Text>
          {data.billTo.map((line, index) => <Text key={`${line}-${index}`} style={styles.addressLine}>{line}</Text>)}
        </View>

        <View style={[styles.table, { minHeight: 0 }]}>
          <View style={styles.headRow} fixed>
            {columns.map((column, index) => <View key={column.heading} style={cellStyle(column, index)}><Text style={styles.headText}>{column.heading}</Text></View>)}
          </View>
          {figures.invoices.map((row) => (
            <View key={row.id} style={styles.row} wrap={false}>
              {columns.map((column, index) => (
                <View key={column.heading} style={cellStyle(column, index)}>
                  <Text style={column.left ? styles.descText : [styles.numText, { paddingRight: 5 }]}>{column.value(row)}</Text>
                </View>
              ))}
            </View>
          ))}
          {figures.invoices.length ? null : <View style={styles.row}><Text style={styles.descText}>No invoices to pay.</Text></View>}
        </View>

        <View style={{ flexDirection: "row", marginTop: 14, borderWidth: 0.6, borderColor: "#8c8c8c" }} wrap={false}>
          {AGED_BUCKETS.map((bucket, index) => (
            <View key={bucket.key} style={[{ flexGrow: 1, flexBasis: 0, padding: 4 }, index > 0 ? { borderLeftWidth: 0.6, borderLeftColor: "#8c8c8c" } : {}]}>
              <Text style={{ fontSize: 7.5, height: 20 }}>{bucket.label}</Text>
              <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 9 }}>{money(fromPence(figures.ageing[bucket.key]))}</Text>
            </View>
          ))}
        </View>

        <View style={styles.bottomRow} wrap={false}>
          <View style={styles.messageBlock}>
            {notes.map((line) => <Text key={line} style={{ fontSize: 8.8, marginBottom: 4 }}>{line}</Text>)}
            {payment.length ? (
              <View>
                <Text style={styles.paymentHeading}>Payment details</Text>
                {payment.map((row) => <View key={row.label} style={styles.paymentRow}><Text style={styles.paymentLabel}>{row.label}</Text><Text style={styles.paymentValue}>{row.value}</Text></View>)}
              </View>
            ) : null}
          </View>
          <View style={styles.totalsBlock}>
            <View style={styles.totalRow}><Text style={styles.totalLabel}>Overdue:</Text><Text style={styles.totalValue}>{money(fromPence(figures.overduePence))}</Text></View>
            <View style={styles.totalRow}><Text style={styles.totalLabel}>Total due:</Text><Text style={styles.totalValueBold}>{money(fromPence(figures.totalDuePence))}</Text></View>
            {figures.creditPence ? <View style={styles.totalRow}><Text style={styles.totalLabel}>Credit on account:</Text><Text style={styles.totalValue}>{money(fromPence(figures.creditPence))}</Text></View> : null}
          </View>
        </View>

        <View style={styles.footer} fixed>
          <Text style={styles.footerName}>{company.documentName}</Text>
          <View style={styles.footerCols}>
            <View>{company.addressLines.map((line, index) => <Text key={`${line}-${index}`} style={styles.footerAddress}>{line}</Text>)}</View>
            <View style={styles.footerContact}>
              {footerContactRows(company).map(([label, value]) => (
                <View key={label} style={styles.footerContactRow}><Text style={styles.footerContactLabel}>{label}</Text><Text style={styles.footerContactValue}>{value}</Text></View>
              ))}
            </View>
          </View>
        </View>
        <View style={styles.footerRule} fixed />
        <Text fixed style={{ position: "absolute", top: 787, right: 24, fontSize: 8 }} render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
      </Page>
    </Document>
  );
}
