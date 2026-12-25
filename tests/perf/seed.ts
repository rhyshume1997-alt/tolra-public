/**
 * Synthetic data for performance tests, on the local disposable Supabase only (scripts/test-backend.sh).
 *
 *   npx vite-node --config vitest.config.ts tests/perf/seed.ts today [--label x]   two companies the size of a small engineering firm after an import
 *   npx vite-node --config vitest.config.ts tests/perf/seed.ts scale [--label x]   one very large company and 20 small ones
 *   npx vite-node --config vitest.config.ts tests/perf/seed.ts check <profile>     signs in as each role and checks what each company can read
 *   npx vite-node --config vitest.config.ts tests/perf/seed.ts clean [profile]     removes the companies recorded in tests/perf/.state/
 *
 * (tsx is not a dependency of this repository; vite-node is, and vitest.config.ts supplies the "@/" alias.)
 *
 * Input: the profile. Output: tests/perf/.state/<profile>.json (gitignored: it holds the synthetic logins) and the rows.
 * Must not change: it refuses anything but the loopback disposable backend (tests/support/isolation.ts), every slug starts with "t-",
 * and clean removes only the runs named in its own state files.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Client } from "pg";

import { generatePassword } from "@/lib/password";

import {
  EMAIL_DOMAIN, SEEN_TOUR_METADATA, adminClient, createSoloTenant, createSyntheticWorld, destroySyntheticWorld, leftoverRows, newRunId, signedInClient,
  verifyBackendIdentity, withDb,
} from "../support/fixtures";
import { SYNTHETIC_SLUG_PREFIX, isolatedBackend } from "../support/isolation";
import { END_DAY, type LoadInput, type Sizes, loadCompany } from "./load";

type LoginRole = "admin" | "office" | "workshop";
type Login = { role: LoginRole; email: string; password: string; id: string };
type SeededCompany = { key: string; id: string; slug: string; name: string; logins: Login[]; counts?: Record<string, number> };
type State = { profile: string; label: string | null; runId: string; createdAt: string; endDay: string; complete: boolean; seconds?: number; companies: SeededCompany[] };

const STATE_DIR = path.resolve(__dirname, ".state");
const PROFILES = ["today", "scale"] as const;
type Profile = (typeof PROFILES)[number];

const ALPHA: Sizes = {
  months: 24, customers: 350, suppliers: 120, quotes: 1600, jobs: 1500, invoices: 1400, deliveryNotes: 900, purchaseOrders: 700, creditNotes: 40, rfqs: 40, emails: 800, inbound: 300,
  machines: 8, machineRuns: 2000, openJobs: 50, awaitingInspection: 10, cancelledJobs: 3, unpaidInvoices: 60, draftInvoices: 35, pastBookings: 120, attendanceWeeks: 8,
};
/** A second firm of the same kind, about a quarter smaller, with its own word list, numbers and prices. */
const BETA: Sizes = {
  months: 24, customers: 270, suppliers: 95, quotes: 1230, jobs: 1140, invoices: 1060, deliveryNotes: 680, purchaseOrders: 520, creditNotes: 31, rfqs: 29, emails: 610, inbound: 230,
  machines: 6, machineRuns: 1500, openJobs: 40, awaitingInspection: 8, cancelledJobs: 2, unpaidInvoices: 44, draftInvoices: 26, pastBookings: 90, attendanceWeeks: 8,
};
const BIG: Sizes = {
  months: 60, customers: 10_000, suppliers: 390, quotes: 100_000, jobs: 100_000, invoices: 100_000, deliveryNotes: 60_000, purchaseOrders: 30_000, creditNotes: 300, rfqs: 200, emails: 20_000, inbound: 1000,
  machines: 25, machineRuns: 50_000, openJobs: 1200, awaitingInspection: 250, cancelledJobs: 50, unpaidInvoices: 4300, draftInvoices: 400, pastBookings: 3000, attendanceWeeks: 8,
};
const small = (i: number): Sizes => ({
  months: 24, customers: 110 + i, suppliers: 40, quotes: 540 + 3 * i, jobs: 490 + i, invoices: 450 + i, deliveryNotes: 300, purchaseOrders: 200, creditNotes: 8, rfqs: 12, emails: 200, inbound: 60,
  machines: 4, machineRuns: 400, openJobs: 22, awaitingInspection: 4, cancelledJobs: 1, unpaidInvoices: 20, draftInvoices: 10, pastBookings: 40, attendanceWeeks: 4,
});

