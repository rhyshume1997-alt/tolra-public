/**
 * BOUNDARY (tests only): how the shared list loader and the heaviest pure functions behave as a company grows from 100 to 100,000 records.
 * Inputs: --code folder of the version to measure (default: this checkout; an older copy needs its own vitest.config.ts and node_modules),
 * --sizes a,b, --out file. Run with plain node: it starts itself again under vite-node, so the TypeScript in lib/ is read as it stands.
 * Outputs: a printed table and JSON: the fastest of a few runs of each function at each size (other work on the machine only ever makes it slower), how fast it grows (1 = in step with the records, 2 = with
 * their square), and the checks that no record is lost or repeated around the page and list limits. A failed check sets the exit code.
 * Uses made-up rows in memory only: no browser, no database, no network. Must not change: the functions are imported from lib/, never copied.
 */
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const here = path.resolve(import.meta.dirname, "../..");
if (!process.env.TOLRA_VOLUMES) {
  const code = path.resolve(arg("code", here));
  const { status } = spawnSync(path.join(here, "node_modules/.bin/vite-node"), ["--root", code, "--config", path.join(code, "vitest.config.ts"), import.meta.filename], {
    stdio: "inherit", env: { ...process.env, TOLRA_VOLUMES: JSON.stringify({ code, out: path.resolve(arg("out", path.join(here, "tests/perf/.state/volumes.json"))), sizes: arg("sizes", "100,1000,5000,10000,20000,50000,100000") }) },
  });
  process.exit(status ?? 1);
}
const run = JSON.parse(process.env.TOLRA_VOLUMES);
const SIZES = run.sizes.split(",").map(Number);
const LIMITS = [999, 1000, 1001, 1999, 2000, 19_999, 20_000, 20_001];
/** A function slower than this at one size is not tried at a larger one. */
const GIVE_UP_MS = 6_000;

// ----- the code under test: a file this version has not got is left out, and said so ---------------------------------------------------
const missing = [];
const load = async (name) => { for (const end of ["ts", "tsx"]) if (existsSync(path.join(run.code, `${name}.${end}`))) return await import(/* @vite-ignore */ path.join(run.code, `${name}.${end}`)); missing.push(name); return {}; };
const names = { all: "lib/fetch-all", lookup: "lib/list-lookup", archive: "lib/archive", filter: "lib/list-filter", board: "lib/jobs/board-filters", rows: "lib/jobs/board-rows", tab: "lib/jobs/board-tab", toJob: "lib/jobs/row-to-job", flow: "lib/job-flow", invoice: "lib/invoices/invoice-model",
  phase: "lib/invoice-phase-filters", aged: "lib/aged-debtors", totals: "lib/invoice-list-totals", statement: "lib/invoices/customer-statement-figures", owe: "lib/receivables", quote: "lib/quote-status", cards: "lib/quotes/card-groups", versions: "lib/quote-versions", tiles: "lib/dashboard-tile-figures",
  charts: "lib/dashboard-analytics", metrics: "lib/overview-metrics", numbers: "lib/numbers", schedule: "lib/machine-schedule", live: "lib/schedule-live", join: "lib/customers/join" };
const m = {}; for (const [key, name] of Object.entries(names)) m[key] = await load(name);

