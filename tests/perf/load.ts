/**
 * Set-based bulk load of ONE synthetic company for performance tests (called by tests/perf/seed.ts only).
 *
 * Input: an open Postgres connection to the disposable backend (the caller has already proved it is isolated), the company, its
 * people and the size wanted. Output: rows in public.* (and, by the database's own triggers, security_audit.audit_log).
 * Must not change: every name, e-mail (@example.test), number and reference is invented; nothing is read from or sent anywhere else.
 *
 * Rows are written the way the app and import_company_data write them: totals are the sum of the lines (the database's own
 * check_document_totals is run over them by the caller), an invoice's amount_paid is the sum of its payments, credits are allocated,
 * a completed job has its pass, its Finish and its machine time. Values come from a hash of the row number, so a load is repeatable.
 */
import type { Client } from "pg";

/** The day the data runs up to ("today" for the seeded companies). */
export const END_DAY = process.env.PERF_SEED_END ?? "2026-12-24";

export type Sizes = {
  months: number;
  customers: number; suppliers: number; quotes: number; jobs: number; invoices: number; deliveryNotes: number; purchaseOrders: number;
  creditNotes: number; rfqs: number; emails: number; inbound: number; machines: number; machineRuns: number;
  /** Jobs on the board: not finished, finished awaiting inspection, cancelled. */
  openJobs: number; awaitingInspection: number; cancelledJobs: number;
  unpaidInvoices: number; draftInvoices: number;
  /** Completed bookings kept from recent work, on top of the ones for the open jobs. */
  pastBookings: number; attendanceWeeks: number;
};

export type LoadInput = {
  orgId: string;
  sizes: Sizes;
  /** Changes every hashed value, so two companies never share amounts. */
  salt: number;
  /** Which invented word list the names come from (0 to 3). */
  words: number;
  /** Goes into the customers' and suppliers' names and addresses' e-mails, e.g. "alpha". */
  tag: string;
  /** First document number is refBase + 1. */
  refBase: number;
  /** Multiplies every price. */
  priceFactor: number;
  adminId: string; officeId: string; workshopIds: string[]; attendanceIds: string[];
  /** "on": ordinary inserts with every trigger and foreign key working. "off": session_replication_role = replica (bulk). */
  triggers: "on" | "off";
  /** With triggers off: write the audit rows of the newest n records of each main table, through the audit log's own hash chain. */
  auditNewest: number;
};

const WORDS = [
  ["Brindlemoor", "Tarnwick", "Ostervale", "Quenbury", "Haldermere", "Fenwold", "Crosdale", "Marrowby", "Thistlecombe", "Pellgate"],
  ["Zephrin", "Vantrell", "Ixworthy", "Oakvorn", "Juntley", "Wexmarch", "Yarlestone", "Ulverby", "Kestermoor", "Zellwood"],
  ["Aldergarth", "Blaythorpe", "Corvane", "Dunmarrow", "Elstrake", "Farrowden", "Garsholt", "Hexcombe", "Inglewray", "Jorvale"],
  ["Lintwell", "Mossgrave", "Netherquay", "Orbridge", "Prestomoor", "Quillstead", "Ravenholt", "Skelbrook", "Tollerby", "Umberfold"],
];
const SECOND = ["", "North ", "Upper ", "New "];
const TRADES = ["Hydraulics", "Pumps", "Aero Components", "Tooling", "Conveyors", "Marine", "Rail Systems", "Packaging", "Valves", "Instruments", "Gearboxes", "Motorsport", "Energy", "Plastics", "Robotics", "Food Machinery", "Fabrications", "Controls", "Defence Systems", "Medical Devices", "Printing", "Process Plant", "Bearings", "Lifting", "Automation"];
const SUFFIX = ["Ltd", "Group Ltd", "UK Ltd", "Services Ltd", "Engineering Ltd", "Works Ltd", "Holdings Ltd", "Trading Ltd", "Projects Ltd", "Manufacturing Ltd"];

const lit = (value: string) => `'${value.replace(/'/g, "''")}'`;
const arr = (values: readonly string[]) => `array[${values.map(lit).join(",")}]`;
const uuids = (values: readonly string[]) => `array[${values.map((v) => `${lit(v)}::uuid`).join(",")}]`;