/** Tables counted in the report, in the order they are filled. */
const COUNTED = ["customers", "suppliers", "rfqs", "quotes", "quote_line_items", "jobs", "job_values", "purchase_orders", "invoices", "invoice_line_items", "invoice_payments", "credit_notes", "delivery_notes",
  "delivery_note_items", "machines", "machine_bookings", "machine_runs", "operator_sessions", "job_inspections", "job_flow_events", "email_history", "inbound_emails", "attendance_events"];

const stateFile = (name: string) => path.join(STATE_DIR, `${name}.json`);
const saveState = (name: string, state: State) => { mkdirSync(STATE_DIR, { recursive: true }); writeFileSync(stateFile(name), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 }); };
const readState = (name: string) => JSON.parse(readFileSync(stateFile(name), "utf8")) as State;
const say = (line: string) => console.log(`[perf seed] ${line}`);

/** One more person in a company, by the same paths the fixtures use. The e-mail carries the run id, so teardown finds it. */
async function addPerson(orgId: string, runId: string, handle: string, role: LoginRole, fullName: string): Promise<{ id: string; email: string; password: string }> {
  const admin = adminClient();
  const email = `${handle}.${runId}@${EMAIL_DOMAIN}`;
  const password = generatePassword(16);
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { ...SEEN_TOUR_METADATA, full_name: fullName } });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  const added = await admin.rpc("add_member", { p_org: orgId, p_email: email, p_role: role });
  if (added.error || added.data !== "member") throw new Error(`add_member ${email}: ${added.error?.message ?? added.data}`);
  return { id: data.user.id, email, password };
}

type Plan = { company: SeededCompany; load: LoadInput };

function planFor(company: SeededCompany, workshopIds: string[], attendanceIds: string[], rest: Pick<LoadInput, "sizes" | "salt" | "words" | "tag" | "refBase" | "priceFactor" | "triggers" | "auditNewest">): Plan {
  const id = (role: LoginRole) => company.logins.find((login) => login.role === role)!.id;
  return { company, load: { orgId: company.id, adminId: id("admin"), officeId: id("office"), workshopIds, attendanceIds, ...rest } };
}

/** Two companies with every trigger working, so the activity log, the guards and the foreign keys all see the rows. */
async function createToday(state: State, save: () => void): Promise<Plan[]> {
  const world = await createSyntheticWorld(state.runId);
  const plans: Plan[] = [];
  for (const [i, tenant] of [world.tenants.alpha, world.tenants.beta].entries()) {
    const logins = (["admin", "office", "workshop"] as const).map((role) => ({ role, email: tenant.users[role].email, password: tenant.users[role].password, id: tenant.users[role].id }));
    const company: SeededCompany = { key: tenant.key, id: tenant.id, slug: tenant.slug, name: tenant.name, logins };
    state.companies.push(company);
    save();
    const operators = [tenant.users.workshop.id];
    for (let n = 2; n <= 5; n += 1) operators.push((await addPerson(tenant.id, state.runId, `operator${n}.${tenant.key}`, "workshop", `Operator ${n} ${tenant.key}`)).id);
    plans.push(planFor(company, operators, [...operators, tenant.users.office.id],
      { sizes: i === 0 ? ALPHA : BETA, salt: 11 + 13 * i, words: i, tag: tenant.key, refBase: i * 5000, priceFactor: i === 0 ? 1 : 0.71, triggers: "on", auditNewest: 0 }));
  }
  return plans;
}