// ----- made-up rows, the same on every run -----------------------------------------------------------------------------------------------
const DAY = 86_400_000, NOW = new Date(), TODAY = NOW.toISOString().slice(0, 10);
let seed = 7; const rand = () => { seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = (list) => list[Math.floor(rand() * list.length)];
const dayFrom = (offset) => new Date(NOW.getTime() + offset * DAY).toISOString().slice(0, 10);
const id = (kind, i) => `${kind}0000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const people = Array.from({ length: 400 }, (_, i) => `Example Customer ${i + 1} Ltd`);
const MACHINES = Array.from({ length: 8 }, (_, i) => ({ id: id("mach", i), name: `Machine ${i + 1}`, active: true, hoursPerDay: 8, workingDays: [1, 2, 3, 4, 5], type: "CNC" }));
/** Newest first, over four years; about 60 are still open whatever the size, as in a real shop. */
const age = (i, n) => Math.floor((i / n) * 1_460);
function makeJobs(n) {
  return Array.from({ length: n }, (_, i) => {
    const old = age(i, n), open = i < 60, done = !open || i % 6 === 0;
    return { id: id("jobs", i), job_no: `J-${10_000 + i}`, customer: pick(people), description: "Turned bush, 20 mm", specification: "Example only", stage: done ? "complete" : pick(["material", "machining", "inspection"]), status: i % 97 === 0 ? "cancelled" : "on_track", due_date: dayFrom(14 - old), date_required: dayFrom(14 - old),
      date_received: dayFrom(-old - 5), started_at: i % 3 || done ? `${dayFrom(-old - 3)}T08:00:00Z` : null, finished_at: done ? `${dayFrom(-old)}T15:00:00Z` : null, inspected_at: done && !open ? `${dayFrom(-old)}T16:00:00Z` : null, drawings: [`DRG-${i}.pdf`], quantity_required: 10 + (i % 50), is_internal: i % 40 === 0, created_at: `${dayFrom(-old - 5)}T08:00:00Z` };
  });
}
function makeInvoices(n) {
  return Array.from({ length: n }, (_, i) => {
    const old = age(i, n), subtotal = Math.round(rand() * 900_000) / 100 + 10, vat = Math.round(subtotal * 20) / 100, total = Math.round((subtotal + vat) * 100) / 100, status = i % 50 === 0 ? "draft" : i % 61 === 0 ? "void" : old > 60 && i % 23 ? "paid" : "sent";
    const paid = status === "paid" ? total : i % 7 === 0 && status === "sent" ? Math.round(total * 30) / 100 : 0;
    return { id: id("invo", i), invoice_ref: `INV-${10_000 + i}`, customer: pick(people), status, subtotal, vat, total, amount_paid: paid, credited_amount: 0, refunded_amount: 0, payment_unverified: false, invoice_date: dayFrom(-old), due_date: dayFrom(30 - old), paid_at: status === "paid" ? `${dayFrom(28 - old)}T10:00:00Z` : null, created_at: `${dayFrom(-old)}T09:00:00Z`, job_id: id("jobs", i) };
  });
}
const invoiceBase = (r) => ({ id: r.id, reference: r.invoice_ref, customer: r.customer, amount: r.total, subtotal: r.subtotal, vatAmount: r.vat, rawStatus: r.status, date: r.invoice_date, dueDate: r.due_date, carriage: 0, vatEnabled: true, carriageVat: true, credited: 0, refunded: 0, amountPaid: r.amount_paid, paidAt: r.paid_at ?? undefined, createdAt: r.created_at });
function makeQuotes(n) {
  return Array.from({ length: n }, (_, i) => {
    const old = age(i, n), status = old < 20 ? pick(["draft", "sent", "accepted"]) : pick(["accepted", "accepted", "rejected", "sent", "superseded"]);
    return { id: id("quot", i), quote_ref: `QUO-${10_000 + i}`, customer: pick(people), status, valid_until: dayFrom(30 - old), total_value: Math.round(rand() * 900_000) / 100, vat_enabled: true, sent_at: status === "draft" ? null : `${dayFrom(-old)}T09:00:00Z`, accepted_at: status === "accepted" ? `${dayFrom(5 - old)}T09:00:00Z` : null, created_at: `${dayFrom(-old)}T09:00:00Z`, previous_version_id: status !== "superseded" && i % 30 === 0 && i + 1 < n ? id("quot", i + 1) : null, version: 1 };
  });
}
const quoteView = (r) => ({ id: r.id, ref: r.quote_ref, customer: r.customer, value: r.total_value, rawStatus: r.status, status: m.quote.effectiveQuoteStatus ? m.quote.effectiveQuoteStatus(r.status, r.valid_until, TODAY) : r.status, validUntil: r.valid_until, sentAt: r.sent_at ?? undefined, date: r.created_at.slice(0, 10), previousVersionId: r.previous_version_id });
function makeBookings(n) {
  return Array.from({ length: n }, (_, i) => {
    const live = i < 150, start = live ? 15 - Math.floor(i / 6) : -age(i, n) - 10;
    return { id: id("book", i), machineId: MACHINES[i % MACHINES.length].id, jobId: id("jobs", i), jobNo: `J-${10_000 + i}`, customer: pick(people), startAt: `${dayFrom(start)}T08:00:00Z`, estimatedHours: 2 + (i % 14), hoursDone: live ? 0 : 2 + (i % 14), status: live ? "booked" : "complete", dayPlan: null, notes: "" };
  });
}

// ----- the loader: an in-memory server that answers like the database API ------------------------------------------------------------------
/** `cap`: rows per answer at most. Counts the requests, and the rounds (requests that had to wait for an earlier answer). `onRequest`: a change made by someone else meanwhile. */
function server(rows, cap = 1_000, onRequest = () => undefined) {
  const seen = { requests: 0, rounds: 0, sent: 0 }; let open = 0;
  return { seen, page: (from, to) => {
    if (!open) seen.rounds += 1;
    open += 1; seen.requests += 1; onRequest(seen.requests, rows);
    const data = rows.slice(from, Math.min(to + 1, from + cap)); seen.sent += data.length;
    return new Promise((resolve) => setImmediate(() => { open -= 1; resolve({ data, error: null }); }));
  } };
}
const checks = [];
const check = (what, at, ok, note = "") => { checks.push({ what, at, ok: Boolean(ok), note }); };
/** Every id in `want`, once each and in that order. */
const sameIds = (got, want) => got.length === want.length && got.every((row, i) => row.id === want[i].id);
const sameSet = (got, want) => { const ids = new Set(got.map((r) => r.id)); return got.length === want.length && ids.size === want.length && want.every((r) => ids.has(r.id)); };
const pence = (pounds) => Math.round(pounds * 100);

const loader = [];
// The smaller server first: the loader remembers, for as long as a tab is open, the most rows an answer has held, and a tab only ever talks to one server.
for (const [label, cap, options] of [["server gives 500 at a time", 500, { maxRows: 1_000_000 }], ["usual limit", 1_000, {}], ["no limit", 1_000, { maxRows: 1_000_000 }], ["one page at a time", 1_000, { maxRows: 1_000_000, concurrency: 1 }]]) for (const n of LIMITS) {
  const rows = makeJobs(n), max = m.all.MAX_LIST_ROWS ?? 20_000;
  const s = server(rows, cap), got = await m.all.fetchAll(s.page, options), want = options.maxRows ? rows : rows.slice(0, max);
  check(`fetchAll, ${label}: every row once, in order`, n, sameIds(got.rows, want), `${got.rows.length} rows, ${s.seen.requests} requests in ${s.seen.rounds} rounds`);
  if (!options.maxRows) check("fetchAll: says so when rows were left out", n, n <= max || got.truncated, `truncated: ${got.truncated}`);
  if (!options.maxRows && n === max && got.truncated) loader.push({ note: `exactly ${n} rows: all of them are given, yet the answer says some were left out` });
}
// Someone else adds or removes a record while the list is being read. The ones that were there all along must all be in the answer.
for (const n of [2_500, 6_500]) for (const [what, change] of [["adds one at the top", (rows) => rows.unshift({ ...rows[0], id: id("newj", 1) })], ["removes one already read", (rows) => rows.splice(10, 1)], ["removes the last one", (rows) => rows.pop()]]) for (const at of [2, 3, 6]) {
  const rows = makeJobs(n), before = [...rows]; let changed = false;
  const s = server(rows, 1_000, (count) => { if (count === at) { change(rows); changed = true; } });
  const got = await m.all.fetchAll(s.page, { maxRows: 1_000_000 }), ids = new Set(got.rows.map((r) => r.id)), still = new Set(rows.map((r) => r.id));
  const lost = before.filter((r) => still.has(r.id) && !ids.has(r.id)).length;
  // Paging by position cannot promise this for a removal, so it is reported, not failed; an addition must never lose a row.
  if (changed) { const note = `${n} rows, at request ${at}: ${lost} lost, ${got.rows.length - ids.size} repeated`; if (what.startsWith("removes one")) loader.push({ note: `someone ${what}: ${note}` }); else check(`fetchAll while someone ${what}`, n, !lost && got.rows.length === ids.size, note); }
}

// ----- the pure functions: [name, rows it starts from, what to run, what must be true of the answer] ---------------------------------------
const byName = { name: (r) => r.customer, date: (r) => r.date ?? r.due_date };
const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
const machinesOf = (job) => { const i = Number(job.id.slice(-12)); return i % 5 === 0 ? [] : i % 7 === 0 ? [MACHINES[i % 8], MACHINES[(i + 1) % 8]].map((x) => ({ machine_id: x.id, name: x.name })) : [{ machine_id: MACHINES[i % 8].id, name: MACHINES[i % 8].name }]; };
const invoicePhase = (r) => m.archive.phaseOf({ final: m.phase.isFinalInvoice(r.rawStatus), finalDate: r.paidAt || r.date }, undefined, 3);
const cases = [
  ["jobs: read a row (rowToJob)", "jobRows", (d) => d.map(m.toJob.rowToJob), (out, d) => sameIds(out, d)],
  ["jobs: keep the ones that did not change (keepSameJobs)", "jobPairs", ([a, b]) => m.rows.keepSameJobs(a, b), (out, [a]) => out === a],
  ["jobs: which tab each is on", "jobs", (d) => d.filter((j) => m.tab.boardTabOf(j, undefined, 3, false) === "active").concat(d.filter((j) => m.tab.boardTabOf(j, undefined, 3, false) === "done"), d.filter((j) => m.tab.boardTabOf(j, undefined, 3, false) === "archived")), sameSet],
  ["jobs: dashboard filter (overdue)", "jobs", (d) => d.filter((j) => m.filter.jobMatchesFilter("overdue", j, TODAY)), (out, d) => out.length === d.filter((j) => !j.finished_at && !j.cancelled && (j.date_required || j.due_date) < TODAY).length],
  ["jobs: group by machine", "jobs", (d) => m.board.buildJobBoardSections("machine", d, machinesOf), (out, d) => new Set(out.flatMap((s) => s.jobs.map((j) => j.id))).size === d.length && out.reduce((s, x) => s + x.jobs.length, 0) === d.reduce((s, j) => s + Math.max(1, machinesOf(j).length), 0)],
  ["jobs: export rows", "jobs", (d) => m.board.buildJobExportRows(d, { filesByJob: null, isPaused: () => false, failedUndecided: () => false, problemIds: new Set() }), (out, d) => out.length === d.length && out.every((r, i) => r["Job No"] === d[i].job_no)],
  ["jobs: average time", "jobs", (d) => m.board.averageJobDays(d)],
  ["jobs: dashboard counts (jobsByStatus)", "jobs", (d) => m.charts.jobsByStatus(d, TODAY), (out, d) => out.notStarted + out.running + out.waiting === d.filter((j) => m.flow.isOpenJob(j)).length],
  ["lists: newest first", "invoices", (d) => m.lookup.newestFirst([...d].reverse(), byName), (out, d) => sameSet(out, d) && out.every((r, i) => !i || out[i - 1].date >= r.date)],
  ["lists: one customer and dates", "invoices", (d) => m.lookup.inLookup(d, { name: m.lookup.nameKey(people[3]), from: dayFrom(-700), to: TODAY }, byName), (out, d) => sameIds(out, d.filter((r) => r.customer === people[3] && r.date >= dayFrom(-700) && r.date <= TODAY))],
  ["lists: names to pick from", "invoices", (d) => m.lookup.nameOptions(d, d, byName), (out, d) => out.reduce((s, o) => s + o.count, 0) === d.length],
  ["invoices: work out status and balance", "invoiceBases", (d) => d.map((r) => m.invoice.deriveInvoiceRow(r, TODAY)), sameIds],
  ["invoices: Open, Done and Archived", "invoices", (d) => ["open", "done", "archived"].flatMap((p) => d.filter((r) => invoicePhase(r) === p)), sameSet],
  ["invoices: aged debtors", "invoices", (d) => m.aged.agedDebtors(d, TODAY), (out, d) => out.totalPence === d.reduce((s, r) => s + (r.rawStatus === "sent" ? pence(r.amount) - pence(r.amountPaid) : 0), 0)],
  ["invoices: totals under the list", "invoices", (d) => m.totals.compactInvoiceTotals(d), (out, d) => out.count === d.length && pence(out.gross) === d.reduce((s, r) => s + (r.rawStatus === "void" ? 0 : pence(r.amount)), 0)],
  ["invoices: late payers", "invoices", (d) => m.invoice.computeLatePayers(d)],
  ["invoices: trends over 12 months", "invoices", (d) => m.invoice.computeInvoiceTrends(d, { from: dayFrom(-365), to: TODAY })],
  ["invoices: drafts waiting", "invoices", (d) => m.filter.draftInvoiceCounts(d, TODAY, (r) => invoicePhase(r) === "archived"), (out, d) => out.total === d.filter((r) => r.rawStatus === "draft").length],
  ["invoices: customer statement", "invoiceRows", (d) => m.statement.statementInvoices(d)],
  ["dashboard: money owed", "invoiceRows", (d) => m.tiles.moneyTilesFromRows(d, TODAY), (out, d) => pence(out.moneyOwed) === d.reduce((s, r) => s + (r.status === "sent" ? pence(r.total) - pence(r.amount_paid) : 0), 0)],
  ["dashboard: invoiced by month", "invoiceRows", (d) => m.metrics.invoicedByMonth(d, [], months), (out, d) => [...out.values()].reduce((s, v) => s + pence(v), 0) === d.reduce((s, r) => s + (["draft", "void"].includes(r.status) || !months.includes(r.invoice_date.slice(0, 7)) ? 0 : pence(r.total) - pence(r.vat)), 0)],
  ["dashboard: biggest customers", "invoiceRows", (d) => m.metrics.topCustomersInvoiced(d, [], dayFrom(-365))],
  ["numbers: share of each customer", "invoiceRows", (d) => m.numbers.customerConcentration(d, [], { start: dayFrom(-365), end: dayFrom(1) })],
  ["quotes: figures on the tiles", "quoteRows", (d) => m.quote.quoteTileFigures(d, TODAY, () => false), (out, d) => Object.values(out.byStatus).reduce((s, b) => s + b.count, 0) === d.length],
  ["quotes: dashboard tiles", "quoteRows", (d) => m.tiles.quoteTilesFromRows(d, [], [], { today: TODAY, monthStart: `${TODAY.slice(0, 7)}-01`, ninetyDaysAgo: dayFrom(-90) }), (out, d) => out.acceptedQuotes === d.filter((r) => r.status === "accepted").length],
  ["quotes: status counts", "quotes", (d) => m.filter.quoteLegend(d, null, TODAY, () => true, "all"), (out, d) => Object.values(out.counts).reduce((s, c) => s + c, 0) === d.length],
  ["quotes: cards by status", "quotes", (d) => m.cards.cardGroups(d, ["draft", "sent", "accepted", "rejected", "expired", "superseded"], 100), (out) => out.flatMap((g) => g.items).length <= 100],
  ["quotes: cards by status, all of them", "quotes", (d) => m.cards.cardGroups(d, ["draft", "sent", "accepted", "rejected", "expired", "superseded"], d.length).flatMap((g) => g.items), sameSet],
  ["quotes: versions of one quote", "quotes", (d) => m.versions.versionChain(d, d[0]), (out, d) => out.length === (d[0].previousVersionId ? 2 : 1)],
  ["customers: same name twice", "customers", (d) => m.join.duplicateGroups(d), (out, d) => [...out.values()].flat().length <= d.length],
  ["schedule: work out every booking", "bookings", (d) => m.schedule.scheduleAll(d, MACHINES, NOW), sameIds],
  ["schedule: finished jobs' bookings", "bookingsAndJobs", ([b, j]) => m.schedule.completeFinishedJobBookings(b, j), (out, [b]) => sameIds(out, b)],
  ["schedule: every machine's next free time", "scheduled", (d) => MACHINES.map((x) => m.schedule.machineStatus(x, d, NOW))],
  ["schedule: clashes for one booking", "scheduled", (d) => m.schedule.findOverlaps(MACHINES[0], d, NOW, new Date(NOW.getTime() + 3 * DAY)), (out, d) => sameIds(out, d.filter((b) => b.machine.id === MACHINES[0].id && b.status !== "complete" && b.start < new Date(NOW.getTime() + 3 * DAY) && b.finish > NOW))],
];
function data(n) {
  seed = 7; const kept = {}; const once = (key, make) => () => (kept[key] ??= make());
  const d = {
    jobRows: once("jobRows", () => makeJobs(n)), jobs: once("jobs", () => d.jobRows().map(m.toJob.rowToJob)), jobPairs: once("jobPairs", () => [d.jobs(), d.jobRows().map((r) => m.toJob.rowToJob({ ...r, drawings: [...r.drawings] }))]),
    invoiceRows: once("invoiceRows", () => makeInvoices(n)), invoiceBases: once("invoiceBases", () => d.invoiceRows().map(invoiceBase)), invoices: once("invoices", () => d.invoiceBases().map((r) => m.invoice.deriveInvoiceRow(r, TODAY))),
    quoteRows: once("quoteRows", () => makeQuotes(n)), quotes: once("quotes", () => d.quoteRows().map(quoteView)), customers: once("customers", () => Array.from({ length: n }, (_, i) => ({ id: id("cust", i), name: `Example ${i % 11 ? i : i + 1} Ltd`, email: "" }))),
    bookings: once("bookings", () => makeBookings(n)), bookingsAndJobs: once("bookingsAndJobs", () => [d.bookings(), d.jobs().map((j) => ({ id: j.id, finishedAt: j.finished_at, cancelled: j.cancelled }))]), scheduled: once("scheduled", () => m.schedule.scheduleAll(d.bookings(), MACHINES, NOW)),
  };
  return d;
}
/** A function an older version has not got is left out, never counted as a failure. */
const gone = (error) => /is not a function/.test(String(error?.message)) && missing.length > 0;
const failed = new Map(), absent = new Set(), fell = (name, error, at) => { if (gone(error)) absent.add(name); else failed.set(name, `${at} rows: ${String(error?.message ?? error).slice(0, 160)}`); };
for (const n of LIMITS) { const d = data(n); for (const [name, from, fn, right] of cases) if (right) try { check(name, n, right(fn(d[from]()), d[from]())); } catch (error) { fell(name, error, n); } }

const times = new Map(cases.map(([name]) => [name, {}])); times.set("fetchAll: reading and joining the pages", {});
const fastest = (xs) => Math.min(...xs);
for (const n of SIZES) {
  const d = data(n);
  { const rows = d.jobRows(), took = []; let s; for (let i = 0; i < 3; i++) { s = server(rows); const t = performance.now(); await m.all.fetchAll(s.page, { maxRows: 1_000_000 }); took.push(performance.now() - t); }
    times.get("fetchAll: reading and joining the pages")[n] = fastest(took); loader.push({ size: n, ...s.seen, note: `${n} rows: ${s.seen.requests} requests in ${s.seen.rounds} rounds, ${s.seen.sent - n} rows sent twice` }); }
  for (const [name, from, fn] of cases) {
    const seen = times.get(name), last = Object.values(seen).at(-1); if (last > GIVE_UP_MS || failed.has(name) || absent.has(name)) continue;
    try { const input = d[from](), took = []; for (let i = 0; i < 5; i++) { const t = performance.now(); fn(input); took.push(performance.now() - t); if (took[0] > 1_500) break; } seen[n] = fastest(took); } catch (error) { fell(name, error, n); }
  }
}
/** The power of the size the time grows with, between the largest size and one about ten times smaller; null when too short to tell. */
const growth = (seen) => { const got = SIZES.filter((n) => seen[n] !== undefined), top = got.at(-1), low = got.filter((n) => n <= top / 5).at(-1); return low && seen[low] > 0.05 && seen[top] > 1 ? Math.log(seen[top] / seen[low]) / Math.log(top / low) : null; };
const table = [...times].filter(([name]) => !absent.has(name)).map(([name, seen]) => ({ name, ...Object.fromEntries(SIZES.map((n) => [n, seen[n] === undefined ? null : Number(seen[n].toFixed(2))])), growth: growth(seen) === null ? null : Number(growth(seen).toFixed(2)) })).sort((a, b) => (b[SIZES.at(-1)] ?? 0) - (a[SIZES.at(-1)] ?? 0));
console.log("Milliseconds at each number of records"); console.table(table);
console.log("The list loader"); for (const l of loader) console.log(` - ${l.note}`);
const bad = checks.filter((c) => !c.ok);
console.log(`${checks.length - bad.length} of ${checks.length} checks passed`); for (const c of bad) console.log(` FAILED ${c.what} at ${c.at} ${c.note}`);
for (const [name, why] of failed) console.log(` could not run: ${name} (${why})`); if (absent.size) console.log(` not in this version: ${[...absent].join(", ")}`);
writeFileSync(run.out, JSON.stringify({ code: run.code, sizes: SIZES, table, loader, checks, failed: Object.fromEntries(failed), absent: [...absent] }));
process.exit(bad.length || failed.size ? 1 : 0);