/** Loads the company in one transaction. Returns how long each step took (ms). */
export async function loadCompany(db: Client, input: LoadInput): Promise<Record<string, number>> {
  const { sizes: n, orgId, salt } = input;
  const org = `${lit(orgId)}::uuid`;
  const admin = `${lit(input.adminId)}::uuid`;
  const office = `${lit(input.officeId)}::uuid`;
  const workshop = `(${uuids(input.workshopIds)})`;
  const end = `date ${lit(END_DAY)}`;
  const timings: Record<string, number> = {};
  const analysed = new Set<string>();
  const run = async (step: string, sql: string) => {
    const at = Date.now();
    try {
      await db.query(sql);
    } catch (error) {
      const e = error as Error & { detail?: string; where?: string };
      throw new Error(`${step}: ${e.message}${e.detail ? ` (${e.detail})` : ""}${e.where ? `\n${e.where}` : ""}`);
    }
    timings[step] = (timings[step] ?? 0) + Date.now() - at;
    // With the triggers on, every row's foreign keys and guards look tables up: without fresh statistics a table that was empty is scanned each time.
    if (input.triggers === "on") {
      for (const [, table] of sql.matchAll(/insert into (public\.\w+)/g)) if (!analysed.has(table)) { analysed.add(table); await db.query(`analyze ${table}`); }
      await db.query("analyze security_audit.audit_log");
    }
  };

  /** A repeatable number in [0, 1) for row `k`; `use` keeps the columns independent. */
  const u = (k: string, use: number) => `((hashint8extended((${k})::bigint, ${salt * 1000 + use}) & 1048575)::float8 / 1048576)`;
  const pick = (values: readonly string[], x: string) => `(${arr(values)})[1 + floor((${x}) * ${values.length})::int]`;
  const pickFrom = (sqlArray: string, count: number, x: string) => `(${sqlArray})[1 + floor((${x}) * ${count})::int]`;
  /** Whole days (with a fraction) after the window's start -> a UK working-hours moment on a weekday, never after the last day. */
  const day = (d: string) => `(select case extract(dow from dd) when 6 then dd - 1 when 0 then dd + 1 else dd end from (select least(${end}, (select d0 from _w) + floor(${d})::int) as dd) s)`;
  const noon = (d: string) => `((${d} + time '12:00') at time zone 'Europe/London')`;
  const at = (d: string, frac: string) => `((${d} + time '08:00' + (${frac}) * interval '8 hours') at time zone 'Europe/London')`;
  const ref = (prefix: string, k: string) => `(${lit(`${prefix}-`)} || case when (${k}) < 10000 then lpad((${k})::text, 4, '0') else (${k})::text end)`;

  await db.query("begin");
  try {
    if (input.triggers === "off") await db.query("set local session_replication_role = replica");
    await db.query("set local work_mem = '128MB'");
    await db.query("set local jit = off");

    await run("prepare", `
      create temp table _w on commit drop as
        select (${end} - interval '${n.months} months')::date as d0, (${end} - (${end} - interval '${n.months} months')::date) as days;`);

    // ---- people we deal with
    await run("customers", `
      create temp table _c on commit drop as
        select i, gen_random_uuid() as id,
          (${arr(SECOND)})[1 + ((i - 1) % 40) / 10] || (${arr(WORDS[input.words % WORDS.length])})[1 + (i - 1) % 10] || ' '
            || (${arr(TRADES)})[1 + ((i - 1) + (i - 1) / 40) % 25] || ' ' || (${arr(SUFFIX)})[1 + ((i - 1) / 1000) % 10]
            || ${input.words >= 3 ? lit(` (${input.tag})`) : "''"} as name,
          (100 + i % 800)::text || ' Test Lane' || chr(10) || ${pick(["Testford", "Sampleton", "Mockbridge", "Exampleby", "Dummerton"], u("i", 1))} || chr(10) || 'TE' || (1 + i % 90)::text || ' ' || (1 + i % 9)::text || 'ST' as address
        from generate_series(1, ${n.customers}) i;
      create unique index on _c (i);
      analyze _c;
      insert into public.customers (id, organization_id, name, contact_name, email, phone, address, notes, status, created_by, created_at, updated_at)
        select id, ${org}, name, ${pick(["Robin", "Sam", "Alex", "Jo", "Chris", "Pat", "Lee", "Morgan"], u("i", 2))} || ' ' || ${pick(["Testerly", "Sampler", "Mockford", "Placeholder", "Exemplar", "Dummett"], u("i", 3))},
          'accounts.c' || i || ${lit(`.${input.tag}@example.test`)}, '01632 960' || lpad((i % 1000)::text, 3, '0'), address,
          case when i % 9 = 0 then 'Synthetic note: deliveries before 3pm, quote the order number on every document.' end, 'active', ${admin},
          (select d0 from _w) + time '09:00', (select d0 from _w) + time '09:00'
        from _c order by i;`);
    await run("suppliers", `
      create temp table _s on commit drop as
        select i, gen_random_uuid() as id,
          (${arr(SECOND)})[1 + ((i - 1) % 40) / 10] || (${arr(WORDS[input.words % WORDS.length].map((w) => `${w.slice(0, 4)}stock`))})[1 + (i - 1) % 10] || ' '
            || (${arr(["Metals", "Steels", "Coatings", "Fasteners", "Cutting Tools", "Heat Treatment", "Plating", "Bar & Plate", "Grinding", "Castings"])})[1 + ((i - 1) + (i - 1) / 40) % 10]
            || case when i > 200 then ' No ' || i else '' end || ' Ltd' as name
        from generate_series(1, ${n.suppliers}) i;
      create unique index on _s (i);
      insert into public.suppliers (id, organization_id, name, contact_name, email, phone, on_time_rate, reliability_status, supplier_status, created_by, created_at, updated_at)
        select id, ${org}, name, 'Sales desk', 'sales.s' || i || ${lit(`.${input.tag}@example.test`)}, '01632 961' || lpad((i % 1000)::text, 3, '0'),
          round((82 + 18 * ${u("i", 5)})::numeric, 2), 'good', case when ${u("i", 6)} < 0.94 then 'approved' else 'conditional' end, ${admin},
          (select d0 from _w) + time '09:00', (select d0 from _w) + time '09:00'
        from _s order by i;`);
    await run("machines", `
      create temp table _m on commit drop as
        select i, gen_random_uuid() as id, (${arr(["Mill", "Lathe", "5-axis", "Grinder", "Wire EDM", "Turning Centre", "Drill", "Saw"])})[1 + (i - 1) % 8] || ' ' || (1 + (i - 1) / 8)::text || ${lit(` ${WORDS[input.words % WORDS.length][0].slice(0, 5)}`)} as name
        from generate_series(1, ${n.machines}) i;
      insert into public.machines (id, organization_id, name, type, hours_per_day, created_by, created_at, updated_at)
        select id, ${org}, name, split_part(name, ' ', 1), 8, ${admin}, (select d0 from _w) + time '09:00', (select d0 from _w) + time '09:00' from _m order by i;`);

    // ---- plan: quotes, jobs, their lines
    await run("plan", `
      create temp table _q on commit drop as
        select q, kq, gen_random_uuid() as id, gen_random_uuid() as rfq_new, cust,
          case when kq < 60 then case when ${u("q", 10)} < 0.45 then 'draft' else 'sent' end
               when ${u("q", 10)} < 0.62 then 'accepted' when ${u("q", 10)} < 0.80 then 'rejected' else 'sent' end as status,
          ${day("xd")} as d, xd - floor(xd) as frac
        from (select q, ${n.quotes} - q as kq, 1 + floor(${n.customers} * power(${u("q", 11)}, 2.2))::int as cust,
                (q - 0.5) / ${n.quotes} * (select days from _w) - 10 * least(1, (${n.quotes} - q) / (0.05 * ${n.quotes}))::float8 as xd
              from generate_series(1, ${n.quotes}) q) z;
      create unique index on _q (q);
      analyze _q;
      create temp table _j on commit drop as
        select z.j, z.k, gen_random_uuid() as id, q.q, coalesce(q.cust, 1 + floor(${n.customers} * power(${u("z.j", 20)}, 2.2))::int) as cust,
          case when k > ${n.openJobs + n.awaitingInspection + n.cancelledJobs} then 'done'
               when k > ${n.openJobs + n.cancelledJobs} then 'await'
               when k % ${Math.max(1, Math.floor((n.openJobs + n.cancelledJobs) / Math.max(1, n.cancelledJobs)))} = 0 then 'cancelled'
               when k > ${Math.round(n.openJobs * 0.92)} then 'rework' when k > ${Math.round(n.openJobs * 0.48)} then 'run'
               when k > ${Math.round(n.openJobs * 0.34)} then 'setup' else 'new' end as kind,
          (z.j - 0.5) / ${n.jobs} * ((select days from _w) - 10) + 10 as xd,
          10 + floor(25 * ${u("z.j", 21)})::int as lead
        from (select j, ${n.jobs} - j + 1 as k, ceil(j * ${n.quotes}::numeric / ${n.jobs})::int as qq from generate_series(1, ${n.jobs}) j) z
        left join _q q on q.q = z.qq and q.status = 'accepted';
      create unique index on _j (j);
      analyze _j;
      -- Lines are made once per piece of work (a quote, else a job, else an invoice with no job) and shared by its documents.
      create temp table _l on commit drop as
        select w, pos, part, descr, qty, greatest(0.5, round((v * ${input.priceFactor} / qty)::numeric, 2)) as price, drawing
        from (select w, pos,
            'P' || lpad((floor(${u("w * 4 + pos", 30)} * 90000) + 10000)::int::text, 5, '0') as part,
            ${pick(["CNC turned", "Milled", "Ground", "5-axis machined", "Wire cut", "Bored", "Drilled and tapped", "Reworked"], u("w * 4 + pos", 31))} || ' ' ||
              ${pick(["spacer", "bracket", "shaft", "flange", "housing", "manifold block", "bush", "mounting plate", "adaptor", "clevis pin", "cover", "gear blank"], u("w * 4 + pos", 32))} || ', ' ||
              ${pick(["EN8", "EN24T", "304 stainless", "316 stainless", "6082-T6 aluminium", "brass CZ121", "Ti Gr5", "acetal"], u("w * 4 + pos", 33))} as descr,
            (array[1, 2, 4, 5, 10, 20, 25, 50, 100])[1 + floor(${u("w * 4 + pos", 34)} * 9)::int] as qty,
            60 + 2400 * power(${u("w * 4 + pos", 35)}, 3) as v,
            'DRG-' || (10000 + w % 90000)::text || '-' || (pos + 1)::text as drawing
          from (select q::bigint as w from _q union all select 1000000 + j from _j where q is null
                union all select 2000000 + x from generate_series(1, greatest(0, ${n.invoices})) x where ${n.invoices} > ${n.jobs - n.openJobs - n.awaitingInspection - n.cancelledJobs}
                  and x <= ${n.invoices} - ${n.jobs - n.openJobs - n.awaitingInspection - n.cancelledJobs}) works
          cross join lateral generate_series(0, floor(${u("w", 36)} * 3)::int) pos) l;
      create index on _l (w);
      analyze _l;`);

    // ---- machine time: planned on the machines' own calendar (two slots a weekday), so a machine never does two things at once
    const eligible = `kind in ('done', 'await', 'rework', 'run')`;
    await run("plan runs", `
      create temp table _slots on commit drop as
        select row_number() over (order by d, h) - 1 as s, d + h as t
        from (select d::date as d from generate_series((select d0 from _w) + 14, ${end}, interval '1 day') d where extract(dow from d) between 1 and 5) days
        cross join (values (time '07:30'), (time '12:30')) hh(h);
      create unique index on _slots (s);
      create temp table _r on commit drop as
        with e as materialized (select j, kind, row_number() over (order by j) as e from _j where ${eligible}),
        t as materialized (select count(*)::numeric as total from e),
        want as materialized (select r, ceil(r * (select total from t) / ${n.machineRuns})::bigint as e from generate_series(1, ${n.machineRuns}) r),
        r as (select r, e.j, e.kind, e, 1 + e % ${n.machines} as m from want join e using (e)),
        placed as (select *, row_number() over (partition by m order by r) as rn, count(*) over (partition by m) as cnt,
                     row_number() over (partition by j order by r desc) as from_last from r)
        select p.r, gen_random_uuid() as id, p.j, p.kind, p.m, p.from_last,
          p.rn = p.cnt and p.kind = 'run' and p.m <= greatest(1, ${n.machines} / 3) as is_open,
          ((s.t + ${u("p.r", 40)} * interval '45 minutes') at time zone 'Europe/London') as started,
          ((s.t + ${u("p.r", 40)} * interval '45 minutes' + interval '1 hour' + ${u("p.r", 41)} * interval '150 minutes') at time zone 'Europe/London') as ended,
          ${pickFrom(workshop, input.workshopIds.length, u("p.j", 42))} as who
        from placed p join _slots s on s.s = floor((p.rn - 1) * (select count(*)::numeric from _slots) / p.cnt)::bigint;
      update _r set started = ((${end} + time '07:30' + m * interval '7 minutes') at time zone 'Europe/London'), ended = null where is_open;
      create index on _r (j);
      analyze _r;
      create temp table _jr on commit drop as
        select j, min(started) as first_start, max(ended) as last_end, round((sum(extract(epoch from ended - started)) / 3600)::numeric, 2) as hours, (array_agg(m order by r))[1] as m,
          (array_agg(who order by r desc))[1] as who, bool_or(is_open) as is_open from _r group by j;
      create unique index on _jr (j);
      analyze _jr;`);

    // ---- the jobs' own dates and values
    await run("plan jobs", `
      create temp table _job on commit drop as
        select a.*, received + lead as required,
          case when kind in ('done', 'await', 'rework') then greatest(finish0, coalesce(last_end + interval '20 minutes', finish0), coalesce(started, finish0) + interval '1 hour') end as finished
        from (select b.*, case when kind in ('done', 'await', 'rework', 'run') then coalesce(first_start, ${noon(`least(${end}, received + 3)`)}) end as started,
                ${noon(`least(${end}, received + greatest(4, least(lead + floor(${u("j", 24)} * 10)::int - 6, ${end} - received)))`)} as finish0
              from (select j.*, r.first_start, r.last_end, r.hours, r.m, r.who, coalesce(r.is_open, false) as is_open,
                      least(${day("j.xd")}, (r.first_start at time zone 'Europe/London')::date - 1) as received, j.xd - floor(j.xd) as frac,
                      coalesce(j.q, 1000000 + j.j)::bigint as w
                    from _j j left join _jr r using (j)) b) a;
      update _job set finished = null where kind in ('run', 'setup', 'new', 'cancelled');
      alter table _job add column inspected timestamptz, add column value numeric;
      update _job set inspected = least(finished + interval '3 hours', ((${end} + time '17:30') at time zone 'Europe/London')) where kind = 'done';
      update _job set inspected = finished + interval '5 minutes' where inspected < finished;
      update _job b set value = x.net from (select w, sum(round(qty * price, 2)) as net from _l group by w) x where x.w = b.w;
      create unique index on _job (j);
      analyze _job;`);

    // ---- RFQs and quotes
    const quotedRfqs = Math.floor(n.rfqs * 0.45);
    await run("rfqs", `
      create temp table _rfq on commit drop as
        select r, gen_random_uuid() as id, q.q, coalesce(q.cust, 1 + floor(${n.customers} * power(${u("r", 50)}, 2.2))::int) as cust,
          coalesce(${at("q.d", "q.frac")} - interval '1 day', ${at(`(${end} - (${n.rfqs} - r)::int % 25)`, u("r", 51))}) as ts
        from generate_series(1, ${n.rfqs}) r
        left join _q q on r <= ${quotedRfqs} and q.q = ${n.quotes} - 3 * r;
      insert into public.rfqs (id, organization_id, customer, email, phone, description, quantity, material, estimated_value, status, notes, created_by, created_at, updated_at)
        select f.id, ${org}, c.name, 'buyer.c' || c.i || ${lit(`.${input.tag}@example.test`)}, '01632 962' || lpad((r % 1000)::text, 3, '0'),
          'Please quote for a batch of machined parts to the drawings supplied (synthetic request ' || r || ').', (array[1, 5, 10, 25, 50, 100])[1 + r % 6],
          ${pick(["EN8", "EN24T", "316 stainless", "6082-T6 aluminium"], u("r", 52))}, round((100 + 4000 * ${u("r", 53)})::numeric, 2),
          case when f.q is not null then 'quoted' else (array['new', 'clarification', 'ready', 'new'])[1 + r % 4] end, null, ${office}, f.ts, f.ts
        from _rfq f join _c c on c.i = f.cust order by r;`);
    await run("quotes", `
      insert into public.quotes (id, organization_id, quote_ref, rfq_id, customer, description, total_value, status, valid_until, terms, customer_notes, vat_enabled, customer_po,
          issuer_snapshot, customer_snapshot, sent_at, sent_by, accepted_at, accepted_by, rejected_at, created_by, created_at, updated_at)
        select q.id, ${org}, ${ref("QUO", `${input.refBase} + q.q`)}, f.id, c.name, t.first_descr, t.net + t.vat, q.status, q.d + 30, '30 days', case when q.q % 5 = 0 then 'Delivery 3 to 4 weeks from order.' end, true,
          case when q.status = 'accepted' then 'PO' || (40000 + q.q) end,
          case when q.d > ${end} - 365 then s.issuer end, case when q.d > ${end} - 365 then jsonb_build_object('name', c.name, 'address', c.address, 'found', true) end,
          case when q.status <> 'draft' then q.ts end, case when q.status <> 'draft' then ${office} end,
          case when q.status = 'accepted' then dec.ts end, case when q.status = 'accepted' then ${office} end, case when q.status = 'rejected' then dec.ts end,
          ${office}, q.ts, case when q.status in ('accepted', 'rejected') then dec.ts else q.ts end
        from (select _q.*, ${at("d", "frac")} as ts from _q) q
        join _c c on c.i = q.cust
        join (select w, sum(round(qty * price, 2)) as net, sum(round(round(qty * price, 2) * 0.2, 2)) as vat, (array_agg(descr order by pos))[1] as first_descr from _l group by w) t on t.w = q.q
        left join _rfq f on f.q = q.q
        left join _job j on j.q = q.q
        cross join lateral (select greatest(q.ts, least(coalesce(${at("j.received", "j.frac")}, q.ts + interval '6 days'), ((${end} + time '16:00') at time zone 'Europe/London'))) as ts) dec
        cross join (select public.issuer_snapshot(${org}) as issuer) s
        order by q.q;
      insert into public.quote_line_items (organization_id, quote_id, position, description, quantity, unit_price, vat_pct, part_number, drawing_number, drawing_revision, created_at)
        select ${org}, q.id, l.pos, l.descr, l.qty, l.price, 20, l.part, l.drawing, 'A', ${at("q.d", "q.frac")} from _q q join _l l on l.w = q.q order by q.q, l.pos;`);

    // ---- jobs
    await run("jobs", `
      insert into public.jobs (id, organization_id, job_no, quote_id, quote_ref, customer, description, stage, status, due_date, date_required, date_received, specification, drawings, started_at, started_by,
          finished_at, finished_by, inspected_at, inspected_by, inspected_by_user, customer_po, drawing_no, drawing_revision, quantity_required, material_required, material_ordered, material_ordered_at,
          material_supplier, material_cert_no, heat_cast_no, machine_1, program_1, job_time_quoted_hr, job_time_taken_hr, checklist, checked_by, assigned_to, assigned_at, assigned_by, created_by, created_at, updated_at)
        select j.id, ${org}, ${ref("J", `${input.refBase} + j.j`)}, q.id, case when q.id is not null then ${ref("QUO", `${input.refBase} + q.q`)} end, c.name, l.descr,
          case j.kind when 'done' then 'complete' when 'await' then 'inspection' when 'rework' then 'rework' when 'run' then 'machining' when 'setup' then 'setup' else 'material' end,
          case when j.kind = 'cancelled' then 'cancelled' when j.kind in ('new', 'setup', 'run') and ${u("j.j", 60)} < 0.12 then 'at_risk' else 'on_track' end,
          j.required, j.required, j.received, 'Machine complete to drawing, deburr, protect threads. General tolerance +/-0.1 mm.', '[]'::jsonb,
          j.started, case when j.started is not null then coalesce(j.who, ${workshop}[1]) end, j.finished, case when j.finished is not null then coalesce(j.who, ${workshop}[1]) end,
          j.inspected, case when j.inspected is not null then 'Admin Inspector' end, case when j.inspected is not null then ${admin} end,
          case when ${u("j.j", 61)} < 0.93 then 'PO' || (40000 + coalesce(q.q, 200000 + j.j)) end, l.drawing, 'A', l.qty, split_part(l.descr, ', ', 2),
          j.kind not in ('new', 'cancelled'), case when j.kind not in ('new', 'cancelled') then j.received + 1 end, case when j.kind not in ('new', 'cancelled') then s.name end,
          case when j.kind = 'done' and j.j % 3 = 0 then 'CERT-' || j.j end, case when j.kind = 'done' and j.j % 3 = 0 then 'H' || (100000 + j.j) end,
          m.name, case when m.name is not null then 'O' || (1000 + j.j % 9000) end, round((1 + 11 * ${u("j.j", 62)})::numeric, 1), case when j.finished is not null then j.hours end,
          case when j.kind = 'done' then '{"sizes_checked": true, "parts_deburred": true, "parts_clean": true, "parts_counted": true}'::jsonb else '{}'::jsonb end,
          case when j.kind = 'done' then 'Workshop Operator' end,
          case when j.kind in ('run', 'setup') then coalesce(j.who, ${pickFrom(workshop, input.workshopIds.length, u("j.j", 42))}) end, case when j.kind in ('run', 'setup') then ts.made end, case when j.kind in ('run', 'setup') then ${office} end,
          ${office}, ts.made, coalesce(j.inspected, j.finished, j.started, ts.made)
        from _job j join _c c on c.i = j.cust join _l l on l.w = j.w and l.pos = 0 left join _q q on q.q = j.q left join _m m on m.i = j.m
        join _s s on s.i = 1 + floor(${n.suppliers} * power(${u("j.j", 63)}, 1.6))::int
        cross join lateral (select ${at("j.received", "j.frac")} as made) ts
        order by j.j;
      insert into public.job_values (job_id, organization_id, value, updated_at) select id, ${org}, value, ${at("received", "frac")} from _job order by j;`);

    // ---- purchase orders
    await run("purchase orders", `
      create temp table _po on commit drop as
        select z.*, row_number() over (order by d, x) as p from (
          select x, j.j, case when j.j is not null then least(${end}, j.received + 1) else ${day(`x::float8 / ${n.purchaseOrders} * (select days from _w)`)} end as d
          from generate_series(1, ${n.purchaseOrders}) x left join _job j on ${u("x", 70)} < 0.55 and j.j = ceil(x * ${n.jobs}::numeric / ${n.purchaseOrders})::int) z;
      insert into public.purchase_orders (id, organization_id, po_ref, po_number, supplier, order_date, expected_delivery, items, total_value, status, notes, vat_enabled, sent_at, received_at, received_by, sent_by_name, job_id, created_by, created_at, updated_at)
        select gen_random_uuid(), ${org}, ${ref("PO", `${input.refBase} + p`)}, ${ref("PO", `${input.refBase} + p`)}, s.name, d, d + 7, i.items, i.net, st.status, case when p % 11 = 0 then 'Certificates of conformity required.' end, true,
          case when st.status not in ('draft', 'issued') then ts.made end, case when st.status = 'received' then least(ts.made + interval '1 day' * (3 + p % 8), ((${end} + time '15:00') at time zone 'Europe/London')) end,
          case when st.status = 'received' then ${office} end, case when st.status <> 'draft' then 'Office User' end, j.id, ${office}, ts.made, ts.made
        from _po join _s s on s.i = 1 + floor(${n.suppliers} * power(${u("p", 71)}, 1.6))::int left join _job j on j.j = _po.j
        cross join lateral (select ${at("d", u("p", 72))} as made) ts
        cross join lateral (select case when ${n.purchaseOrders} - p < ${Math.max(2, Math.round(n.purchaseOrders * 0.007))} then 'draft'
              when ${n.purchaseOrders} - p < ${Math.max(6, Math.round(n.purchaseOrders * 0.05))} then (array['sent', 'confirmed', 'sent', 'issued', 'partial_received'])[1 + p % 5]
              when ${u("p", 73)} < 0.01 then 'cancelled' else 'received' end as status) st
        cross join lateral (select jsonb_agg(jsonb_build_object('description', y.descr, 'qty', y.qty, 'unit_price', y.price, 'vat_pct', 20, 'vat_exempt', false) order by y.pos) as items, sum(round(y.qty * y.price, 2)) as net
            from (select pos, ${pick(["EN8 round bar", "304 sheet 3 mm", "6082 plate 20 mm", "Zinc plating", "Heat treat to 45 HRC", "M8 cap screws", "Carbide inserts", "EN24T billet"], u("_po.p * 4 + pos", 74))} as descr,
                    (array[1, 2, 5, 10, 20, 50])[1 + floor(${u("_po.p * 4 + pos", 75)} * 6)::int] as qty, round((4 + 90 * ${input.priceFactor} * power(${u("_po.p * 4 + pos", 76)}, 2))::numeric, 2) as price
                  from generate_series(0, (_po.p % 3)::int) pos) y) i
        order by p;`);

    // ---- invoices, payments, credit notes
    const fullCredit = Math.round(n.creditNotes * 0.25);
    const draftCredit = Math.max(1, Math.round(n.creditNotes * 0.12));
    await run("plan invoices", `
      create temp table _i on commit drop as
        with done as (select j, w, cust, (finished at time zone 'Europe/London')::date as fin, row_number() over (order by (k > 200) desc, ${u("j", 80)}) as keep from _job where kind = 'done'),
        src as (
          select j, w, cust, least(${end}, fin + 1 + (j % 3)::int) as d from done where keep <= ${n.invoices}
          union all
          select null, 2000000 + x, 1 + floor(${n.customers} * power(${u("x", 81)}, 2.2))::int, ${day(`${u("x", 82)} * (select days from _w)`)}
          from generate_series(1, ${n.invoices} - (select count(*) from done)) x),
        ordered as (select *, row_number() over (order by d, w) as i, count(*) over () as total from src)
        select o.*, o.total - o.i as newer, gen_random_uuid() as id, ${u("o.i", 83)} >= 0.02 as vat_on,
          case when ${u("o.i", 84)} < 0.1 then round((12 + 30 * ${u("o.i", 85)})::numeric, 2) else 0 end as carriage, 'paid'::text as status, 0::numeric as credited, 0::numeric as paid from ordered o;
      create unique index on _i (i);
      create temp table _il on commit drop as
        select gen_random_uuid() as id, i.i, l.pos, l.descr, l.qty, l.price, round(l.qty * l.price, 2) as net, case when i.vat_on then round(round(l.qty * l.price, 2) * 0.2, 2) else 0 end as vat from _i i join _l l on l.w = i.w;
      create index on _il (i);
      alter table _i add column net numeric, add column vat numeric, add column total_due numeric, add column lines int;
      update _i set net = t.net, vat = t.vat + case when vat_on then round(carriage * 0.2, 2) else 0 end, lines = t.lines from (select i, sum(net) as net, sum(vat) as vat, count(*) as lines from _il group by i) t where t.i = _i.i;
      update _i set total_due = net + vat + carriage;
      update _i set status = 'draft' where i in (select i from _i where newer < ${Math.ceil(n.draftInvoices * 2.5)} order by ${u("i", 94)} limit ${n.draftInvoices});
      update _i set status = case when ${u("i", 86)} < 0.15 then 'partial' when ${u("i", 86)} < 0.8 then 'sent' else 'issued' end
        where i in (select i from _i where status = 'paid' and newer < ${n.draftInvoices + Math.ceil(n.unpaidInvoices * 2.5)} order by ${u("i", 87)} limit ${n.unpaidInvoices});
      update _i set status = 'void' where i in (select i from _i where status = 'paid' and newer > ${n.draftInvoices + n.unpaidInvoices * 3} order by ${u("i", 88)} limit ${Math.max(1, Math.round(n.invoices * 0.003))});
      analyze _i; analyze _il;
      create temp table _cn on commit drop as
        select row_number() over (order by d, i) as c, i, how, gen_random_uuid() as id, least(${end}, d + 2 + (i % 9)::int) as d from (
          select i, d, case when pickd <= ${fullCredit} then 'full' when pickd <= ${fullCredit + draftCredit} then 'draft' else 'part' end as how
          from (select i, d, row_number() over (order by ${u("i", 89)}) as pickd from _i where status = 'paid' and vat_on and carriage = 0 and lines >= 2 and newer > ${n.draftInvoices + n.unpaidInvoices}) z where pickd <= ${n.creditNotes}) y;
      update _i set status = 'credited', credited = total_due from _cn c where c.i = _i.i and c.how = 'full';
      update _i set credited = l.net + l.vat from _cn c join _il l on l.i = c.i and l.pos = 0 where c.i = _i.i and c.how = 'part';
      update _i set paid = case status when 'paid' then total_due - credited when 'partial' then round(total_due * 0.4, 2) else 0 end;
      alter table _i add column ref_no int, add column paid_on date;
      update _i set ref_no = r.n from (select i, row_number() over (order by i) as n from _i where status <> 'draft') r where r.i = _i.i;
      update _i set paid_on = d + floor((0.15 + 0.85 * ${u("i", 90)}) * least(60, ${end} - d))::int where paid > 0;`);
    await run("invoices", `
      insert into public.invoices (id, organization_id, invoice_ref, job_id, customer, description, subtotal, vat, total, status, sent_date, due_date, invoice_date, tax_point, terms, quote_ref, customer_po, carriage, carriage_vat, vat_enabled,
          amount_paid, credited_amount, paid_at, paid_by, issuer_snapshot, customer_snapshot, issued_at, issued_by, sent_by_name, sent_by_user_id, created_by, created_at, updated_at)
        select i.id, ${org}, case when i.ref_no is not null then ${ref("INV", `${input.refBase} + i.ref_no`)} end, j.id, c.name, l.descr, i.net, i.vat, i.total_due, i.status,
          case when i.status not in ('draft', 'issued') then ts.made end, i.d + 30, i.d, case when i.status <> 'draft' then i.d end, '30 days', case when j.q is not null then ${ref("QUO", `${input.refBase} + j.q`)} end,
          case when j.j is not null then 'PO' || (40000 + coalesce(j.q, 200000 + j.j)) end, i.carriage, i.carriage > 0, i.vat_on, i.paid, i.credited, case when i.status = 'paid' then ${noon("i.paid_on")} end, case when i.status = 'paid' then ${office} end,
          case when i.d > ${end} - 365 and i.status <> 'draft' then s.issuer end, case when i.d > ${end} - 365 and i.status <> 'draft' then jsonb_build_object('name', c.name, 'address', c.address, 'found', true) end,
          case when i.status <> 'draft' then ts.made end, case when i.status <> 'draft' then ${office} end, case when i.status <> 'draft' then 'Office User' end, case when i.status <> 'draft' then ${office} end,
          ${office}, ts.made, greatest(ts.made, coalesce(${noon("i.paid_on")}, ts.made))
        from _i i join _c c on c.i = i.cust join _il l on l.i = i.i and l.pos = 0 left join _job j on j.j = i.j
        cross join lateral (select ${at("i.d", u("i.i", 91))} as made) ts cross join (select public.issuer_snapshot(${org}) as issuer) s
        order by i.i;
      insert into public.invoice_line_items (id, organization_id, invoice_id, position, description, quantity, unit_price, vat_pct, line_kind, created_at)
        select l.id, ${org}, i.id, l.pos, l.descr, l.qty, l.price, 20, 'manual', ${noon("i.d")} from _il l join _i i on i.i = l.i order by l.i, l.pos;
      insert into public.invoice_payments (organization_id, invoice_id, amount, paid_on, method, reference, source, created_by, created_at)
        select ${org}, i.id, x.amount, least(i.paid_on, x.d), ${pick(["BACS", "BACS", "BACS", "BACS", "card", "cheque"], u("i.i", 92))}, 'REM-' || (${input.refBase} + i.i) || x.part, 'recorded', ${office}, ${noon("least(i.paid_on, x.d)")}
        from _i i cross join lateral (
          select i.paid - split.a as amount, i.paid_on as d, '' as part from (select case when i.status = 'paid' and ${u("i.i", 93)} < 0.08 and i.paid >= 10 then round(i.paid * 0.6, 2) else 0 end as a) split
          union all select round(i.paid * 0.6, 2), greatest(i.d, i.paid_on - 9), 'a' where i.status = 'paid' and ${u("i.i", 93)} < 0.08 and i.paid >= 10) x
        where i.paid > 0 order by i.i;`);
    await run("credit notes", `
      insert into public.credit_notes (id, organization_id, invoice_id, credit_ref, status, customer, credit_date, reason, subtotal, vat, total, vat_enabled, allocated_amount, issuer_snapshot, customer_snapshot, issued_at, issued_by, created_by, created_at, updated_at)
        select c.id, ${org}, i.id, case when c.how <> 'draft' then ${ref("CRD", `${input.refBase} + r.n`)} end, case when c.how = 'draft' then 'draft' else 'issued' end, cu.name, c.d,
          ${pick(["Parts returned", "Priced in error", "Short delivery", "Goodwill"], u("c.c", 95))}, t.net, t.vat, t.net + t.vat, true, case when c.how = 'draft' then 0 else t.net + t.vat end,
          case when c.how <> 'draft' then s.issuer end, case when c.how <> 'draft' then jsonb_build_object('name', cu.name, 'address', cu.address, 'found', true) end,
          case when c.how <> 'draft' then ${noon("c.d")} end, case when c.how <> 'draft' then ${office} end, ${office}, ${noon("c.d")}, ${noon("c.d")}
        from _cn c join _i i on i.i = c.i join _c cu on cu.i = i.cust left join (select c, row_number() over (order by c) as n from _cn where how <> 'draft') r on r.c = c.c
        join lateral (select sum(l.net) as net, sum(l.vat) as vat from _il l where l.i = c.i and (c.how = 'full' or l.pos = 0)) t on true
        cross join (select public.issuer_snapshot(${org}) as issuer) s order by c.c;
      insert into public.credit_note_lines (organization_id, credit_note_id, invoice_line_id, position, description, quantity, unit_price, vat_pct, vat_amount, created_at)
        select ${org}, c.id, l.id, l.pos, l.descr, l.qty, l.price, 20, l.vat, ${noon("c.d")} from _cn c join _il l on l.i = c.i and (c.how = 'full' or l.pos = 0) order by c.c, l.pos;
      insert into public.invoice_credit_allocations (organization_id, invoice_id, credit_note_id, amount, allocated_on, created_by, created_at)
        select ${org}, i.id, c.id, i.credited, c.d, ${office}, ${noon("c.d")} from _cn c join _i i on i.i = c.i where c.how <> 'draft' order by c.c;`);

    // ---- delivery notes
    await run("delivery notes", `
      create temp table _dn on commit drop as
        with done as materialized (select j.*, row_number() over (order by finished, j) as e from _job j where kind = 'done'),
        want as materialized (select ceil(g * (select count(*) from done)::numeric / ${n.deliveryNotes})::bigint as e from generate_series(1, ${n.deliveryNotes}) g)
        select row_number() over (order by finished, j) as x, gen_random_uuid() as id, done.id as job_id, j, w, cust, least(${end}, (finished at time zone 'Europe/London')::date + 1) as d
        from want join done using (e);
      insert into public.delivery_notes (id, organization_id, dn_number, customer, customer_id, customer_email, job_id, job_ref, invoice_id, invoice_ref, delivery_date, ship_date, tax_date, ship_via, status, notes, signed_by_name, signed_at, signed_recorded_by,
          despatched_at, despatched_by, created_by, created_at, updated_at)
        select dn.id, ${org}, ${ref("DLN", `${input.refBase} + dn.x`)}, c.name, c.id, 'accounts.c' || c.i || ${lit(`.${input.tag}@example.test`)}, dn.job_id, ${ref("J", `${input.refBase} + dn.j`)}, i.id, case when i.ref_no is not null then ${ref("INV", `${input.refBase} + i.ref_no`)} end,
          dn.d, dn.d, dn.d, ${pick(["Own van", "Courier", "Customer collects"], u("dn.x", 100))}, st.status, case when dn.x % 13 = 0 then 'Leave with goods-in.' end,
          case when st.status = 'signed' then 'Goods In' end, case when st.status = 'signed' then ts.made + interval '1 hour' end, case when st.status = 'signed' then ${office} end,
          case when st.status not in ('pending', 'awaiting') then ts.made end, case when st.status not in ('pending', 'awaiting') then ${office} end, ${office}, ts.made, ts.made
        from _dn dn join _c c on c.i = dn.cust left join _i i on i.j = dn.j
        cross join lateral (select case when ${n.deliveryNotes} - dn.x < 6 then (array['pending', 'awaiting'])[1 + dn.x % 2] when ${n.deliveryNotes} - dn.x < 20 then 'despatched'
            when ${u("dn.x", 101)} < 0.15 then 'delivered' else 'signed' end as status) st
        cross join lateral (select ${at("dn.d", `0.5 * ${u("dn.x", 102)}`)} as made) ts order by dn.x;
      insert into public.delivery_note_items (organization_id, delivery_note_id, position, description, quantity, created_at)
        select ${org}, dn.id, l.pos, l.descr, l.qty, ${noon("dn.d")} from _dn dn join _l l on l.w = dn.w order by dn.x, l.pos;`);

    // ---- machine bookings, plans, runs and the labour they record
    await run("machine work", `
      create temp table _b on commit drop as
        select z.*, gen_random_uuid() as id, greatest(1, round((2 + 12 * ${u("j", 110)})::numeric)) as est, row_number() over (partition by mm, kind = 'done' order by j) as s from (
          select j, id as job_id, kind, is_open, first_start, hours, coalesce(m, 1 + (j % ${n.machines})::int) as mm, row_number() over (partition by kind = 'done' order by j desc) as back
          from _job where kind in ('run', 'setup') or (kind = 'done' and first_start is not null)) z
        where kind <> 'done' or back <= ${n.pastBookings};
      insert into public.machine_bookings (id, organization_id, machine_id, job_id, job_no, description, start_at, estimated_hours, hours_done, status, created_at, updated_at)
        select b.id, ${org}, m.id, b.job_id, ${ref("J", `${input.refBase} + b.j`)}, l.descr,
          case when b.kind = 'done' then b.first_start when b.is_open then ((${end} + time '08:00') at time zone 'Europe/London') else (((select dd from (select ${end} + g as dd, row_number() over (order by g) as nth from generate_series(1, 400) g where extract(dow from ${end} + g) between 1 and 5) wd where nth = b.s) + time '08:00') at time zone 'Europe/London') end,
          b.est, case when b.kind = 'done' then b.est when b.is_open then least(b.est, coalesce(b.hours, 0)) else 0 end, case when b.kind = 'done' then 'complete' when b.is_open then 'running' else 'booked' end, ${noon("j.received")}, ${noon("j.received")}
        from _b b join _m m on m.i = b.mm join _job j on j.j = b.j join _l l on l.w = j.w and l.pos = 0 order by b.j;
      insert into public.job_machines (organization_id, job_id, machine_id, estimated_hours, booking_id, created_by, created_at)
        select ${org}, b.job_id, m.id, b.est, b.id, ${office}, ${noon("j.received")} from _b b join _m m on m.i = b.mm join _job j on j.j = b.j order by b.j;
      insert into public.machine_runs (id, organization_id, job_id, machine_id, booking_id, operator_id, started_at, ended_at, end_reason, ended_by, created_by, created_at)
        select r.id, ${org}, j.id, m.id, b.id, r.who, r.started, r.ended, case when r.ended is null then null when r.from_last = 1 and r.kind <> 'run' then 'finished' else 'paused' end, case when r.ended is not null then r.who end, r.who, r.started
        from _r r join _job j on j.j = r.j join _m m on m.i = r.m left join _b b on b.j = r.j and b.mm = r.m order by r.r;
      insert into public.operator_sessions (organization_id, user_id, job_id, started_at, ended_at, source, end_source, ended_by, machine_run_id, created_by, created_at, updated_at)
        select ${org}, r.who, j.id, r.started, r.ended, 'machine', case when r.ended is null then null when r.from_last = 1 and r.kind <> 'run' then 'machine_finish' else 'machine_pause' end, case when r.ended is not null then r.who end, r.id, r.who, r.started, coalesce(r.ended, r.started)
        from _r r join _job j on j.j = r.j order by r.r
        on conflict do nothing;`);

    // ---- inspections, rework and the job's own history
    await run("inspections", `
      create temp table _insp on commit drop as select j, id as job_id, kind, gen_random_uuid() as id, coalesce(inspected, finished + interval '1 hour') as ts, coalesce(who, ${workshop}[1]) as finisher from _job where kind in ('done', 'rework');
      insert into public.job_inspections (id, organization_id, job_id, result, release_decision, measured_notes, inspector_id, inspector_name, inspected_at, worksheet_version, acceptance_criteria, independent, disposition, disposition_by, finisher_ids)
        select id, ${org}, job_id, case kind when 'done' then 'pass' else 'fail' end, case kind when 'done' then 'released' else 'held' end, case kind when 'done' then 'All sizes checked to drawing, within tolerance.' else 'Bore 0.08 mm oversize on two parts.' end,
          ${admin}, 'Admin Inspector', ts, 0, 'To drawing, general tolerance +/-0.1 mm.', case kind when 'done' then true end, case kind when 'rework' then 'rework' end, case kind when 'rework' then ${admin} end, array[finisher] from _insp order by j;
      insert into public.job_rework (organization_id, job_id, inspection_id, status, reason, instructions, affects_all, quantity_affected, raised_by, raised_at)
        select ${org}, job_id, id, 'open', 'Bore 0.08 mm oversize on two parts.', 'Sleeve and re-bore the two parts, then re-inspect.', false, 2, ${admin}, ts from _insp where kind = 'rework' order by j;
      insert into public.job_flow_events (organization_id, job_id, kind, actor_user_id, actor_name, inspection_id, worksheet_version, detail, created_at)
        select ${org}, id, kind, actor, name, insp, 0, detail, ts from (
          select j.j, j.id, 'finish' as kind, coalesce(j.who, ${workshop}[1]) as actor, 'Workshop Operator' as name, null::uuid as insp, jsonb_build_object('finished_at', j.finished) as detail, j.finished as ts from _job j where j.finished is not null
          union all select p.j, p.job_id, case p.kind when 'done' then 'complete' else 'put_back' end, ${admin}, 'Admin Inspector', p.id, case p.kind when 'done' then '{"result": "pass", "independent": true}'::jsonb else '{"disposition": "rework", "replacements": false}'::jsonb end, p.ts from _insp p) e
        order by ts, j;`);

    // ---- e-mail out and in
    await run("emails", `
      insert into public.email_history (organization_id, to_email, to_name, subject, body, status, related_to_type, related_to_id, drafted_by, drafted_at, sent_at)
        select ${org}, to_email, to_name, subject, 'Dear ' || to_name || E',\\n\\n' || subject || E' is attached.\\n\\n' || repeat('This is synthetic text standing in for a normal covering message about the work. ', 3 + (e % 5)::int) || E'\\n\\nKind regards,\\nThe office',
          st.status, kind, rel, ${office}, ts, case when st.status in ('sent_via_system', 'sent_manually') then ts + interval '2 minutes' end
        from (select *, row_number() over (order by ts, rel) as e, count(*) over () as total from (
            (select 'invoice' as kind, i.id::text as rel, 'Invoice ' || i.invoice_ref as subject, i.customer as to_name, i.created_at as ts from public.invoices i where i.organization_id = ${org} and i.status <> 'draft' order by i.created_at desc limit ${Math.round(n.emails * 0.45)})
            union all (select 'quote', q.id::text, 'Quotation ' || q.quote_ref, q.customer, q.created_at from public.quotes q where q.organization_id = ${org} and q.status <> 'draft' order by q.created_at desc limit ${Math.round(n.emails * 0.3)})
            union all (select 'purchase_order', p.id::text, 'Purchase order ' || p.po_ref, p.supplier, p.created_at from public.purchase_orders p where p.organization_id = ${org} and p.status <> 'draft' order by p.created_at desc limit ${Math.round(n.emails * 0.15)})
            union all (select 'delivery_note', d.id::text, 'Delivery note ' || d.dn_number, d.customer, d.created_at from public.delivery_notes d where d.organization_id = ${org} order by d.created_at desc limit ${n.emails - Math.round(n.emails * 0.45) - Math.round(n.emails * 0.3) - Math.round(n.emails * 0.15)})) x) h
        left join _c c on h.kind <> 'purchase_order' and c.name = h.to_name left join _s s on h.kind = 'purchase_order' and s.name = h.to_name
        cross join lateral (select case when s.i is not null then 'sales.s' || s.i else 'accounts.c' || c.i end || ${lit(`.${input.tag}@example.test`)} as to_email) who
        cross join lateral (select case when h.total - h.e < 12 then 'drafted' when ${u("h.e", 120)} < 0.9 then 'sent_via_system' when ${u("h.e", 120)} < 0.96 then 'sent_manually' when ${u("h.e", 120)} < 0.98 then 'copied' else 'failed' end as status) st
        order by e;
      insert into public.inbound_emails (organization_id, graph_message_id, internet_message_id, from_address, from_name, subject, received_at, body_preview, body_text, created_at, linked_quote_id, link_status, linked_po_number)
        select ${org}, ${lit(`perf-${input.tag}-`)} || x, ${lit(`<perf-${input.tag}-`)} || x || '@example.test>', 'buyer.c' || c.i || ${lit(`.${input.tag}@example.test`)}, 'Buyer at ' || c.name,
          case when q.q is not null then 'RE: Quotation ' || ${ref("QUO", `${input.refBase} + q.q`)} else ${pick(["Request for quotation", "Delivery date please", "Purchase order attached", "Statement query", "Drawing update"], u("x", 125))} end, ts.r,
          left(b.body, 200), b.body, ts.r, q.id, case when q.q is not null then (array['manual', 'auto'])[1 + x % 2] end, case when q.q is not null and x % 3 = 0 then 'PO' || (40000 + q.q) end
        from generate_series(1, ${n.inbound}) x left join _q q on x % 4 = 0 and q.q = ${n.quotes} - 1 - x / 4 and q.status <> 'draft'
        join _c c on c.i = coalesce(q.cust, 1 + floor(${n.customers} * power(${u("x", 126)}, 2.2))::int)
        cross join lateral (select 'Hello, synthetic message ' || x || E'.\\n\\n' || repeat('Could you confirm the price and the delivery for the parts we discussed, as our customer has asked for an update. ', 2 + x % 9) || E'\\n\\nThanks' as body) b
        cross join lateral (select ${at(`(${end} - ((${n.inbound} - x) * 90 / ${n.inbound})::int)`, u("x", 127))} as r) ts order by x;`);

    // ---- clocking in and out
    await run("attendance", `
      insert into public.attendance_events (organization_id, user_id, client_op_id, action, at, device_at, source, device_label, received_at)
        select ${org}, p.who, gen_random_uuid(), a.action, t.ts, t.ts, 'clock', 'Workshop tablet', t.ts
        from generate_series(${end} - ${n.attendanceWeeks * 7 - 1}, ${end}, interval '1 day') d
        cross join unnest(${uuids(input.attendanceIds)}) with ordinality p(who, pn)
        cross join (values ('in', time '07:25'), ('break_start', time '12:00'), ('break_end', time '12:30'), ('out', time '16:30')) a(action, h)
        cross join lateral (select ((d::date + a.h + interval '1 minute' * floor(18 * ${u("(d::date - date '2020-01-01') * 100 + p.pn * 10 + extract(hour from a.h)::int % 10", 130)})) at time zone 'Europe/London') as ts) t
        where extract(dow from d) between 1 and 5 and ${u("(d::date - date '2020-01-01') * 100 + p.pn", 131)} > 0.04
        order by t.ts;`);

    // ---- what the numbering functions keep: the next number carries on after the highest one here
    await run("counters", `
      insert into public.doc_counters as c (organization_id, prefix, last)
        select ${org}, v.p, v.n from (values ('QUO', ${input.refBase + n.quotes}), ('J', ${input.refBase + Math.max(n.jobs, n.quotes)}), ('PO', ${input.refBase + n.purchaseOrders}), ('INV', ${input.refBase} + (select coalesce(max(ref_no), 0) from _i)),
          ('DLN', ${input.refBase + n.deliveryNotes}), ('CRD', ${input.refBase} + (select count(*)::int from _cn where how <> 'draft'))) v(p, n)
        on conflict (organization_id, prefix) do update set last = greatest(c.last, excluded.last);`);

    if (input.triggers === "off" && input.auditNewest > 0) {
      await db.query("set local session_replication_role = origin");
      const tables = ["customers", "quotes", "jobs", "purchase_orders", "invoices", "delivery_notes"];
      for (const table of tables) {
        // The audit log's own trigger stamps the time and the hash chain, exactly as for a live insert.
        await run("audit log", `
          insert into security_audit.audit_log (organization_id, action, entity_table, entity_id, new_data, metadata)
            select ${org}, 'INSERT', ${lit(table)}, t.id::text, to_jsonb(t), '{"source": "database_trigger"}'::jsonb
            from (select * from public.${table} where organization_id = ${org} order by created_at desc limit ${input.auditNewest}) t order by t.created_at;`);
      }
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    throw error;
  }
  return timings;
}