/** One very large company and twenty small ones, loaded in bulk with triggers off. */
async function createScale(state: State, save: () => void): Promise<Plan[]> {
  const plans: Plan[] = [];
  for (let i = 0; i <= 20; i += 1) {
    const key = i === 0 ? "scale" : `small${String(i).padStart(2, "0")}`;
    const solo = await createSoloTenant(state.runId, key);
    const company: SeededCompany = { key, id: solo.id, slug: solo.slug, name: solo.name, logins: [{ role: "admin", email: solo.admin.email, password: solo.admin.password, id: solo.admin.id }] };
    state.companies.push(company);
    save();
    for (const role of ["office", "workshop"] as const) company.logins.push({ role, ...(await addPerson(solo.id, state.runId, `${role}.${key}`, role, `${role === "office" ? "Office" : "Workshop"} ${key}`)) });
    const operators = [company.logins[2].id];
    for (let n = 2; n <= (i === 0 ? 5 : 2); n += 1) operators.push((await addPerson(solo.id, state.runId, `operator${n}.${key}`, "workshop", `Operator ${n} ${key}`)).id);
    save();
    plans.push(planFor(company, operators, [...operators, company.logins[1].id],
      { sizes: i === 0 ? BIG : small(i), salt: 101 + 13 * i, words: i === 0 ? 2 : 3, tag: key, refBase: i === 0 ? 0 : 1000 * i, priceFactor: i === 0 ? 1.2 : 0.6 + 0.02 * i, triggers: "off", auditNewest: i === 0 ? 20_000 : 100 }));
  }
  return plans;
}

/** The rules the app relies on, checked over what was written. Throws on the first broken one. */
async function verifyFigures(db: Client, orgId: string, every: boolean) {
  const limit = every ? "" : "order by created_at desc limit 2000";
  await db.query(`select public.check_document_totals('invoices', id, organization_id) from (select id, organization_id from public.invoices where organization_id = $1 ${limit}) x`, [orgId]);
  await db.query(`select public.check_document_totals('quotes', id, organization_id) from (select id, organization_id from public.quotes where organization_id = $1 ${limit}) x`, [orgId]);
  const rules: Record<string, string> = {
    "amount_paid is the sum of the payments": "select count(*) from public.invoices i left join (select invoice_id, sum(amount) as s from public.invoice_payments where organization_id = $1 group by 1) p on p.invoice_id = i.id where i.organization_id = $1 and i.amount_paid <> coalesce(p.s, 0)",
    "credited_amount is the sum of the credits applied": "select count(*) from public.invoices i left join (select invoice_id, sum(amount) as s from public.invoice_credit_allocations where organization_id = $1 group by 1) a on a.invoice_id = i.id where i.organization_id = $1 and i.credited_amount <> coalesce(a.s, 0)",
    "a paid or credited invoice owes nothing": "select count(*) from public.invoices where organization_id = $1 and status in ('paid', 'credited') and total <> amount_paid + credited_amount",
    "a credit note adds up": "select count(*) from public.credit_notes c join (select credit_note_id, sum(round(quantity * unit_price, 2)) as n, sum(vat_amount) as v from public.credit_note_lines where organization_id = $1 group by 1) l on l.credit_note_id = c.id where c.organization_id = $1 and (c.subtotal <> l.n or c.vat <> l.v or c.total <> l.n + l.v)",
    "a purchase order is worth its items": "select count(*) from public.purchase_orders p where p.organization_id = $1 and p.total_value <> (select sum(round((x ->> 'qty')::numeric * (x ->> 'unit_price')::numeric, 2)) from jsonb_array_elements(p.items) x)",
    "nothing is dated after now": "select count(*) from public.jobs where organization_id = $1 and greatest(created_at, started_at, finished_at, inspected_at) > now()",
    "a job is received, started, finished and inspected in that order": "select count(*) from public.jobs where organization_id = $1 and (started_at < created_at - interval '1 day' or finished_at < started_at or inspected_at < finished_at)",
    "an unlinked child row": "select (select count(*) from public.quote_line_items l where l.organization_id = $1 and not exists (select 1 from public.quotes q where q.id = l.quote_id and q.organization_id = $1)) + (select count(*) from public.invoices i where i.organization_id = $1 and i.job_id is not null and not exists (select 1 from public.jobs j where j.id = i.job_id and j.organization_id = $1)) + (select count(*) from public.machine_runs r where r.organization_id = $1 and not exists (select 1 from public.jobs j where j.id = r.job_id and j.organization_id = $1)) as count",
  };
  for (const [rule, sql] of Object.entries(rules)) {
    const { rows } = await db.query<{ count: string }>(sql, [orgId]);
    if (Number(rows[0].count)) throw new Error(`broken rule "${rule}": ${rows[0].count} rows`);
  }
}

