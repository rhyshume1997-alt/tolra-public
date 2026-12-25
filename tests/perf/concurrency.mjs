/**
 * BOUNDARY (tests only): many made-up people using Tolra at once, against the disposable LOCAL database only.
 * Inputs: --people 1,10,25,50,100, --seconds 20, --think 3,9 (seconds a person looks at a page before opening the next), --large 0.05 (share of
 * the people who work in the 100,000-job company, default 0), --order newest|id ("newest", the default, asks as the app does now: long lists newest first
 * then id, and only the delivery notes and runs a page needs; "id" asks for the same pages the way the app did before), --out file. Logins come from tests/perf/.state/*.json (written by seed.ts).
 * Outputs: for each number of people the time to answer every read of a page (median, 95th percentile), the same per request, errors by code, and
 * how many answers held anything that is not that person's own company's. Signs its own sessions out at the end.
 * Must not change: it refuses any address that isn't loopback, it only reads (GET, HEAD and STABLE functions), and an answer from the wrong company
 * makes the run fail. Every list asks for organization_id so each row can be checked. A figure (a function's answer or a count) has no company on it, so
 * it is compared with what the same person got alone, before the others started.
 * The machine is shared: timings under load are a guide, not a promise.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const { Client } = createRequire(import.meta.url)("pg");
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const root = path.join(import.meta.dirname, "../..");
const env = Object.fromEntries(readFileSync(path.join(root, ".env.test.local"), "utf8").split("\n").filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const base = new URL(env.TEST_SUPABASE_URL);
if (base.hostname !== "127.0.0.1" || new URL(env.TEST_DATABASE_URL).hostname !== "127.0.0.1") throw new Error("loopback backend only");
const levels = arg("people", "1,10,25,50,100").split(",").map(Number), seconds = Number(arg("seconds", "20")), largeShare = Number(arg("large", "0"));
const [thinkMin, thinkMax] = arg("think", "3,9").split(",").map(Number), newest = arg("order", "newest") !== "id";

// The local gateway holds 512 connections (two for each request), so more than 200 at once would time its limit and not the database. Waiting for one counts.
const agent = new http.Agent({ keepAlive: true, maxSockets: 200 });
function call(method, url, token, body) {
  return new Promise((resolve) => {
    const headers = { apikey: env.TEST_SUPABASE_ANON_KEY, "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }), ...(method === "HEAD" && { prefer: "count=exact" }) };
    const req = http.request({ host: base.hostname, port: base.port, method, path: url, headers, agent }, (res) => {
      const parts = [];
      res.on("data", (d) => parts.push(d));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString("utf8"), count: res.headers["content-range"]?.split("/")[1] }));
    });
    req.setTimeout(30_000, () => req.destroy(new Error("no answer in 30 s")));
    req.on("error", (e) => resolve({ status: 0, text: e.message }));
    req.end(body && JSON.stringify(body));
  });
}

// ----- what each page reads (the app's own filters and columns; organization_id added so each row can be checked) ------------------------------
const END = JSON.parse(readFileSync(path.join(import.meta.dirname, ".state/scale.json"), "utf8")).endDay;
const daysBack = (n) => new Date(Date.parse(`${END}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const monday = daysBack((new Date(`${END}T00:00:00Z`).getUTCDay() + 6) % 7);
const NEWEST = { jobs: "created_at.desc,id.asc", quotes: "created_at.desc,id.asc", invoices: "created_at.desc,id.asc", delivery_notes: "delivery_date.desc,id.asc", job_inspections: "inspected_at.desc,id.asc" };
const byId = (table) => (newest && NEWEST[table]) || "id.asc";
const list = (table, columns, filter = "", order = byId(table)) => ({ kind: "list", table, url: `/rest/v1/${table}?select=${columns === "*" ? "*" : `${columns},organization_id`}${filter && `&${filter}`}&order=${order}` });
/** Only the first answer, as many rows as the server gives (the board's inspections and reworks). */
const first = (table, columns, order) => ({ ...list(table, columns, "", order), firstOnly: true });
const count = (table, filter) => ({ kind: "count", url: `/rest/v1/${table}?select=*&${filter}` });
const rpc = (name, args = "") => ({ kind: "figure", url: `/rest/v1/rpc/${name}${args && `?${args}`}` });
const today = END, monthStart = `${END.slice(0, 7)}-01`, nextMonday = new Date(Date.parse(`${monday}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
/** The first day of the dashboard's six months. */
const since = new Date(Date.UTC(Number(END.slice(0, 4)), Number(END.slice(5, 7)) - 6, 1)).toISOString().slice(0, 10);
const RUN = "id,machine_id,started_at,ended_at,end_reason,ended_by";
const notCancelled = "or=(status.is.null,status.neq.cancelled,finished_at.not.is.null)";
const names = ["rfqs", "quotes", "sales_orders", "invoices", "jobs", "delivery_notes", "credit_notes"];
const PAGES = {
  dashboard: [
    list("quotes", "id,quote_ref,customer,status,valid_until,sent_at", "status=in.(draft,sent)"), list("record_archive_state", "record_id", "record_table=eq.quotes&state=eq.archived", "record_id.asc"),
    list("invoices", "id,invoice_ref,customer,total,vat,vat_enabled,status,amount_paid,credited_amount,refunded_amount,due_date,payment_unverified,created_at", "or=(status.is.null,status.neq.paid)"),
    list("record_archive_state", "record_id", "record_table=eq.invoices&state=eq.archived", "record_id.asc"),
    list("jobs", "id,job_no,customer,status,stage,started_at,finished_at,inspected_at,date_required,due_date", "or=(finished_at.is.null,inspected_at.is.null,stage.eq.rework)"),
    list("delivery_notes", "id,dn_number,customer,status,invoice_id,delivery_date,created_at,updated_at", `status=in.(awaiting,despatched,delivered,signed)${newest ? "&or=(invoice_id.is.null,status.eq.awaiting)" : ""}`),
    list("rfqs", "id,customer,description,status,created_at,quotes(id,organization_id)", "status=eq.clarification"), list("job_problems", "id,job_id,reason,note,reported_at,jobs(job_no,customer,status,finished_at)", "status=eq.open"),
    list("purchase_orders", "id,po_ref,po_number,supplier,status,expected_delivery,received_at", "expected_delivery=not.is.null&status=not.in.(draft,received,cancelled)&received_at=is.null"),
    list("invoices", "id,customer,job_id,status,subtotal,vat,carriage,total,invoice_date,created_at", `or=(invoice_date.gte.${since},and(invoice_date.is.null,created_at.gte.${since}))`),
    list("invoices", "id,customer,total,status,paid_at,invoice_date,created_at,payment_unverified", `status=eq.paid&paid_at=gte.${since}`),
    list("invoice_payments", "amount,paid_on", `paid_on=gte.${since}`), list("credit_notes", "id,customer,status,vat,total,credit_date", `status=eq.issued&credit_date=gte.${since}`),
    list("jobs", "id,finished_at,date_required,due_date,job_machines(job_id,estimated_hours,organization_id)", `finished_at=gte.${since}`), list("job_inspections", "job_id,result,inspected_at", `inspected_at=gte.${since}`),
    list("machine_runs", "id,job_id,machine_id,started_at,ended_at", `or=(ended_at.is.null,ended_at.gte.${since})`), list("machines", "id,name,hours_per_day,working_days", "", "name.asc"),
    list("machine_bookings", "id,machine_id,start_at,estimated_hours", `start_at=gte.${monday}&start_at=lt.${nextMonday}`),
    rpc("dashboard_open_quotes", `p_today=${today}`), rpc("dashboard_quotes_sent", `p_since=${monthStart}`), rpc("dashboard_quotes_won", `p_since=${monthStart}`), rpc("dashboard_quote_outcomes", `p_since=${daysBack(90)}&p_today=${today}`), rpc("dashboard_money_owed", `p_today=${today}`),
    rpc("dashboard_rfqs_to_quote"), rpc("jobs_awaiting_despatch_or_invoice"), count("invoices", "status=eq.paid"),
  ],
  jobs: [
    list("jobs", "*", "", "created_at.desc,id.asc"),
    newest ? list("jobs", `id,machine_runs(${RUN},organization_id)`, "finished_at=is.null") : list("machine_runs", `${RUN},job_id,jobs!inner(finished_at)`, "jobs.finished_at=is.null"),
    list("job_machines", "id,job_id,machine_id,estimated_hours,booking_id,position,machines(name)", "", "position.asc,id.asc"), list("machine_bookings", "id,job_id,machine_id,estimated_hours,status,start_at,machines(name)", "job_id=not.is.null", "start_at.desc,id.asc"),
    list("job_files", "id,job_id,kind,file_name", "kind=in.(drawing,customer_po)&superseded_at=is.null&deleted_at=is.null", "created_at.asc,id.asc"), first("job_inspections", newest ? "id,job_id,result,inspected_at,disposition" : "*", "inspected_at.desc"), first("job_rework", "*", "raised_at.desc"),
    list("machines", "id,name,active", "", "name.asc,id.asc"), rpc("paused_machines"), rpc("machines_in_use"), rpc("bench_runs_state"),
  ],
  quotes: [
    list("quotes", "*", "", "created_at.desc,id.asc"), list("quote_line_items", "id,quote_id,quantity,unit_price,vat_pct,vat_exempt", "declined=eq.true"), list("customers", "id,name,contact_name,email,phone,address,notes,updated_at,mobile", "", "name.asc,id.asc"),
    list("rfqs", "id,customer,status"),
  ],
  invoices: [list("invoices", "*", "", "created_at.desc,id.asc"), rpc("customer_credit"), rpc("uninvoiced_delivery_notes"), count("invoices", "status=eq.draft")],
  "delivery notes": [list("delivery_notes", "*", "", "delivery_date.desc,id.asc"), list("suppliers", "id,name", "", "name.asc,id.asc")],
  customers: [list("customers", "id,name,contact_name,email,phone,address,notes,updated_at,mobile", "", "name.asc,id.asc"), ...names.map((t) => list(t, "id,customer"))],
  "weekly hours": [
    list("attendance_events", "id,user_id,action,at,source", `at=gte.${monday}`, "at.asc,id.asc"), list("operator_sessions", "id,user_id,job_id,started_at,ended_at,voided_at", `or=(ended_at.is.null,ended_at.gt.${monday})`, "started_at.asc,id.asc"),
    list("jobs", "id,job_no,customer,description,finished_at,assigned_to", `finished_at=is.null&${notCancelled}`, "created_at.desc,id.desc"), rpc("time_week_status", `p_week=${monday}`),
  ],
};
const PAGES_OF = { admin: Object.keys(PAGES), office: Object.keys(PAGES), workshop: ["jobs", "weekly hours"] };
/** What the page frame asks for on every page. */
const FRAME = [rpc("my_session")];

// ----- people -------------------------------------------------------------------------------------------------------------------------------
const states = ["scale", "today"].map((f) => path.join(import.meta.dirname, `.state/${f}.json`)).filter(existsSync).map((f) => JSON.parse(readFileSync(f, "utf8")));
const all = states.flatMap((s) => s.companies);
const bigCompanies = all.filter((c) => c.key === "scale"), others = all.filter((c) => c.key !== "scale");
/** One person of each company in turn, then the next role; past the last login the same people come back on a second device (a session of its own). */
const lineUp = (companies) => companies.flatMap((c) => c.logins.map((l, i) => ({ company: c, login: l, i }))).sort((a, b) => a.i - b.i);
const pick = (from, n) => Array.from({ length: n }, (_, i) => from[i % from.length]);

async function signIn({ company, login }) {
  const answer = await call("POST", "/auth/v1/token?grant_type=password", null, { email: login.email, password: login.password });
  if (answer.status !== 200) throw new Error(`sign-in ${login.email}: ${answer.status} ${answer.text.slice(0, 120)}`);
  return { org: company.id, key: company.key, role: login.role, token: JSON.parse(answer.text).access_token, alone: new Map() };
}

/** The lists of other records a row can hold. */
const INSIDE = ["machine_runs", "job_machines", "quotes"];
/** Rows that aren't this company's (or carry no company to check), the lists held inside a row included. */
const strangers = (rows, org) => rows.reduce((n, row) => n + (row.organization_id !== org) + INSIDE.reduce((m, key) => m + (row[key] ? strangers(row[key], org) : 0), 0), 0);

/** One read, all of its pages, as lib/fetch-all asks for them (page 1, then waves of four that overlap by a row, at most 20,000 rows). */
async function read(person, spec, log) {
  const once = async (url, method = "GET") => {
    const t = performance.now();
    const answer = await call(method, url, person.token);
    log.requests.push(performance.now() - t);
    if (answer.status < 200 || answer.status >= 300) {
      let code = answer.text.slice(0, 40);
      try { code = JSON.parse(answer.text).code ?? code; } catch { /* not JSON: keep the text */ }
      log.errors[`${answer.status} ${code}`] = (log.errors[`${answer.status} ${code}`] ?? 0) + 1;
      return null;
    }
    return answer;
  };
  if (spec.kind !== "list") {
    const answer = await once(spec.url, spec.kind === "count" ? "HEAD" : "GET");
    if (!answer) return;
    const value = spec.kind === "count" ? answer.count : answer.text;
    if (!person.alone.has(spec.url)) person.alone.set(spec.url, value);
    else { log.checked += 1; if (person.alone.get(spec.url) !== value) { log.wrong += 1; log.wrongAt.add(spec.url.slice(0, 80)); } }
    return;
  }
  const page = async (from) => {
    const answer = await once(`${spec.url}&offset=${from}&limit=1000`);
    if (!answer) return 0;
    const rows = JSON.parse(answer.text), bad = strangers(rows, person.org);
    log.checked += 1; log.rows += rows.length;
    if (bad) { log.wrong += 1; log.wrongAt.add(spec.url.slice(0, 80)); }
    return rows.length;
  };
  if (await page(0) < 1000 || spec.firstOnly) return;
  for (let from = 1000; from < 20_000; from += 4 * 999) {
    const got = await Promise.all([0, 1, 2, 3].map((i) => page(from + i * 999)));
    if (got.some((n) => n < 1000)) return;
  }
}
const openPage = async (person, name, log) => {
  const t = performance.now();
  await Promise.all([...FRAME, ...PAGES[name]].map((spec) => read(person, spec, log)));
  const ms = performance.now() - t;
  (log.pages[name] ??= []).push(ms);
  if (person.key === "scale") log.large.push(ms); else log.small.push(ms);
};
const newLog = () => ({ requests: [], errors: {}, checked: 0, rows: 0, wrong: 0, wrongAt: new Set(), pages: {}, small: [], large: [] });
const at = (values, q) => { if (!values.length) return null; const s = [...values].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]); };
const spread = (values) => ({ n: values.length, median: at(values, 0.5), p95: at(values, 0.95), max: at(values, 1) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ----- run ----------------------------------------------------------------------------------------------------------------------------------
const most = Math.max(...levels), nLarge = (n) => (bigCompanies.length ? Math.round(n * largeShare) : 0);
const people = await (async () => {
  const wanted = [...pick(lineUp(others), most), ...pick(lineUp(bigCompanies).filter((p) => p.login.role !== "workshop"), nLarge(most))];
  const done = [];
  for (let i = 0; i < wanted.length; i += 5) done.push(...await Promise.all(wanted.slice(i, i + 5).map(signIn)));
  return { small: done.slice(0, most), large: done.slice(most) };
})();
const everyone = [...people.small, ...people.large];
const result = { at: new Date().toISOString(), seconds, think: [thinkMin, thinkMax], largeShare, order: newest ? "newest" : "id", sessions: everyone.length, companies: new Set(everyone.map((p) => p.org)).size, cores: os.cpus().length, note: "Shared machine: timings under load are indicative.", levels: [] };
let failed = false;
try {
  // Alone first: the figures each person should keep getting, and proof that the check would notice another company's rows.
  const db = new Client({ connectionString: env.TEST_DATABASE_URL });
  await db.connect();
  for (const person of everyone) {
    const log = newLog();
    for (const name of PAGES_OF[person.role]) for (const spec of PAGES[name]) if (spec.kind !== "list") await read(person, spec, log);
    await read(person, FRAME[0], log);
    if (Object.keys(log.errors).length) throw new Error(`alone, ${person.key} ${person.role}: ${JSON.stringify(log.errors)}`);
    if (JSON.parse(person.alone.get(FRAME[0].url)).organization_id !== person.org) throw new Error(`${person.key}: signed in to another company`);
    // Every job and delivery note those figures name must be this company's.
    for (const [column, table] of [["job_id", "jobs"], ["delivery_note_id", "delivery_notes"]]) {
      const ids = [...person.alone.values()].flatMap((v) => { try { const j = JSON.parse(v); return Array.isArray(j) ? j.map((r) => r?.[column]).filter(Boolean) : []; } catch { return []; } });
      const other = await db.query(`select count(*)::int as n from public.${table} where id = any($1::uuid[]) and organization_id <> $2`, [ids, person.org]);
      if (other.rows[0].n) throw new Error(`${person.key}: a function named ${other.rows[0].n} ${table} of another company`);
    }
  }
  await db.end();
  const [a, b] = [everyone[0], everyone.find((p) => p.org !== everyone[0].org)];
  const sample = JSON.parse((await call("GET", "/rest/v1/jobs?select=id,organization_id&limit=5", a.token)).text);
  if (!sample.length || strangers(sample, a.org) !== 0 || strangers(sample, b.org) !== sample.length) throw new Error("the company check itself doesn't work");

  for (const n of levels) {
    const big = nLarge(n), crowd = [...people.small.slice(0, n - big), ...people.large.slice(0, big)];
    const log = newLog(), load = os.loadavg()[0], start = performance.now(), end = start + seconds * 1000;
    await Promise.all(crowd.map(async (person, i) => {
      const pages = PAGES_OF[person.role];
      await wait((i / n) * Math.min(thinkMax, seconds / 2) * 1000);
      for (let turn = i; performance.now() < end; turn += 1) {
        await openPage(person, pages[turn % pages.length], log);
        await wait(n === 1 ? 200 : (thinkMin + Math.random() * (thinkMax - thinkMin)) * 1000); // one person alone hardly pauses, to time enough pages
      }
    }));
    const took = (performance.now() - start) / 1000;
    const level = {
      people: n, ofWhichLargeCompany: big, seconds: Math.round(took), pageMs: spread([...log.small, ...log.large]), smallCompanyPageMs: spread(log.small), largeCompanyPageMs: spread(log.large), requestMs: spread(log.requests), requestsPerSecond: Math.round(log.requests.length / took),
      errors: log.errors, answersChecked: log.checked, rowsChecked: log.rows, wrongCompany: log.wrong, wrongAt: [...log.wrongAt], byPage: Object.fromEntries(Object.entries(log.pages).map(([k, v]) => [k, spread(v)])), machineLoad: [load, os.loadavg()[0]].map((x) => Math.round(x * 10) / 10),
    };
    result.levels.push(level);
    if (log.wrong) failed = true;
    console.log(`${String(n).padStart(3)} people (${big} large) | page median ${level.pageMs.median} ms, 95% ${level.pageMs.p95} ms | request ${level.requestMs.median}/${level.requestMs.p95} ms, ${level.requestsPerSecond}/s | errors ${JSON.stringify(log.errors)} | checked ${log.checked} answers, ${log.rows} rows, wrong company ${log.wrong} | machine load ${level.machineLoad.join(" to ")}`);
    await wait(3000);
  }
} finally {
  for (let i = 0; i < everyone.length; i += 10) await Promise.all(everyone.slice(i, i + 10).map((p) => call("POST", "/auth/v1/logout?scope=local", p.token)));
  if (arg("out")) writeFileSync(arg("out"), `${JSON.stringify(result, null, 2)}\n`);
  agent.destroy();
}
if (failed) { console.error("An answer held something that isn't that person's company's."); process.exitCode = 1; }