async function countRows(db: Client, orgId: string) {
  const { rows } = await db.query<{ t: string; n: string }>(COUNTED.map((t) => `select '${t}' as t, count(*)::text as n from public.${t} where organization_id = $1`).join(" union all "), [orgId]);
  return Object.fromEntries(rows.map((row) => [row.t, Number(row.n)]));
}

async function seed(profile: Profile, label: string | null) {
  const name = label ? `${profile}-${label}` : profile;
  if (existsSync(stateFile(name))) throw new Error(`${stateFile(name)} already exists: run "clean ${name}" first, or give another --label.`);
  const identity = await verifyBackendIdentity();
  say(`${profile}: database ${identity.database.name} on ${identity.database.host}, ${identity.organizations} synthetic companies already there`);
  const started = Date.now();
  const state: State = { profile, label, runId: newRunId(), createdAt: new Date().toISOString(), endDay: END_DAY, complete: false, companies: [] };
  const save = () => saveState(name, state);
  save(); // before anything is created, so clean can always find the run
  const plans = profile === "today" ? await createToday(state, save) : await createScale(state, save);
  say(`companies and people created in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  await withDb(async (db) => {
    for (const { company, load } of plans) {
      const at = Date.now();
      const steps = await loadCompany(db, load);
      const slowest = Object.entries(steps).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([step, ms]) => `${step} ${(ms / 1000).toFixed(1)}`).join(", ");
      say(`${company.key}: loaded in ${((Date.now() - at) / 1000).toFixed(1)} s (${slowest})`);
    }
    const at = Date.now();
    const { rows } = await db.query<{ t: string }>("select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('public', 'security_audit')");
    for (const { t } of rows) await db.query(`vacuum (analyze) ${t}`); // now, so autovacuum does not wake up in the middle of a benchmark
    say(`vacuum and analyze ${((Date.now() - at) / 1000).toFixed(1)} s`);
    for (const { company, load } of plans) {
      await verifyFigures(db, company.id, load.sizes.invoices < 5000);
      company.counts = await countRows(db, company.id);
    }
  });
  state.complete = true;
  state.seconds = Math.round((Date.now() - started) / 1000);
  save();
  say(`done in ${state.seconds} s: ${stateFile(name)}`);
}

/** Signs in as each role of the first companies of a run and reads through the API, under row level security. */
async function check(name: string) {
  const state = readState(name);
  const companies = state.companies.slice(0, 2);
  const tables = ["customers", "jobs", "quotes", "invoices", "delivery_notes", "purchase_orders", "machine_runs", "attendance_events", "email_history"];
  let bad = 0;
  for (const company of companies) {
    const other = companies.find((c) => c.id !== company.id)!;
    for (const login of company.logins) {
      const client = await signedInClient(login);
      const seen: string[] = [];
      for (const table of tables) {
        const own = await client.from(table).select("id", { count: "exact", head: true });
        const leak = await client.from(table).select("id").eq("organization_id", other.id).limit(1);
        if (own.error || leak.error) throw new Error(`${login.role}@${company.key} ${table}: ${own.error?.message ?? leak.error?.message}`);
        const expected = company.counts?.[table];
        if (leak.data!.length || (own.count !== expected && own.count !== 0 && table !== "attendance_events")) { bad += 1; seen.push(`${table} ${own.count} (expected ${expected}, leaked ${leak.data!.length}) WRONG`); }
        else seen.push(`${table} ${own.count}`);
      }
      say(`${login.role}@${company.key}: ${seen.join(", ")}`);
      await client.auth.signOut({ scope: "local" });
    }
  }
  if (bad) throw new Error(`${bad} reads were wrong`);
  say("no company could read another's rows");
}

async function clean(only: string | null) {
  isolatedBackend();
  const names = existsSync(STATE_DIR) ? readdirSync(STATE_DIR).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).filter((n) => PROFILES.some((p) => n === p || n.startsWith(`${p}-`)) && (!only || n === only)) : [];
  if (!names.length) say(only ? `no state file for ${only}` : "nothing to clean");
  for (const name of names) {
    const state = readState(name);
    if (!/^[0-9a-f]{8}$/.test(state.runId) || state.companies.some((c) => !c.slug.startsWith(`${SYNTHETIC_SLUG_PREFIX}${state.runId}-`))) throw new Error(`${stateFile(name)} does not describe a synthetic run`);
    const at = Date.now();
    await verifyBackendIdentity();
    // The rows go first and the space is given back, so the people's foreign keys (which look through every table) have nothing left to scan.
    await withDb(async (db) => {
      const { rows: orgs } = await db.query<{ id: string }>("select id from public.organizations where slug like $1", [`${SYNTHETIC_SLUG_PREFIX}${state.runId}-%`]);
      if (!orgs.length) return;
      const { rows: tables } = await db.query<{ t: string }>(`select format('%I.%I', c.table_schema, c.table_name) as t from information_schema.columns c
        join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
        where c.column_name = 'organization_id' and c.table_schema in ('public', 'security_audit')`);
      for (const { t } of tables) {
        await db.query("begin");
        await db.query("set local session_replication_role = replica");
        const { rowCount } = await db.query(`delete from ${t} where organization_id = any($1::uuid[])`, [orgs.map((o) => o.id)]);
        await db.query("commit");
        if ((rowCount ?? 0) > 1000) await db.query(`vacuum analyze ${t}`);
      }
    });
    await destroySyntheticWorld(state.runId);
    const left = await leftoverRows(state.runId);
    if (Object.keys(left).length) throw new Error(`clean left rows behind: ${JSON.stringify(left)}`);
    rmSync(stateFile(name));
    say(`${name}: ${state.companies.length} companies removed in ${((Date.now() - at) / 1000).toFixed(1)} s`);
  }
}

async function main() {
  isolatedBackend(); // refuses a hosted or non-loopback backend before anything else
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const from = args.findIndex((arg) => [...PROFILES, "clean", "check"].includes(arg as Profile));
  const [command, ...rest] = from < 0 ? [] : args.slice(from);
  const labelAt = rest.indexOf("--label");
  const label = labelAt < 0 ? null : rest[labelAt + 1] ?? "";
  if (label !== null && !/^[a-z0-9-]{1,30}$/.test(label)) throw new Error("--label takes small letters, digits and hyphens");
  if (command === "today" || command === "scale") return seed(command, label);
  if (command === "clean" && !rest[0]?.startsWith("--")) return clean(rest[0] ?? null);
  if (command === "check" && rest[0]) return check(rest[0]);
  throw new Error("usage: seed.ts today|scale [--label x] | check <profile> | clean [profile]");
}

main().catch((error) => { console.error(`[perf seed] ${error instanceof Error ? error.message : error}`); process.exit(1); });
