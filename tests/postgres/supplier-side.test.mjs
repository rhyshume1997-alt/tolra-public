// Track F proposals proved on a throwaway Postgres (run: node scripts/test-supplier-side-proposals.mjs). The proposal files are applied UNCHANGED on
// top of tests/postgres/supplier-side-fixture.sql (stubs of the tables and helpers they name), then called as the authenticated role under row
// security, as the browser would. Each proposal's rollback is run at the end and must refuse while records exist, then remove everything.
// Inputs: TOLRA_SUPPLIER_TEST_URL (a new throwaway database on 127.0.0.1). Outputs: node:test results. Never touches any other database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
// The TypeScript copy of the 3-way match (Node strips the types), so each SQL case is checked against it.
import { matchFlags } from '../../lib/supplier-bills/match.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const orgA = randomUUID();
const orgB = randomUUID();
const people = Object.fromEntries(['admin', 'office', 'workshop', 'viewer', 'otherAdmin'].map((r) => [r, randomUUID()]));
let owner;

async function connect() {
  const value = process.env.TOLRA_SUPPLIER_TEST_URL;
  if (!value) throw new Error('Run node scripts/test-supplier-side-proposals.mjs; no database was selected.');
  const u = new URL(value);
  if (u.hostname !== '127.0.0.1' || !/^\/tolra_supplier_[a-f0-9]{16}$/.test(u.pathname) || u.pathname.slice(1) !== process.env.TOLRA_SUPPLIER_TEST_DB) throw new Error('Not the new throwaway test database.');
  const c = new pg.Client({ connectionString: value });
  await c.connect();
  return c;
}

/** Starts a browser transaction as `person` on an open connection (also used by the two-connection lock tests). */
async function beginAs(c, person, flags = {}) {
  await c.query('BEGIN');
  await c.query('SET LOCAL ROLE authenticated');
  await c.query(`SELECT set_config('test.user',$1,true), set_config('test.aal',$2,true), set_config('test.support',$3,true), set_config('test.read_only',$4,true), set_config('test.sections_hidden',$5,true)`,
    [people[person] ?? person, flags.aal ?? 'aal2', String(flags.support ?? false), String(flags.readOnly ?? false), flags.hidden ?? '']);
}
/** One browser transaction as `person` (authenticated role, row security on). Rolls back on error and rethrows. */
async function as(person, fn, flags = {}) {
  const c = await connect();
  try {
    await beginAs(c, person, flags);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}
const one = async (person, sql, args, flags) => as(person, async (c) => (await c.query(sql, args)).rows[0], flags);
/** Asserts a refusal with this SQLSTATE (and hint, when given). */
async function refused(promise, code, hint) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.code, code, `expected ${code}${hint ? `/${hint}` : ''}, got ${e.code} ${e.hint ?? ''}: ${e.message}`);
    if (hint) assert.equal(e.hint, hint, e.message);
    return true;
  });
}
const setSwitch = (marker, on) => owner.query(
  `UPDATE public.organization_settings SET hidden_nav = CASE WHEN $2 THEN array_append(array_remove(hidden_nav, $1), $1) ELSE array_remove(hidden_nav, $1) END WHERE organization_id = $3`,
  [marker, on, orgA]);
const po = async (items, status = 'sent', org = orgA) => (await owner.query(
  `INSERT INTO public.purchase_orders (organization_id, po_ref, supplier, items, status) VALUES ($1, 'PO-' || substr(md5(random()::text), 1, 6), 'Acme Steel', $2::jsonb, $3) RETURNING id`,
  [org, JSON.stringify(items), status])).rows[0].id;

before(async () => {
  owner = await connect();
  await owner.query(read('tests/postgres/supplier-side-fixture.sql'));
  await owner.query(`INSERT INTO public.organizations (id, name) VALUES ($1, 'A'), ($2, 'B')`, [orgA, orgB]);
  for (const [role, id] of Object.entries(people)) {
    await owner.query('INSERT INTO public.test_members (user_id, organization_id, role) VALUES ($1, $2, $3)', [id, role === 'otherAdmin' ? orgB : orgA, role === 'otherAdmin' ? 'admin' : role]);
  }
  await owner.query(`INSERT INTO public.organization_settings (organization_id, hidden_nav) VALUES ($1, '{}'), ($2, '{goods-in:on}')`, [orgA, orgB]);
  for (const file of ['p191_goods_in', 'p196_filed_documents', 'p192_material_certs', 'p193_supplier_bills', 'p194_supplier_quotes']) await owner.query(read(`supabase/proposals/${file}.sql`));
});
after(async () => { await owner?.end(); });

// ---------------------------------------------------------------- p191 goods in
const receive = (person, args, flags) => one(person, 'SELECT public.receive_purchase_order_lines($1,$2::jsonb,$3,$4,$5,$6,$7,$8,$9) AS r',
  [args.po, JSON.stringify(args.lines), args.on ?? null, args.ref ?? null, args.file ?? null, args.email ?? null, args.attachment ?? null, args.over ?? false, args.request ?? randomUUID()], flags).then((row) => row.r);
const inFull = (person, poId, request = randomUUID()) => one(person, 'SELECT public.receive_purchase_order_in_full($1,null,null,null,null,null,$2) AS r', [poId, request]).then((row) => row.r);
const status = async (poId) => (await owner.query('SELECT status, received_at FROM public.purchase_orders WHERE id = $1', [poId])).rows[0];
const items3 = [{ description: 'Bar 25mm', qty: 10, unit_price: 4 }, { description: 'Hex 19', qty: 5, unit_price: 2 }, { description: 'Plate', qty: 2, unit_price: 30 }];

test('p191: switch off refuses; wrong people are refused', async () => {
  const id = await po(items3);
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }] }), '42501', 'switch_off');
  await setSwitch('goods-in:on', true);
  for (const p of ['workshop', 'viewer']) await refused(receive(p, { po: id, lines: [{ line: 0, qty: 1 }] }), '42501');
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }] }, { support: true }), '42501');
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }] }, { readOnly: true }), '42501');
  await refused(receive('admin', { po: id, lines: [{ line: 0, qty: 1 }] }, { aal: 'aal1' }), '42501');
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }] }, { hidden: 'purchase-orders' }), '42501');
  await refused(receive('otherAdmin', { po: id, lines: [{ line: 0, qty: 1 }] }), 'P0002');
  assert.equal((await status(id)).status, 'sent');
});

test('p191: partial, repeat, over-delivery, full, refusals', async () => {
  await setSwitch('goods-in:on', true);
  const id = await po(items3);
  const file = (await owner.query(`INSERT INTO public.document_attachments (organization_id, purchase_order_id, file_name) VALUES ($1,$2,'dn.pdf') RETURNING id`, [orgA, id])).rows[0].id;
  const email = (await owner.query(`INSERT INTO public.inbound_emails (organization_id, subject) VALUES ($1,'Delivery note') RETURNING id`, [orgA])).rows[0].id;
  const request = randomUUID();
  const graphId = 'AAMkAGI2THVSAAA=' + 'x'.repeat(1008); // Track C's Microsoft Graph attachment id: text, not a uuid (1,024 here)
  const first = await receive('office', { po: id, lines: [{ line: 0, qty: 4 }], ref: ' DN-881 ', file, email, attachment: graphId, request });
  assert.match(first.grn_no, /^GRN-\d{4}$/);
  assert.equal(first.po_status, 'partial_received');
  assert.equal((await status(id)).received_at, null);
  const again = await receive('office', { po: id, lines: [{ line: 0, qty: 4 }], request });
  assert.equal(again.repeat, true);
  assert.equal(again.grn_no, first.grn_no);
  await refused(receive('office', { po: await po(items3), lines: [{ line: 0, qty: 1 }], request }), '22023', 'request_reused');
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 7 }] }), '55000', 'over_received');
  const bad = [
    [{ po: id, lines: [{ line: 3, qty: 1 }] }, 'bad_line'], [{ po: id, lines: [{ line: 0, qty: 1 }, { line: 0, qty: 1 }] }, 'bad_line'],
    [{ po: id, lines: [{ line: 0, qty: 0 }] }, 'bad_qty'], [{ po: id, lines: [{ line: 0, qty: -1 }] }, 'bad_qty'], [{ po: id, lines: [{ line: 0, qty: 1.2345 }] }, 'bad_qty'],
    [{ po: id, lines: [{ line: 0, qty: 'abc' }] }, 'bad_qty'], [{ po: id, lines: [] }, 'bad_lines'], [{ po: id, lines: [{ line: 0, qty: 1 }], on: '2099-01-01' }, 'bad_date'],
    [{ po: id, lines: [{ line: 0, qty: 1 }], on: '2020-01-01' }, 'bad_date'], [{ po: id, lines: [{ line: 0, qty: 1 }], ref: 'x'.repeat(101) }, 'bad_ref'],
  ];
  for (const [args, hint] of bad) await refused(receive('office', args), '22023', hint);
  const otherFile = (await owner.query(`INSERT INTO public.document_attachments (organization_id, purchase_order_id, file_name) VALUES ($1,$2,'x.pdf') RETURNING id`, [orgA, await po(items3)])).rows[0].id;
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }], file: otherFile }), '22023', 'bad_attachment');
  const foreignEmail = (await owner.query(`INSERT INTO public.inbound_emails (organization_id, subject) VALUES ($1,'x') RETURNING id`, [orgB])).rows[0].id;
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }], email: foreignEmail }), '22023', 'bad_email');
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }], attachment: 'AAMkAGI2THVSAAA=' }), '22023', 'bad_attachment');
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }], email, attachment: '   ' }), '22023', 'bad_attachment');
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }], email, attachment: 'x'.repeat(1025) }), '22023', 'bad_attachment');
  const over = await receive('admin', { po: id, lines: [{ line: 0, qty: 7 }], over: true });
  assert.equal(over.po_status, 'partial_received');
  assert.equal((await owner.query('SELECT over_delivery_accepted FROM public.goods_receipts WHERE grn_no = $1 AND organization_id = $2', [over.grn_no, orgA])).rows[0].over_delivery_accepted, true);
  const done = await receive('office', { po: id, lines: [{ line: 1, qty: 5 }, { line: 2, qty: 2 }] });
  assert.equal(done.po_status, 'received');
  assert.notEqual((await status(id)).received_at, null);
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }] }), '55000', 'not_receivable');
  await refused(receive('office', { po: await po(items3, 'draft'), lines: [{ line: 0, qty: 1 }] }), '55000', 'not_receivable');
  // stored facts and audit
  const rows = (await owner.query('SELECT supplier_dn_ref, supplier_dn_attachment_id, inbound_email_id, graph_attachment_id, po_status_before, po_status_after FROM public.goods_receipts WHERE purchase_order_id = $1 ORDER BY received_at, id', [id])).rows;
  assert.equal(rows.length, 3);
  assert.deepEqual([rows[0].supplier_dn_ref, rows[0].supplier_dn_attachment_id, rows[0].inbound_email_id, rows[0].graph_attachment_id, rows[0].po_status_before], ['DN-881', file, email, graphId, 'sent']);
  const audit = (await owner.query(`SELECT new_data::text AS d FROM security_audit.audit_log WHERE entity_table = 'goods_receipts'`)).rows.map((r) => r.d).join(' ');
  assert.doesNotMatch(audit, /DN-881/);
  // deleting the email empties both links on the GRN (the Graph id is never kept without its email)
  await owner.query('DELETE FROM public.inbound_emails WHERE id = $1', [email]);
  const gone = (await owner.query('SELECT inbound_email_id, graph_attachment_id FROM public.goods_receipts WHERE purchase_order_id = $1 AND supplier_dn_ref = $2', [id, 'DN-881'])).rows[0];
  assert.deepEqual([gone.inbound_email_id, gone.graph_attachment_id], [null, null]);
});

test('p191: in full books only what is outstanding; a PO with no lines; GRN numbers do not repeat', async () => {
  await setSwitch('goods-in:on', true);
  const id = await po([{ description: 'A', qty: 3 }, { description: 'B', qty: 2 }]);
  await receive('office', { po: id, lines: [{ line: 0, qty: 1 }] });
  const full = await inFull('office', id);
  assert.equal(full.po_status, 'received');
  const lines = (await owner.query(`SELECT po_line_index, qty_received::text AS q FROM public.goods_receipt_lines l JOIN public.goods_receipts g ON g.id = l.goods_receipt_id WHERE g.grn_no = $1 AND g.organization_id = $2 ORDER BY 1`, [full.grn_no, orgA])).rows;
  assert.deepEqual(lines.map((l) => [l.po_line_index, Number(l.q)]), [[0, 2], [1, 2]]);
  const lump = await po([], 'confirmed');
  const whole = await inFull('admin', lump);
  assert.equal(whole.po_status, 'received');
  assert.equal(whole.lines, 0);
  const numbers = (await owner.query('SELECT grn_no FROM public.goods_receipts WHERE organization_id = $1', [orgA])).rows.map((r) => r.grn_no);
  assert.equal(new Set(numbers).size, numbers.length);
});

test('p191: GRN numbers grow past 9999 (GRN-9999 then GRN-10000, never a truncated GRN-1000)', async () => {
  await setSwitch('goods-in:on', true);
  const id = await po([{ description: 'A', qty: 5 }]);
  await owner.query(`INSERT INTO public.goods_receipts (organization_id, purchase_order_id, grn_no, received_on, po_status_before, po_status_after, request_id, received_by)
                     VALUES ($1,$2,'GRN-1000',current_date,'sent','partial_received',$3,$4), ($1,$2,'GRN-9999',current_date,'sent','partial_received',$5,$4)`,
    [orgA, id, randomUUID(), people.office, randomUUID()]);
  const next = await receive('office', { po: id, lines: [{ line: 0, qty: 1 }] });
  assert.equal(next.grn_no, 'GRN-10000');
  const after = await receive('office', { po: id, lines: [{ line: 0, qty: 1 }] });
  assert.equal(after.grn_no, 'GRN-10001');
});

test('p191: void the latest only, puts the PO status back, and quantities ignore it', async () => {
  await setSwitch('goods-in:on', true);
  const id = await po([{ description: 'A', qty: 3 }]);
  const g1 = await receive('office', { po: id, lines: [{ line: 0, qty: 1 }] });
  const g2 = await receive('office', { po: id, lines: [{ line: 0, qty: 2 }] });
  assert.equal(g2.po_status, 'received');
  const id1 = (await owner.query('SELECT id FROM public.goods_receipts WHERE grn_no = $1 AND organization_id = $2', [g1.grn_no, orgA])).rows[0].id;
  const id2 = (await owner.query('SELECT id FROM public.goods_receipts WHERE grn_no = $1 AND organization_id = $2', [g2.grn_no, orgA])).rows[0].id;
  await refused(one('office', 'SELECT public.void_goods_receipt($1,$2)', [id1, 'wrong qty']), '55000', 'not_latest');
  await refused(one('office', 'SELECT public.void_goods_receipt($1,$2)', [id2, 'no']), '22023', 'bad_reason');
  await one('office', 'SELECT public.void_goods_receipt($1,$2)', [id2, 'counted twice']);
  assert.deepEqual(await status(id), { status: 'partial_received', received_at: null });
  await refused(one('office', 'SELECT public.void_goods_receipt($1,$2)', [id2, 'again']), '55000', 'already_voided');
  const again = await receive('office', { po: id, lines: [{ line: 0, qty: 2 }] });
  assert.equal(again.po_status, 'received');
  await owner.query(`UPDATE public.purchase_orders SET status = 'cancelled' WHERE id = $1`, [id]);
  const id3 = (await owner.query('SELECT id FROM public.goods_receipts WHERE grn_no = $1 AND organization_id = $2', [again.grn_no, orgA])).rows[0].id;
  await refused(one('office', 'SELECT public.void_goods_receipt($1,$2)', [id3, 'mistake']), '55000', 'po_changed');
});

test('p191: row security and append-only', async () => {
  await setSwitch('goods-in:on', true);
  const id = await po([{ description: 'A', qty: 3 }]);
  await receive('office', { po: id, lines: [{ line: 0, qty: 1 }] });
  const count = (person, flags) => as(person, async (c) => (await c.query('SELECT count(*)::int AS n FROM public.goods_receipts WHERE purchase_order_id = $1', [id])).rows[0].n, flags);
  assert.equal(await count('admin'), 1);
  assert.equal(await count('office'), 1);
  assert.equal(await count('workshop'), 0);
  assert.equal(await count('viewer'), 0);
  assert.equal(await count('otherAdmin'), 0);
  assert.equal(await count('office', { hidden: 'purchase-orders' }), 0);
  await refused(as('admin', (c) => c.query(`UPDATE public.goods_receipts SET supplier_dn_ref = 'x' WHERE purchase_order_id = $1`, [id])), '42501');
  await refused(as('admin', (c) => c.query(`DELETE FROM public.goods_receipt_lines WHERE purchase_order_id = $1`, [id])), '42501');
  await refused(owner.query(`UPDATE public.goods_receipts SET grn_no = 'GRN-9999' WHERE purchase_order_id = $1`, [id]), '42501', 'append_only');
  await refused(owner.query(`UPDATE public.goods_receipt_lines SET qty_received = 9 WHERE purchase_order_id = $1`, [id]), '42501', 'append_only');
  // Deleting the PO file a receipt names empties the link (ON DELETE SET NULL), which the guard allows.
  const id2 = await po([{ description: 'A', qty: 3 }]);
  const file = (await owner.query(`INSERT INTO public.document_attachments (organization_id, purchase_order_id, file_name) VALUES ($1,$2,'dn.pdf') RETURNING id`, [orgA, id2])).rows[0].id;
  await receive('office', { po: id2, lines: [{ line: 0, qty: 1 }], file });
  await owner.query('DELETE FROM public.document_attachments WHERE id = $1', [file]);
  assert.equal((await owner.query('SELECT supplier_dn_attachment_id FROM public.goods_receipts WHERE purchase_order_id = $1', [id2])).rows[0].supplier_dn_attachment_id, null);
});

// ---------------------------------------------------------------- p196 filed documents (table only: no storage schema in this fixture)
test('p196: admin and office file a document in their own kind folder; nobody updates or deletes', async () => {
  const path = `${orgA}/supplier-bill/1-bill.pdf`;
  const insertDoc = (person, kind, file, flags) => one(person, `INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,$2,'x.pdf',$3,$4)`,
    [orgA, kind, `${orgA}/${kind.replace('_', '-')}/${file}`, people[person]], flags);
  // every switch off: nothing can be filed (and the rollback is not blocked by a stray file)
  await refused(insertDoc('office', 'supplier_bill', '0-off.pdf'), '42501');
  await refused(insertDoc('admin', 'supplier_quote', '0-off.pdf'), '42501');
  await refused(insertDoc('admin', 'complaint', '0-off.pdf'), '42501');
  // each kind needs its own switch, and the four supplier kinds the purchase-orders section
  await setSwitch('supplier-bills:on', true);
  await refused(insertDoc('office', 'supplier_quote', '0-q.pdf'), '42501');
  await refused(insertDoc('office', 'supplier_bill', '0-h.pdf', { hidden: 'purchase-orders' }), '42501');
  await setSwitch('supplier-bills:on', false);
  await setSwitch('supplier-quotes:on', true);
  await refused(insertDoc('office', 'supplier_bill', '0-b.pdf'), '42501');
  await setSwitch('supplier-quotes:on', false);
  await setSwitch('complaints:on', true);
  await refused(insertDoc('office', 'supplier_credit', '0-c.pdf'), '42501');
  await setSwitch('complaints:on', false);
  await setSwitch('supplier-bills:on', true);
  await setSwitch('complaints:on', true);
  const row = await one('office', `INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, mime_type, size_bytes, uploaded_by) VALUES ($1,'supplier_bill','bill.pdf',$2,'application/pdf',10,$3) RETURNING id`, [orgA, path, people.office]);
  assert.ok(row.id);
  await refused(one('office', `INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'supplier_bill','x.pdf',$2,$3)`, [orgA, `${orgA}/complaint/2-x.pdf`, people.office]), '23514');
  await refused(one('workshop', `INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'complaint','x.pdf',$2,$3)`, [orgA, `${orgA}/complaint/3-x.pdf`, people.workshop]), '42501');
  await refused(one('office', `INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'complaint','x.pdf',$2,$3)`, [orgA, `${orgA}/complaint/4-x.pdf`, people.admin]), '42501');
  await refused(as('admin', (c) => c.query('UPDATE public.filed_documents SET file_name = $1', ['y'])), '42501');
  await refused(as('admin', (c) => c.query('DELETE FROM public.filed_documents')), '42501');
  const seen = (person) => as(person, async (c) => (await c.query('SELECT count(*)::int AS n FROM public.filed_documents')).rows[0].n);
  assert.equal(await seen('admin'), 1);
  assert.equal(await seen('viewer'), 0);
  assert.equal(await seen('otherAdmin'), 0);
  // reading needs no switch, but a supplier file needs the purchase-orders section
  await setSwitch('supplier-bills:on', false);
  await setSwitch('complaints:on', false);
  assert.equal(await seen('admin'), 1);
  assert.equal(await as('office', async (c) => (await c.query('SELECT count(*)::int AS n FROM public.filed_documents')).rows[0].n, { hidden: 'purchase-orders' }), 0);
  // the bucket's rules: a browser session can neither change a file nor delete a registered one (stub storage schema only)
  const hasStorage = (await owner.query(`SELECT to_regclass('storage.objects') IS NOT NULL AS ok`)).rows[0].ok;
  if (hasStorage) {
    const restrictive = (await owner.query(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'RESTRICTIVE' AND policyname LIKE 'filed-documents%'`)).rows[0].n;
    assert.equal(restrictive, 3);
  }
});

// ---------------------------------------------------------------- p192 material certs
const recordCert = (person, a, flags) => one(person, 'SELECT public.record_material_cert($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS r',
  [a.po, a.line ?? 0, a.job ?? null, a.file ?? null, a.jobFile ?? null, a.cert ?? null, a.heat ?? null, a.source ?? 'file_name', a.email ?? null, a.attachment ?? null, a.request ?? randomUUID()], flags).then((row) => row.r);
const certRow = async (id) => (await owner.query('SELECT * FROM public.material_certs WHERE id = $1', [id])).rows[0];
async function certSetup() {
  const id = await po(items3);
  const job = (await owner.query(`INSERT INTO public.jobs (organization_id, job_no, heat_cast_no) VALUES ($1,'J-1','typed by hand') RETURNING id`, [orgA])).rows[0].id;
  const file = (await owner.query(`INSERT INTO public.document_attachments (organization_id, purchase_order_id, file_name) VALUES ($1,$2,'MTC_12345_Heat_A1234B.pdf') RETURNING id`, [orgA, id])).rows[0].id;
  const jobFile = (await owner.query(`INSERT INTO public.job_files (organization_id, job_id, kind) VALUES ($1,$2,'cert') RETURNING id`, [orgA, job])).rows[0].id;
  return { id, job, file, jobFile };
}

test('p192: switch off refuses; wrong people are refused', async () => {
  const { id, file } = await certSetup();
  await refused(recordCert('office', { po: id, file }), '42501', 'switch_off');
  await setSwitch('material-certs:on', true);
  for (const p of ['workshop', 'viewer']) await refused(recordCert(p, { po: id, file }), '42501');
  await refused(recordCert('office', { po: id, file }, { support: true }), '42501');
  await refused(recordCert('office', { po: id, file }, { readOnly: true }), '42501');
  await refused(recordCert('admin', { po: id, file }, { aal: 'aal1' }), '42501');
  await refused(recordCert('office', { po: id, file }, { hidden: 'purchase-orders' }), '42501');
  await owner.query(`UPDATE public.organization_settings SET hidden_nav = array_append(hidden_nav, 'material-certs:on') WHERE organization_id = $1`, [orgB]);
  await refused(recordCert('otherAdmin', { po: id, file }), 'P0002');
});

test('p192: record, repeat, refusals, confirm, remove; the worksheet heat no is never written', async () => {
  await setSwitch('material-certs:on', true);
  const { id, job, file, jobFile } = await certSetup();
  const request = randomUUID();
  const rec = await recordCert('office', { po: id, line: 1, job, file, jobFile, cert: ' 12345 ', heat: 'A1234B', request });
  assert.equal(rec.state, 'suggested');
  let row = await certRow(rec.material_cert_id);
  assert.deepEqual([row.suggested_cert_no, row.suggested_heat_no, row.cert_no, row.heat_no, row.po_line_description], ['12345', 'A1234B', null, null, 'Hex 19']);
  assert.equal((await recordCert('office', { po: id, line: 1, job, file, jobFile, request })).repeat, true);
  await refused(recordCert('office', { po: id, line: 2, job, file, jobFile, request }), '22023', 'request_reused');
  // a repeat must be the same press: another job or file under the same id is refused, never answered with this record
  await refused(recordCert('office', { po: id, line: 1, file, jobFile, request }), '22023', 'request_reused');
  await refused(recordCert('office', { po: id, line: 1, job, jobFile, request }), '22023', 'request_reused');
  const foreignJob = (await owner.query(`INSERT INTO public.jobs (organization_id, job_no) VALUES ($1,'X') RETURNING id`, [orgB])).rows[0].id;
  const drawing = (await owner.query(`INSERT INTO public.job_files (organization_id, job_id, kind) VALUES ($1,$2,'drawing') RETURNING id`, [orgA, job])).rows[0].id;
  const otherFile = (await owner.query(`INSERT INTO public.document_attachments (organization_id, purchase_order_id, file_name) VALUES ($1,$2,'x.pdf') RETURNING id`, [orgA, await po(items3)])).rows[0].id;
  const foreignEmail = (await owner.query(`INSERT INTO public.inbound_emails (organization_id, subject) VALUES ($1,'x') RETURNING id`, [orgB])).rows[0].id;
  const ownEmail = (await owner.query(`INSERT INTO public.inbound_emails (organization_id, subject) VALUES ($1,'Cert') RETURNING id`, [orgA])).rows[0].id;
  await refused(recordCert('office', { po: await po(items3, 'draft'), file }), '55000', 'po_not_issued');
  await refused(recordCert('office', { po: await po(items3, 'cancelled'), file }), '55000', 'po_not_issued');
  const bad = [[{ line: 7, file }, 'bad_line'], [{ job: foreignJob, file }, 'bad_job'], [{}, 'no_file'], [{ attachment: 'AAMkAGI2THVSAAA=' }, 'bad_attachment'], [{ email: ownEmail, attachment: 'x'.repeat(1025) }, 'bad_attachment'], [{ file: otherFile }, 'bad_attachment'],
    [{ job, jobFile: drawing }, 'bad_job_file'], [{ jobFile }, 'bad_job_file'], [{ file, email: foreignEmail }, 'bad_email'], [{ file, source: 'ai' }, 'bad_source']];
  for (const [a, hint] of bad) await refused(recordCert('office', { po: id, ...a }), '22023', hint);
  // the cert straight from the email: Track C's Graph attachment id (text, not a uuid) with this company's email, kept as given
  const fromEmail = await recordCert('office', { po: id, email: ownEmail, attachment: 'AAMkAGI2THVSAAA+b/c=', source: 'email_subject' });
  row = await certRow(fromEmail.material_cert_id);
  assert.deepEqual([row.inbound_email_id, row.graph_attachment_id], [ownEmail, 'AAMkAGI2THVSAAA+b/c=']);
  await owner.query('DELETE FROM public.inbound_emails WHERE id = $1', [ownEmail]); // both links empty together
  row = await certRow(fromEmail.material_cert_id);
  assert.deepEqual([row.inbound_email_id, row.graph_attachment_id], [null, null]);
  // a suggestion outside the rule is stored as nothing, never refused
  const odd = await recordCert('office', { po: id, file, cert: '12;DROP', heat: '' });
  row = await certRow(odd.material_cert_id);
  assert.deepEqual([row.suggested_cert_no, row.suggested_heat_no], [null, null]);
  // confirm
  await refused(one('office', 'SELECT public.confirm_material_cert($1,$2,$3)', [rec.material_cert_id, '', ' ']), '22023', 'no_number');
  await refused(one('office', 'SELECT public.confirm_material_cert($1,$2,$3)', [rec.material_cert_id, '12;DROP', null]), '22023', 'bad_number');
  await one('office', 'SELECT public.confirm_material_cert($1,$2,$3)', [rec.material_cert_id, '12345', 'A1234C']);
  row = await certRow(rec.material_cert_id);
  assert.deepEqual([row.state, row.cert_no, row.heat_no, row.confirmed_by], ['confirmed', '12345', 'A1234C', people.office]);
  const audit = (await owner.query(`SELECT new_data FROM security_audit.audit_log WHERE action = 'material_cert.confirm' AND entity_id = $1`, [rec.material_cert_id])).rows[0].new_data;
  assert.equal(audit.matches_suggestion, false);
  assert.doesNotMatch(JSON.stringify(audit), /A1234C/);
  await refused(one('office', 'SELECT public.confirm_material_cert($1,$2,$3)', [rec.material_cert_id, '1', null]), '55000', 'wrong_state');
  // remove keeps the confirmed numbers
  await refused(one('office', 'SELECT public.remove_material_cert($1,$2)', [rec.material_cert_id, 'no']), '22023', 'bad_reason');
  await one('admin', 'SELECT public.remove_material_cert($1,$2)', [rec.material_cert_id, 'wrong line']);
  row = await certRow(rec.material_cert_id);
  assert.deepEqual([row.state, row.cert_no, row.remove_reason], ['removed', '12345', 'wrong line']);
  await refused(one('admin', 'SELECT public.remove_material_cert($1,$2)', [rec.material_cert_id, 'again']), '55000', 'wrong_state');
  assert.equal((await owner.query('SELECT heat_cast_no FROM public.jobs WHERE id = $1', [job])).rows[0].heat_cast_no, 'typed by hand');
});

test('p192: row security, append-only, and a deleted PO file empties the link only', async () => {
  await setSwitch('material-certs:on', true);
  const { id, file } = await certSetup();
  const rec = await recordCert('office', { po: id, file });
  const count = (person, flags) => as(person, async (c) => (await c.query('SELECT count(*)::int AS n FROM public.material_certs WHERE purchase_order_id = $1', [id])).rows[0].n, flags);
  assert.equal(await count('admin'), 1);
  assert.equal(await count('office'), 1);
  for (const p of ['workshop', 'viewer', 'otherAdmin']) assert.equal(await count(p), 0);
  assert.equal(await count('office', { hidden: 'purchase-orders' }), 0);
  await refused(as('admin', (c) => c.query(`UPDATE public.material_certs SET cert_no = 'x' WHERE id = $1`, [rec.material_cert_id])), '42501');
  await refused(as('admin', (c) => c.query('DELETE FROM public.material_certs WHERE id = $1', [rec.material_cert_id])), '42501');
  await refused(owner.query(`UPDATE public.material_certs SET po_line_index = 2 WHERE id = $1`, [rec.material_cert_id]), '42501', 'append_only');
  await refused(owner.query(`UPDATE public.material_certs SET suggested_heat_no = 'Z9' WHERE id = $1`, [rec.material_cert_id]), '42501', 'append_only');
  await owner.query('DELETE FROM public.document_attachments WHERE id = $1', [file]);
  const row = await certRow(rec.material_cert_id);
  assert.deepEqual([row.po_attachment_id, row.state], [null, 'suggested']);
  // the file being gone does not stop the person confirming the cert (the database never asks for the file again)
  const confirmed = await one('office', 'SELECT public.confirm_material_cert($1,$2,$3) AS r', [rec.material_cert_id, '12345', 'A1234C']).then((r) => r.r);
  assert.deepEqual([confirmed.state, confirmed.cert_no, confirmed.heat_no], ['confirmed', '12345', 'A1234C']);
  const after = await certRow(rec.material_cert_id);
  assert.deepEqual([after.state, after.po_attachment_id, after.job_file_id], ['confirmed', null, null]);
});

// ---------------------------------------------------------------- p193 supplier bills
const enterSql = 'SELECT public.enter_supplier_bill($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17) AS r';
const enterArgs = (a) => [a.kind ?? 'bill', a.supplierId ?? null, a.supplier ?? 'Acme Steel', a.ref ?? `INV-${randomUUID().slice(0, 8)}`, a.date ?? new Date().toISOString().slice(0, 10), a.due ?? null,
  a.po ?? null, a.credits ?? null, a.net ?? '0.00', a.vat ?? '0.00', a.total ?? null, JSON.stringify(a.lines ?? []), a.file ?? null, a.poFile ?? null, a.email ?? null, a.attachment ?? null,
  a.request ?? randomUUID()];
const enter = (person, a, flags) => one(person, enterSql, enterArgs(a), flags).then((row) => row.r);
const totalOf = (a) => ({ ...a, total: a.total ?? (Number(a.net ?? 0) + Number(a.vat ?? 0)).toFixed(2) });
const billRow = async (id) => (await owner.query('SELECT * FROM public.supplier_bills WHERE id = $1', [id])).rows[0];
const vatItems = [{ description: 'Bar', qty: 10, unit_price: 4, vat_pct: 20 }, { description: 'Hex', qty: 5, unit_price: 2 }];
async function billPo(vat = true) {
  await setSwitch('goods-in:on', true);
  const id = await po(vatItems);
  await owner.query('UPDATE public.purchase_orders SET vat_enabled = $2 WHERE id = $1', [id, vat]);
  await receive('office', { po: id, lines: [{ line: 0, qty: 6 }] });
  return id;
}
const tsFlags = (a, poId, received = new Map([[0, 6]]), billedBefore = new Map(), vat = true, billedValuePence = 0n, creditRoom = null, poItems = vatItems, poTotalValue = null) => matchFlags({
  kind: a.kind ?? 'bill', hasPo: Boolean(poId), poItems, poVatEnabled: vat, poTotalValue, received, billedBefore, billedValuePence, creditRoom, net: a.net, vat: a.vat,
  lines: (a.lines ?? []).map((l) => ({ poLine: l.po_line ?? null, qty: String(l.qty), unitPrice: String(l.unit_price) })),
});

test('p193: switch off refuses; wrong people are refused', async () => {
  const id = await billPo();
  await setSwitch('supplier-bills:on', false);
  await refused(enter('office', totalOf({ po: id, net: '1.00' })), '42501', 'switch_off');
  await setSwitch('supplier-bills:on', true);
  for (const p of ['workshop', 'viewer']) await refused(enter(p, totalOf({ po: id, net: '1.00' })), '42501');
  await refused(enter('office', totalOf({ net: '1.00' }), { support: true }), '42501');
  await refused(enter('office', totalOf({ net: '1.00' }), { readOnly: true }), '42501');
  await refused(enter('admin', totalOf({ net: '1.00' }), { aal: 'aal1' }), '42501');
  await refused(enter('office', totalOf({ net: '1.00' }), { hidden: 'purchase-orders' }), '42501');
});

test('p193: enter, repeat, duplicate ref, refusals', async () => {
  await setSwitch('supplier-bills:on', true);
  const id = await billPo();
  const request = randomUUID();
  const a = totalOf({ po: id, ref: 'INV-100', net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4.00' }], request });
  const first = await enter('office', a);
  assert.deepEqual([first.status, first.flags], ['entered', []]);
  assert.equal((await enter('office', a)).repeat, true);
  // the same request id with other figures, another PO or another kind is refused, never handed the first bill
  await refused(enter('office', { ...a, net: '25.00', vat: '5.00', total: '30.00' }), '22023', 'request_reused');
  await refused(enter('office', { ...a, po: null }), '22023', 'request_reused');
  await refused(enter('office', { ...a, kind: 'credit' }), '22023', 'request_reused');
  await refused(enter('office', { ...a, ref: ' inv-100 ', request: randomUUID() }), '23505', 'duplicate_ref');
  await one('admin', 'SELECT public.reject_supplier_bill($1,$2)', [first.supplier_bill_id, 'wrong price']);
  const again = await enter('office', { ...a, request: randomUUID() });
  assert.equal(again.status, 'entered');
  const draft = await po(vatItems, 'draft');
  const otherFile = (await owner.query(`INSERT INTO public.document_attachments (organization_id, purchase_order_id, file_name) VALUES ($1,$2,'x.pdf') RETURNING id`, [orgA, await po(vatItems)])).rows[0].id;
  const foreignSupplier = (await owner.query(`INSERT INTO public.suppliers (organization_id, name) VALUES ($1,'B Ltd') RETURNING id`, [orgB])).rows[0].id;
  const foreignEmail = (await owner.query(`INSERT INTO public.inbound_emails (organization_id, subject) VALUES ($1,'x') RETURNING id`, [orgB])).rows[0].id;
  const complaintFile = (await owner.query(`INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'complaint','c.pdf',$2,$3) RETURNING id`, [orgA, `${orgA}/complaint/9-c.pdf`, people.office])).rows[0].id;
  const line = { po_line: 0, description: 'Bar', qty: '1', unit_price: '4' };
  const bad = [
    [{ kind: 'invoice', net: '1.00' }, '22023', 'bad_kind'], [{ supplier: ' ', net: '1.00' }, '22023', 'bad_supplier'],
    [{ supplierId: foreignSupplier, net: '1.00' }, '22023', 'bad_supplier'], [{ ref: 'x'.repeat(101), net: '1.00' }, '22023', 'bad_ref'],
    [{ date: '2099-01-01', net: '1.00' }, '22023', 'bad_date'], [{ date: '2026-11-01', due: '2026-10-01', net: '1.00' }, '22023', 'bad_date'],
    [{ net: '1.234', total: '1.234' }, '22023', 'bad_amount'], [{ net: '1.00', vat: '0.20', total: '1.30' }, '22023', 'bad_total'],
    [{ po: draft, net: '1.00' }, '22023', 'bad_po'], [{ po: id, net: '4.00', lines: [{ ...line, po_line: 7 }] }, '22023', 'bad_line'],
    [{ po: id, net: '8.00', lines: [line, line] }, '22023', 'bad_line'], [{ net: '4.00', lines: [line] }, '22023', 'bad_line'],
    [{ po: id, net: '0.00', lines: [{ ...line, qty: '0' }] }, '22023', 'bad_qty'], [{ po: id, net: '0.00', lines: [{ ...line, unit_price: 'abc' }] }, '22023', 'bad_price'],
    [{ net: '1.00', file: complaintFile }, '22023', 'bad_file'], [{ po: id, net: '1.00', poFile: otherFile }, '22023', 'bad_attachment'],
    [{ net: '1.00', email: foreignEmail }, '22023', 'bad_email'], [{ credits: again.supplier_bill_id, net: '1.00' }, '22023', 'bad_credit_link'],
    [{ kind: 'credit', credits: again.supplier_bill_id, supplier: 'Someone Else', net: '1.00' }, '22023', 'bad_credit_link'],
  ];
  for (const [args, code, hint] of bad) await refused(enter('office', totalOf(args)), code, hint);
});

test('p193: the SQL flags equal the TypeScript flags, case by case', async () => {
  await setSwitch('supplier-bills:on', true);
  const id = await billPo();
  const cases = [
    { net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4.00' }] },
    { net: '2.00', vat: '0.40', lines: [{ po_line: 1, description: 'Hex', qty: '1', unit_price: '2' }] },
    { net: '28.00', vat: '5.60', lines: [{ po_line: 0, description: 'Bar', qty: '7', unit_price: '4' }] },
    { net: '24.06', vat: '4.81', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4.01' }] },
    { net: '24.02', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4.004' }] },
    { net: '25.00', vat: '5.00', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] },
    { net: '24.00', vat: '5.00', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] },
    { net: '27.00', vat: '5.40', lines: [{ po_line: 1, description: 'Hex', qty: '1', unit_price: '3' }, { po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] },
    { net: '25.00', vat: '9.99', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }, { po_line: null, description: 'Carriage', qty: '1', unit_price: '1' }] },
    { net: '1.00', vat: '0.00', lines: [{ po_line: 0, description: 'Bar', qty: '0.333', unit_price: '3.0001' }] },
    // the review's gaps: no lines, a line not on the PO, a price 1% off, a bill over the PO's value, VAT at the wrong rate
    { net: '24.00', vat: '4.80' },
    { net: '50.51', vat: '10.10' },
    { net: '24.00', vat: '6.00' },
    { net: '524.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }, { po_line: null, description: 'Carriage', qty: '1', unit_price: '500' }] },
    { net: '24.24', vat: '4.85', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4.04' }] },
    { net: '24.24', vat: '4.85', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4.0401' }] },
    { net: '24.30', vat: '4.86', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4.05' }] },
    { net: '24.00', vat: '4.81', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] },
    { net: '24.00', vat: '4.82', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] },
  ];
  for (const c of cases) {
    const got = await enter('office', totalOf({ ...c, po: id }));
    assert.deepEqual(got.flags, tsFlags(c, id), JSON.stringify(c));
  }
  const noPo = { net: '5.00', vat: '1.00' };
  assert.deepEqual((await enter('office', totalOf(noPo))).flags, ['no_po']);
  assert.deepEqual(tsFlags(noPo, null), ['no_po']);
  const credit = { kind: 'credit', net: '2.00', vat: '0.00', lines: [{ po_line: null, description: 'Back', qty: '1', unit_price: '1' }] };
  assert.deepEqual((await enter('office', totalOf(credit))).flags, ['no_po', 'total_differs']);
  assert.deepEqual(tsFlags(credit, null), ['no_po', 'total_differs']);
  const noVatPo = await billPo(false);
  const nv = { net: '24.00', vat: '0.00', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] };
  assert.deepEqual((await enter('office', totalOf({ ...nv, po: noVatPo }))).flags, []);
  assert.deepEqual(tsFlags(nv, noVatPo, new Map([[0, 6]]), new Map(), false), []);
  // Neon's example: a VAT-off PO, 6 @ 4 plus 1 carriage, VAT 500: the carriage's VAT is checked at the PO's rate (0)
  const carriage = { net: '25.00', vat: '500.00', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }, { po_line: null, description: 'Carriage', qty: '1', unit_price: '1' }] };
  assert.deepEqual((await enter('office', totalOf({ ...carriage, po: noVatPo }))).flags, ['not_on_po', 'vat_differs']);
  assert.deepEqual(tsFlags(carriage, noVatPo, new Map([[0, 6]]), new Map(), false), ['not_on_po', 'vat_differs']);
  // every line unlinked: no line matched
  const unlinked = { net: '24.00', vat: '4.80', lines: [{ po_line: null, description: 'Bar', qty: '6', unit_price: '4' }] };
  assert.deepEqual((await enter('office', totalOf({ ...unlinked, po: id }))).flags, ['no_line_match', 'not_on_po']);
  assert.deepEqual(tsFlags(unlinked, id), ['no_line_match', 'not_on_po']);
  // a lump-sum PO (items '[]') is valued at its stored total
  const lump = await po([]);
  await owner.query('UPDATE public.purchase_orders SET total_value = 100, vat_enabled = true WHERE id = $1', [lump]);
  for (const c of [{ net: '50.00', vat: '10.00' }, { net: '101.01', vat: '20.20' }, { net: '50.00', vat: '12.00' }]) {
    const got = await enter('office', totalOf({ ...c, po: lump }));
    assert.deepEqual(got.flags, tsFlags(c, lump, new Map(), new Map(), true, 0n, null, [], '100.00'), JSON.stringify(c));
  }
  assert.deepEqual(tsFlags({ net: '50.00', vat: '10.00' }, lump, new Map(), new Map(), true, 0n, null, [], '100.00'), ['no_line_match']);
  // the line net is qty x price to the penny
  const net = (await owner.query(`SELECT net::text FROM public.supplier_bill_lines WHERE qty = 0.333 AND unit_price = 3.0001`)).rows[0].net;
  assert.equal(net, '1.00');
});

test('p193: approve, approve anyway, a second bill for the same goods, reject, void, credits', async () => {
  await setSwitch('supplier-bills:on', true);
  const id = await billPo();
  const ok = await enter('office', totalOf({ po: id, net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] }));
  const approved = await one('office', 'SELECT public.approve_supplier_bill($1,null,false) AS r', [ok.supplier_bill_id]).then((r) => r.r);
  assert.deepEqual([approved.status, approved.flags, approved.approved_anyway], ['approved', [], false]);
  // the same 6 billed again: at approval the first bill has taken them
  const second = await enter('office', totalOf({ po: id, net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] }));
  await refused(one('admin', 'SELECT public.approve_supplier_bill($1,null,false)', [second.supplier_bill_id]), '22023', 'needs_reason');
  const anyway = await one('admin', 'SELECT public.approve_supplier_bill($1,$2,false) AS r', [second.supplier_bill_id, 'second delivery not booked yet']).then((r) => r.r);
  assert.deepEqual([anyway.flags, anyway.approved_anyway], [['qty_over_received'], true]);
  assert.equal((await billRow(second.supplier_bill_id)).approve_reason, 'second delivery not booked yet');
  await refused(one('admin', 'SELECT public.approve_supplier_bill($1,null,false)', [second.supplier_bill_id]), '55000', 'wrong_state');
  // reject and void
  const third = await enter('office', totalOf({ net: '1.00' }));
  await refused(one('office', 'SELECT public.reject_supplier_bill($1,$2)', [third.supplier_bill_id, 'no']), '22023', 'bad_reason');
  await one('office', 'SELECT public.reject_supplier_bill($1,$2)', [third.supplier_bill_id, 'not ours']);
  await refused(one('office', 'SELECT public.reject_supplier_bill($1,$2)', [third.supplier_bill_id, 'again']), '55000', 'wrong_state');
  const credit = await enter('office', totalOf({ kind: 'credit', credits: ok.supplier_bill_id, net: '4.00', vat: '0.80' }));
  assert.equal((await billRow(credit.supplier_bill_id)).purchase_order_id, id);
  await refused(one('office', 'SELECT public.void_supplier_bill($1,$2)', [ok.supplier_bill_id, 'entered twice']), '55000', 'has_credits');
  await one('office', 'SELECT public.void_supplier_bill($1,$2)', [credit.supplier_bill_id, 'sent in error']);
  await one('office', 'SELECT public.void_supplier_bill($1,$2)', [ok.supplier_bill_id, 'entered twice']);
  const voided = await billRow(ok.supplier_bill_id);
  assert.deepEqual([voided.status, voided.approved_at !== null], ['void', true]);
  await refused(one('office', 'SELECT public.void_supplier_bill($1,$2)', [ok.supplier_bill_id, 'again']), '55000', 'wrong_state');
  await refused(one('otherAdmin', 'SELECT public.void_supplier_bill($1,$2)', [second.supplier_bill_id, 'not yours']), '42501', 'switch_off');
  await owner.query(`UPDATE public.organization_settings SET hidden_nav = array_append(hidden_nav, 'supplier-bills:on') WHERE organization_id = $1`, [orgB]);
  await refused(one('otherAdmin', 'SELECT public.void_supplier_bill($1,$2)', [second.supplier_bill_id, 'not yours']), 'P0002');
  // the audit rows hold no money, refs or supplier names
  const audit = (await owner.query(`SELECT new_data::text AS d FROM security_audit.audit_log WHERE entity_table = 'supplier_bills'`)).rows.map((r) => r.d).join(' ');
  assert.doesNotMatch(audit, /Acme|INV-|24\.00|28\.80/);
});

test('p193: a bill with no lines needs the "without line match" tick; credit notes come off what is billed and no more than the bill', async () => {
  await setSwitch('supplier-bills:on', true);
  const id = await billPo();
  const approve = (bill, reason, tick) => one('admin', 'SELECT public.approve_supplier_bill($1,$2,$3) AS r', [bill, reason, tick]).then((r) => r.r);
  const first = await enter('office', totalOf({ po: id, net: '24.00', vat: '4.80' }));
  assert.deepEqual(first.flags, ['no_line_match']);
  await refused(approve(first.supplier_bill_id, null, true), '22023', 'needs_reason');
  // a bill with no PO needs a reason too, for every role
  const noPoBill = await enter('office', totalOf({ net: '3.00', vat: '0.60' }));
  for (const p of ['admin', 'office']) await refused(one(p, 'SELECT public.approve_supplier_bill($1,null,false)', [noPoBill.supplier_bill_id]), '22023', 'needs_reason');
  assert.deepEqual((await approve(noPoBill.supplier_bill_id, 'one-off, no order', false)).approved_anyway, true);
  await refused(approve(first.supplier_bill_id, 'checked against the PO', false), '22023', 'needs_line_match_confirm');
  const ok = await approve(first.supplier_bill_id, 'checked against the PO', true);
  assert.deepEqual([ok.status, ok.flags, ok.approved_anyway], ['approved', ['no_line_match'], true]);
  // 24.00 approved on a 50.00 PO: 30.00 more is over its value (plus 1%)
  const second = { po: id, net: '30.00', vat: '6.00' };
  const entered = await enter('office', totalOf(second));
  assert.deepEqual(entered.flags, ['no_line_match', 'over_po_total']);
  assert.deepEqual(tsFlags(second, id, new Map([[0, 6]]), new Map(), true, 2400n), ['no_line_match', 'over_po_total']);
  // a 5.00 credit note on the first bill comes off: 19.00 + 30.00 is within the PO's value at approval
  const credit = await enter('office', totalOf({ kind: 'credit', credits: first.supplier_bill_id, net: '5.00', vat: '1.00' }));
  assert.deepEqual(credit.flags, []);
  assert.deepEqual((await approve(credit.supplier_bill_id, null, false)).flags, []);
  assert.deepEqual((await approve(entered.supplier_bill_id, 'part of a blanket order', true)).flags, ['no_line_match']);
  // only 19.00 is left to credit on the first bill
  const tooMuch = { kind: 'credit', credits: first.supplier_bill_id, net: '20.00', vat: '0.00' };
  assert.deepEqual((await enter('office', totalOf(tooMuch))).flags, ['over_credited']);
  assert.deepEqual(tsFlags(tooMuch, null, new Map(), new Map(), true, 0n, { netPence: 1900n, vatPence: 380n }), ['over_credited']);
  assert.deepEqual((await enter('office', totalOf({ ...tooMuch, net: '19.00' }))).flags, []);
  // a credit on a PO with no lines and no named bill: no more net than the PO has approved (24.00 + 30.00 approved less the 5.00 credit: 49.00)
  const loose = { kind: 'credit', po: id, net: '500.00', vat: '0.00' };
  assert.deepEqual((await enter('office', totalOf(loose))).flags, ['over_credited']);
  assert.deepEqual(tsFlags(loose, id, new Map([[0, 6]]), new Map(), true, 4900n), ['over_credited']);
  assert.deepEqual((await enter('office', totalOf({ ...loose, net: '19.00' }))).flags, []);
  // the VAT and the total are checked too: 3.80 VAT is left
  const vatOver = { kind: 'credit', credits: first.supplier_bill_id, net: '1.00', vat: '3.81' };
  assert.deepEqual((await enter('office', totalOf(vatOver))).flags, ['over_credited']);
  assert.deepEqual(tsFlags(vatOver, null, new Map(), new Map(), true, 0n, { netPence: 1900n, vatPence: 380n }), ['over_credited']);
  // a credit note is on the same PO as the bill it names
  const otherPo = await billPo();
  await refused(enter('office', totalOf({ kind: 'credit', credits: first.supplier_bill_id, po: otherPo, net: '1.00' })), '22023', 'bad_credit_link');
  // an email attachment (Track C's Graph id: text up to 1,024, not a uuid) is kept only with its email, exactly as given
  await refused(enter('office', totalOf({ net: '1.00', attachment: 'AAMkAGI2THVSAAA=' })), '22023', 'bad_attachment');
  const billEmail = (await owner.query(`INSERT INTO public.inbound_emails (organization_id, subject) VALUES ($1,'Invoice') RETURNING id`, [orgA])).rows[0].id;
  await refused(enter('office', totalOf({ net: '1.00', email: billEmail, attachment: 'x'.repeat(1025) })), '22023', 'bad_attachment');
  const emailed = await enter('office', totalOf({ net: '1.00', ref: 'INV-GRAPH', email: billEmail, attachment: 'AAMkAGI2THVSAAA+b/c=' }));
  const emailedRow = await billRow(emailed.supplier_bill_id);
  assert.deepEqual([emailedRow.inbound_email_id, emailedRow.graph_attachment_id], [billEmail, 'AAMkAGI2THVSAAA+b/c=']);
  await owner.query('DELETE FROM public.inbound_emails WHERE id = $1', [billEmail]); // both links empty together
  const goneBill = await billRow(emailed.supplier_bill_id);
  assert.deepEqual([goneBill.inbound_email_id, goneBill.graph_attachment_id], [null, null]);
});

test('p193: an approved credit note gives billed qty back; a bill an approved credit names cannot be rejected', async () => {
  await setSwitch('supplier-bills:on', true);
  const id = await billPo();
  const approve = (bill) => one('office', 'SELECT public.approve_supplier_bill($1,null,false) AS r', [bill]).then((r) => r.r);
  const bill = await enter('office', totalOf({ po: id, net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] }));
  assert.deepEqual((await approve(bill.supplier_bill_id)).flags, []);
  const back = await enter('office', totalOf({ kind: 'credit', credits: bill.supplier_bill_id, net: '8.00', vat: '1.60', lines: [{ po_line: 0, description: 'Bar back', qty: '2', unit_price: '4' }] }));
  assert.deepEqual((await approve(back.supplier_bill_id)).flags, []);
  // 6 booked in, 6 billed, 2 credited: 2 more is not over what was received
  const rebill = { po: id, net: '8.00', vat: '1.60', lines: [{ po_line: 0, description: 'Bar', qty: '2', unit_price: '4' }] };
  assert.deepEqual((await enter('office', totalOf(rebill))).flags, []);
  assert.deepEqual(tsFlags(rebill, id, new Map([[0, 6]]), new Map([[0, 4]]), true, 1600n), []);
  // ChatGPT M1: a credit gives back no more qty than is billed on the line (6 billed, 2 back: 4), so billed never goes below zero
  const room = { netPence: 1600n, vatPence: 320n };
  const tooMany = { kind: 'credit', credits: bill.supplier_bill_id, net: '10.00', vat: '0.00', lines: [{ po_line: 0, description: 'Bar back', qty: '100', unit_price: '0.10' }] };
  const neverBilled = { kind: 'credit', credits: bill.supplier_bill_id, net: '2.00', vat: '0.00', lines: [{ po_line: 1, description: 'Hex back', qty: '1', unit_price: '2' }] };
  const allBack = { kind: 'credit', credits: bill.supplier_bill_id, net: '16.00', vat: '0.00', lines: [{ po_line: 0, description: 'Bar back', qty: '4', unit_price: '4' }] };
  for (const [c, want] of [[tooMany, ['over_credited']], [neverBilled, ['over_credited']], [allBack, []]]) {
    assert.deepEqual((await enter('office', totalOf(c))).flags, want, JSON.stringify(c));
    assert.deepEqual(tsFlags(c, id, new Map([[0, 6]]), new Map([[0, 4]]), true, 1600n, room), want, JSON.stringify(c));
  }
  // an entered bill that an approved credit note names can't be rejected
  const entered = await enter('office', totalOf({ net: '10.00' }));
  const credit = await enter('office', totalOf({ kind: 'credit', credits: entered.supplier_bill_id, net: '1.00' }));
  await approve(credit.supplier_bill_id);
  await refused(one('office', 'SELECT public.reject_supplier_bill($1,$2)', [entered.supplier_bill_id, 'not ours']), '55000', 'has_credits');
});

test('p193: a goods receipt can\'t be voided from under an approved bill (never silently keeps approving)', async () => {
  await setSwitch('supplier-bills:on', true);
  const id = await billPo();
  const grn = async () => (await owner.query('SELECT id FROM public.goods_receipts WHERE purchase_order_id = $1 AND voided_at IS NULL ORDER BY received_at DESC LIMIT 1', [id])).rows[0].id;
  const billOf = { po: id, net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] };
  const approve = (bill) => one('office', 'SELECT public.approve_supplier_bill($1,null,false) AS r', [bill]).then((r) => r.r);
  // a bill that is only entered does not hold the receipt, and at approve the void shows (the match is read again then)
  const entered = await enter('office', totalOf(billOf));
  assert.deepEqual(entered.flags, []);
  await one('office', 'SELECT public.void_goods_receipt($1,$2)', [await grn(), 'booked against the wrong order']);
  await refused(one('office', 'SELECT public.approve_supplier_bill($1,null,false)', [entered.supplier_bill_id]), '22023', 'needs_reason');
  const anyway = await one('office', 'SELECT public.approve_supplier_bill($1,$2,false) AS r', [entered.supplier_bill_id, 'goods arrive tomorrow']).then((r) => r.r);
  assert.deepEqual(anyway.flags, ['no_receipt']);
  // a fresh receipt of 6, then an approved bill for them: the receipt can no longer be voided
  await receive('office', { po: id, lines: [{ line: 0, qty: 6 }] });
  const held = await grn();
  await refused(one('office', 'SELECT public.void_goods_receipt($1,$2)', [held, 'wrong quantity']), '55000', 'bills_matched');
  assert.equal((await owner.query('SELECT voided_at FROM public.goods_receipts WHERE id = $1', [held])).rows[0].voided_at, null);
  // a direct update by the owner is refused the same way (the guard is a trigger, not just the function's check)
  await refused(owner.query(`UPDATE public.goods_receipts SET voided_at = now(), voided_by = received_by, void_reason = 'direct' WHERE id = $1`, [held]), '55000', 'bills_matched');
  // void the approved bill that relied on the goods, and the receipt can be voided
  await one('office', 'SELECT public.void_supplier_bill($1,$2)', [entered.supplier_bill_id, 'entered against the wrong delivery']);
  await one('office', 'SELECT public.void_goods_receipt($1,$2)', [held, 'wrong quantity']);
  assert.notEqual((await owner.query('SELECT voided_at FROM public.goods_receipts WHERE id = $1', [held])).rows[0].voided_at, null);
});

test('p193: voiding an approved credit note can\'t put net billed above what was received', async () => {
  await setSwitch('supplier-bills:on', true);
  await setSwitch('goods-in:on', true);
  const id = await po(vatItems);
  await owner.query('UPDATE public.purchase_orders SET vat_enabled = true WHERE id = $1', [id]);
  await receive('office', { po: id, lines: [{ line: 0, qty: 4 }] });
  await receive('office', { po: id, lines: [{ line: 0, qty: 2 }] });
  const approve = (bill) => one('office', 'SELECT public.approve_supplier_bill($1,null,false) AS r', [bill]).then((r) => r.r);
  const bill = await enter('office', totalOf({ po: id, net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] }));
  assert.deepEqual((await approve(bill.supplier_bill_id)).flags, []);
  const credit = await enter('office', totalOf({ kind: 'credit', credits: bill.supplier_bill_id, net: '8.00', vat: '1.60', lines: [{ po_line: 0, description: 'Bar back', qty: '2', unit_price: '4' }] }));
  assert.deepEqual((await approve(credit.supplier_bill_id)).flags, []);
  // 6 received, 6 billed, 2 credited: net billed 4. The 2-unit receipt can be voided (4 received covers 4 billed) ...
  const latest = async () => (await owner.query('SELECT id FROM public.goods_receipts WHERE purchase_order_id = $1 AND voided_at IS NULL ORDER BY received_at DESC LIMIT 1', [id])).rows[0].id;
  await one('office', 'SELECT public.void_goods_receipt($1,$2)', [await latest(), 'counted twice']);
  // ... and then voiding the credit note would put net billed at 6 against 4 received: refused
  await refused(one('office', 'SELECT public.void_supplier_bill($1,$2)', [credit.supplier_bill_id, 'sent in error']), '55000', 'credit_needed');
  assert.equal((await billRow(credit.supplier_bill_id)).status, 'approved');
  // book the 2 in again and the credit note can be voided
  await receive('office', { po: id, lines: [{ line: 0, qty: 2 }] });
  await one('office', 'SELECT public.void_supplier_bill($1,$2)', [credit.supplier_bill_id, 'sent in error']);
  assert.equal((await billRow(credit.supplier_bill_id)).status, 'void');
  // an entered credit note, and an approved bill, are voided as before
  const entered = await enter('office', totalOf({ kind: 'credit', credits: bill.supplier_bill_id, net: '4.00', vat: '0.80', lines: [{ po_line: 0, description: 'Bar back', qty: '1', unit_price: '4' }] }));
  await one('office', 'SELECT public.void_supplier_bill($1,$2)', [entered.supplier_bill_id, 'sent in error']);
  await one('office', 'SELECT public.void_supplier_bill($1,$2)', [bill.supplier_bill_id, 'entered twice']);
});

test('p193: a bill and its credit note can be voided together when the goods can not be booked in again (no permanent deadlock)', async () => {
  await setSwitch('supplier-bills:on', true);
  await setSwitch('goods-in:on', true);
  const id = await po(vatItems);
  await owner.query('UPDATE public.purchase_orders SET vat_enabled = true WHERE id = $1', [id]);
  await receive('office', { po: id, lines: [{ line: 0, qty: 4 }] });
  await receive('office', { po: id, lines: [{ line: 0, qty: 2 }] });
  const approve = (bill) => one('office', 'SELECT public.approve_supplier_bill($1,null,false) AS r', [bill]).then((r) => r.r);
  const bill = await enter('office', totalOf({ po: id, net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] }));
  await approve(bill.supplier_bill_id);
  const credit = await enter('office', totalOf({ kind: 'credit', credits: bill.supplier_bill_id, net: '8.00', vat: '1.60', lines: [{ po_line: 0, description: 'Bar back', qty: '2', unit_price: '4' }] }));
  await approve(credit.supplier_bill_id);
  const latest = (await owner.query('SELECT id FROM public.goods_receipts WHERE purchase_order_id = $1 AND voided_at IS NULL ORDER BY received_at DESC LIMIT 1', [id])).rows[0].id;
  await one('office', 'SELECT public.void_goods_receipt($1,$2)', [latest, 'counted twice']);
  // the PO is now closed to goods in: the bill can't go while the credit note names it, and the credit note can't go on its own
  await owner.query(`UPDATE public.purchase_orders SET status = 'received' WHERE id = $1`, [id]);
  await refused(one('office', 'SELECT public.void_supplier_bill($1,$2)', [bill.supplier_bill_id, 'entered twice']), '55000', 'has_credits');
  await refused(one('office', 'SELECT public.void_supplier_bill($1,$2)', [credit.supplier_bill_id, 'sent in error']), '55000', 'credit_needed');
  // together, in one step
  await refused(one('office', 'SELECT public.void_supplier_bill_with_credits($1,$2)', [bill.supplier_bill_id, 'no']), '22023', 'bad_reason');
  await refused(one('workshop', 'SELECT public.void_supplier_bill_with_credits($1,$2)', [bill.supplier_bill_id, 'entered twice']), '42501');
  await refused(one('otherAdmin', 'SELECT public.void_supplier_bill_with_credits($1,$2)', [bill.supplier_bill_id, 'entered twice']), 'P0002');
  await refused(one('office', 'SELECT public.void_supplier_bill_with_credits($1,$2)', [credit.supplier_bill_id, 'entered twice']), 'P0002'); // a credit note id is not a bill
  const out = await one('office', 'SELECT public.void_supplier_bill_with_credits($1,$2) AS r', [bill.supplier_bill_id, 'entered twice']).then((r) => r.r);
  assert.equal(out.status, 'void');
  assert.equal(out.voided_ids.length, 2);
  assert.equal((await billRow(bill.supplier_bill_id)).status, 'void');
  assert.equal((await billRow(credit.supplier_bill_id)).status, 'void');
  await refused(one('office', 'SELECT public.void_supplier_bill_with_credits($1,$2)', [bill.supplier_bill_id, 'again']), '55000', 'wrong_state');
});

test('p193: void_supplier_bill_with_credits refuses if an over-credited credit note would leave another bill above received', async () => {
  await setSwitch('supplier-bills:on', true);
  await setSwitch('goods-in:on', true);
  const id = await po(vatItems);
  await owner.query('UPDATE public.purchase_orders SET vat_enabled = true WHERE id = $1', [id]);
  await receive('office', { po: id, lines: [{ line: 0, qty: 6 }] });
  const approve = (bill, reason = null) => one('admin', 'SELECT public.approve_supplier_bill($1,$2,false) AS r', [bill, reason]).then((r) => r.r);
  const billA = await enter('office', totalOf({ po: id, net: '8.00', vat: '1.60', lines: [{ po_line: 0, description: 'Bar', qty: '2', unit_price: '4' }] }));
  await approve(billA.supplier_bill_id);
  const billB = await enter('office', totalOf({ po: id, net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] }));
  await approve(billB.supplier_bill_id, 'overlap approved anyway');
  // Credit naming billA for 4 units (over_credited approved anyway) brings net billed down to 2+6-4 = 4 (<= 6 received),
  // then voiding 2 of received leaves 4 received. Voiding billA (2) + credit (4) together would leave billB (6) > 4 received -> MUST refuse.
  const overCredit = await enter('office', totalOf({ kind: 'credit', credits: billA.supplier_bill_id, net: '16.00', vat: '3.20', lines: [{ po_line: 0, description: 'Bar back', qty: '4', unit_price: '4' }] }));
  await approve(overCredit.supplier_bill_id, 'supplier issued excess credit');
  // Reduce received from 6 to 4 by recording 4+2 originally, or simpler: add a 3rd bill of 2 (total net billed 2+6+2-4 = 6 == 6 received).
  const billC = await enter('office', totalOf({ po: id, net: '8.00', vat: '1.60', lines: [{ po_line: 0, description: 'Bar', qty: '2', unit_price: '4' }] }));
  await approve(billC.supplier_bill_id);
  // Now received = 6; billB (6) + billC (2) = 8; with billA (+2) and overCredit (-4), net = 6.
  // Voiding billA (+2) and overCredit (-4) together would leave billB + billC = 8 > 6 received -> MUST refuse with credit_needed!
  await refused(one('office', 'SELECT public.void_supplier_bill_with_credits($1,$2)', [billA.supplier_bill_id, 'entered twice']), '55000', 'credit_needed');
  assert.equal((await billRow(billA.supplier_bill_id)).status, 'approved');
  assert.equal((await billRow(overCredit.supplier_bill_id)).status, 'approved');
});

// Two real connections. The owner connection only watches who blocks whom; both browser transactions do the contested writes.
async function waitBlocked(waiter, blocker) {
  for (let i = 0; i < 200; i++) {
    const { rows } = await owner.query('SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked', [blocker, waiter]);
    if (rows[0].blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail('Expected the second transaction to block on the first');
}

test('p193: credit entry and approve / combined void take locks in the same order (no deadlock, either way round)', async () => {
  await setSwitch('supplier-bills:on', true);
  const settle = (promise) => promise.then((result) => ({ result }), (error) => ({ error }));
  for (const action of ['approve', 'void']) {
    for (const creditFirst of [false, true]) {
      const id = await billPo();
      const parent = await enter('office', totalOf({ po: id, net: '24.00', vat: '4.80', lines: [{ po_line: 0, description: 'Bar', qty: '6', unit_price: '4' }] }));
      const bill = parent.supplier_bill_id;
      if (action === 'void') await one('office', 'SELECT public.approve_supplier_bill($1,null,false)', [bill]);
      const creditArgs = enterArgs(totalOf({ kind: 'credit', credits: bill, net: '4.00', vat: '0.80', lines: [{ po_line: 0, description: 'Bar', qty: '1', unit_price: '4' }] }));
      const decide = (c) => action === 'approve' ? c.query('SELECT public.approve_supplier_bill($1,null,false)', [bill])
        : c.query('SELECT public.void_supplier_bill_with_credits($1,$2)', [bill, 'entered twice']);
      const c1 = await connect();
      const c2 = await connect();
      let pending;
      try {
        await beginAs(c1, 'office');
        await beginAs(c2, 'office');
        await c1.query("SET LOCAL statement_timeout = '15s'");
        await c2.query("SET LOCAL statement_timeout = '15s'");
        const pid1 = (await c1.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const pid2 = (await c2.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        let credit;
        let decision;
        if (creditFirst) {
          credit = await settle(c1.query(enterSql, creditArgs));
          assert.ifError(credit.error);
          pending = settle(decide(c2));
          await waitBlocked(pid2, pid1);
          await c1.query('COMMIT');
          decision = await pending;
          await c2.query(decision.error ? 'ROLLBACK' : 'COMMIT');
        } else {
          // c1 holds the purchase order (what a decision takes first). Before the fix, credit entry took the bill lock and then waited on the PO,
          // so the decision's wait for the bill closed the circle: 40P01.
          await c1.query('RESET ROLE');
          await c1.query('SELECT id FROM public.purchase_orders WHERE id = $1 FOR UPDATE', [id]);
          await c1.query('SET LOCAL ROLE authenticated');
          pending = settle(c2.query(enterSql, creditArgs));
          await waitBlocked(pid2, pid1);
          decision = await settle(decide(c1));
          await c1.query(decision.error ? 'ROLLBACK' : 'COMMIT');
          credit = await pending;
          await c2.query(credit.error ? 'ROLLBACK' : 'COMMIT');
        }
        assert.notEqual(decision.error?.code, '40P01', 'the decision deadlocked');
        assert.notEqual(credit.error?.code, '40P01', 'the credit entry deadlocked');
        assert.ifError(decision.error);
        if (action === 'void' && !creditFirst) {
          assert.equal(credit.error?.code, '22023'); // the bill was voided first: the credit note can no longer name it
          assert.equal(credit.error?.hint, 'bad_credit_link');
        } else {
          assert.ifError(credit.error);
        }
        assert.equal((await billRow(bill)).status, action === 'approve' ? 'approved' : 'void');
        const { rows } = await owner.query('SELECT status, purchase_order_id FROM public.supplier_bills WHERE credits_bill_id = $1', [bill]);
        assert.deepEqual(rows, action === 'void' && !creditFirst ? [] : [{ status: action === 'approve' ? 'entered' : 'void', purchase_order_id: id }]);
      } finally {
        await c1.query('ROLLBACK').catch(() => {});
        await pending;
        await c2.query('ROLLBACK').catch(() => {});
        await Promise.all([c1.end(), c2.end()]);
      }
    }
  }
});

test('p193: row security, append-only, a deleted filed document empties the link only', async () => {
  await setSwitch('supplier-bills:on', true);
  const file = (await owner.query(`INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'supplier_bill','b.pdf',$2,$3) RETURNING id`, [orgA, `${orgA}/supplier-bill/8-b.pdf`, people.office])).rows[0].id;
  const b = await enter('office', totalOf({ net: '3.00', file, lines: [{ po_line: null, description: 'Rent', qty: '1', unit_price: '3' }] }));
  const count = (person, flags) => as(person, async (c) => (await c.query('SELECT count(*)::int AS n FROM public.supplier_bills WHERE id = $1', [b.supplier_bill_id])).rows[0].n, flags);
  assert.equal(await count('admin'), 1);
  assert.equal(await count('office'), 1);
  for (const p of ['workshop', 'viewer', 'otherAdmin']) assert.equal(await count(p), 0);
  assert.equal(await count('office', { hidden: 'purchase-orders' }), 0);
  await refused(as('admin', (c) => c.query(`UPDATE public.supplier_bills SET net = 1 WHERE id = $1`, [b.supplier_bill_id])), '42501');
  await refused(as('admin', (c) => c.query('DELETE FROM public.supplier_bill_lines WHERE supplier_bill_id = $1', [b.supplier_bill_id])), '42501');
  await refused(owner.query(`UPDATE public.supplier_bills SET supplier_ref = 'X' WHERE id = $1`, [b.supplier_bill_id]), '42501', 'append_only');
  await refused(owner.query(`UPDATE public.supplier_bills SET match_flags = '{}' WHERE id = $1`, [b.supplier_bill_id]), '42501', 'append_only');
  await refused(owner.query(`UPDATE public.supplier_bills SET net = 9, total = 9 WHERE id = $1`, [b.supplier_bill_id]), '42501', 'append_only');
  await refused(owner.query(`UPDATE public.supplier_bill_lines SET qty = 2 WHERE supplier_bill_id = $1`, [b.supplier_bill_id]), '42501', 'append_only');
  await owner.query('DELETE FROM public.filed_documents WHERE id = $1', [file]);
  assert.equal((await billRow(b.supplier_bill_id)).filed_document_id, null);
});

// ---------------------------------------------------------------- p194 supplier quotes
const quote = (person, a, flags) => one(person, 'SELECT public.record_supplier_quote($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14) AS r',
  [a.supplierId ?? null, a.supplier ?? 'Acme Steel', a.ref ?? null, a.date ?? new Date().toISOString().slice(0, 10), a.valid ?? null, a.lead ?? null,
    a.need ?? '25mm EN8 bar, 3m', a.job ?? null, a.po ?? null, JSON.stringify(a.lines ?? [{ description: 'Bar 25mm EN8', qty: '3', unit_price: '12.50' }]),
    a.file ?? null, a.email ?? null, a.attachment ?? null, 'request' in a ? a.request : randomUUID()], flags).then((row) => row.r);
const quoteRow = async (id) => (await owner.query('SELECT * FROM public.supplier_quotes WHERE id = $1', [id])).rows[0];
const qcall = (person, fn, args, flags) => one(person, `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) AS r`, args, flags).then((row) => row.r);

test('p194: switch off refuses; wrong people are refused', async () => {
  await setSwitch('supplier-quotes:on', false);
  await refused(quote('office', {}), '42501', 'switch_off');
  await setSwitch('supplier-quotes:on', true);
  for (const p of ['workshop', 'viewer']) await refused(quote(p, {}), '42501');
  await refused(quote('office', {}, { support: true }), '42501');
  await refused(quote('office', {}, { readOnly: true }), '42501');
  await refused(quote('admin', {}, { aal: 'aal1' }), '42501');
  await refused(quote('office', {}, { hidden: 'purchase-orders' }), '42501');
});

test('p194: record, repeat, line nets to the penny, refusals', async () => {
  await setSwitch('supplier-quotes:on', true);
  const request = randomUUID();
  const job = (await owner.query(`INSERT INTO public.jobs (organization_id, job_no) VALUES ($1, 'J-194') RETURNING id`, [orgA])).rows[0].id;
  const a = { request, job, lead: 5, valid: new Date(Date.now() + 864e5 * 30).toISOString().slice(0, 10),
    lines: [{ description: 'Bar', qty: '0.333', unit_price: '3.0001' }, { description: 'Cut', qty: '2', unit_price: '1.5' }] };
  const first = await quote('office', a);
  assert.deepEqual([first.status, first.repeat], ['open', false]);
  assert.equal((await quote('office', a)).repeat, true);
  await refused(quote('office', { ...a, need: 'something else' }), '22023', 'request_reused');
  const nets = (await owner.query('SELECT net::text FROM public.supplier_quote_lines WHERE supplier_quote_id = $1 ORDER BY line_no', [first.supplier_quote_id])).rows.map((r) => r.net);
  assert.deepEqual(nets, ['1.00', '3.00']);
  const row = await quoteRow(first.supplier_quote_id);
  assert.deepEqual([row.job_id, row.lead_time_days, row.status], [job, 5, 'open']);
  const foreignJob = (await owner.query(`INSERT INTO public.jobs (organization_id, job_no) VALUES ($1, 'J-B') RETURNING id`, [orgB])).rows[0].id;
  const foreignPo = await po(items3, 'sent', orgB);
  const foreignSupplier = (await owner.query(`INSERT INTO public.suppliers (organization_id, name) VALUES ($1,'B Ltd') RETURNING id`, [orgB])).rows[0].id;
  const foreignEmail = (await owner.query(`INSERT INTO public.inbound_emails (organization_id, subject) VALUES ($1,'x') RETURNING id`, [orgB])).rows[0].id;
  const quoteEmail = (await owner.query(`INSERT INTO public.inbound_emails (organization_id, subject) VALUES ($1,'Quote') RETURNING id`, [orgA])).rows[0].id;
  const billFile = (await owner.query(`INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'supplier_bill','b.pdf',$2,$3) RETURNING id`, [orgA, `${orgA}/supplier-bill/7-b.pdf`, people.office])).rows[0].id;
  const bad = [
    [{ supplier: ' ' }, 'bad_supplier'], [{ supplierId: foreignSupplier }, 'bad_supplier'], [{ ref: 'x'.repeat(101) }, 'bad_ref'],
    [{ need: ' ' }, 'bad_need'], [{ need: 'x'.repeat(301) }, 'bad_need'], [{ date: '2099-01-01' }, 'bad_date'],
    [{ date: '2026-11-01', valid: '2026-10-01' }, 'bad_date'], [{ lead: 400 }, 'bad_lead_time'], [{ job: foreignJob }, 'bad_job'], [{ po: foreignPo }, 'bad_po'],
    [{ lines: [] }, 'bad_lines'], [{ lines: [{ description: ' ', qty: '1', unit_price: '1' }] }, 'bad_lines'],
    [{ lines: Array.from({ length: 51 }, () => ({ description: 'x', qty: '1', unit_price: '1' })) }, 'bad_lines'],
    [{ lines: [{ description: 'x', qty: '0', unit_price: '1' }] }, 'bad_qty'], [{ lines: [{ description: 'x', qty: '1.2345', unit_price: '1' }] }, 'bad_qty'],
    [{ lines: [{ description: 'x', qty: '1', unit_price: '-1' }] }, 'bad_price'], [{ lines: [{ description: 'x', qty: '1', unit_price: '1.00001' }] }, 'bad_price'],
    [{ file: billFile }, 'bad_file'], [{ email: foreignEmail }, 'bad_email'], [{ attachment: 'AAMkAGI2THVSAAA=' }, 'bad_attachment'],
    [{ email: quoteEmail, attachment: 'x'.repeat(1025) }, 'bad_attachment'], [{ email: quoteEmail, attachment: ' ' }, 'bad_attachment'],
  ];
  for (const [args, hint] of bad) await refused(quote('office', args), '22023', hint).catch((e) => { throw new Error(`${JSON.stringify(args).slice(0, 80)}: ${e.message}`); });
  await refused(quote('office', { request: null }), '22023', 'request_reused');
  // the quote from the email: Track C's Graph attachment id (text, not a uuid) with this company's email, kept exactly as given
  const emailed = await quote('office', { email: quoteEmail, attachment: 'AAMkAGI2THVSAAA+b/c=' });
  const emailedRow = await quoteRow(emailed.supplier_quote_id);
  assert.deepEqual([emailedRow.inbound_email_id, emailedRow.graph_attachment_id], [quoteEmail, 'AAMkAGI2THVSAAA+b/c=']);
  await owner.query('DELETE FROM public.inbound_emails WHERE id = $1', [quoteEmail]); // both links empty together
  const goneQuote = await quoteRow(emailed.supplier_quote_id);
  assert.deepEqual([goneQuote.inbound_email_id, goneQuote.graph_attachment_id], [null, null]);
});

test('p194: choose, link the draft PO, repeats, withdraw', async () => {
  await setSwitch('supplier-quotes:on', true);
  const need = `Plate ${randomUUID().slice(0, 6)}`;
  const q1 = await quote('office', { need, supplier: 'Acme Steel' });
  const q2 = await quote('office', { need, supplier: 'Best Metals' });
  const q3 = await quote('office', { need, supplier: 'Cheap Co' });
  const chosen = await qcall('office', 'choose_supplier_quote', [q1.supplier_quote_id]);
  assert.deepEqual([chosen.status, chosen.chosen_po_id, chosen.repeat], ['chosen', null, false]);
  assert.equal((await qcall('office', 'choose_supplier_quote', [q1.supplier_quote_id])).repeat, true);
  // the PO the app saved (today's path, a draft) is linked; the same PO again is a repeat; another PO is refused
  const draft = await po(items3, 'draft');
  const linked = await qcall('office', 'link_supplier_quote_po', [q1.supplier_quote_id, draft]);
  assert.deepEqual([linked.status, linked.chosen_po_id, linked.repeat], ['chosen', draft, false]);
  assert.equal((await qcall('office', 'link_supplier_quote_po', [q1.supplier_quote_id, draft])).repeat, true);
  await refused(qcall('office', 'link_supplier_quote_po', [q1.supplier_quote_id, await po(items3, 'draft')]), '55000', 'wrong_state');
  await refused(qcall('office', 'withdraw_supplier_quote', [q1.supplier_quote_id, 'changed mind']), '55000', 'wrong_state');
  // linking straight from open chooses it too
  const direct = await qcall('admin', 'link_supplier_quote_po', [q2.supplier_quote_id, await po(items3, 'draft')]);
  assert.equal(direct.status, 'chosen');
  assert.ok((await quoteRow(q2.supplier_quote_id)).chosen_at);
  // refusals on the PO
  await refused(qcall('office', 'link_supplier_quote_po', [q3.supplier_quote_id, await po(items3, 'cancelled')]), '22023', 'bad_po');
  await refused(qcall('office', 'link_supplier_quote_po', [q3.supplier_quote_id, await po(items3, 'draft', orgB)]), '22023', 'bad_po');
  // withdraw
  await refused(qcall('office', 'withdraw_supplier_quote', [q3.supplier_quote_id, 'no']), '22023', 'bad_reason');
  const w = await qcall('office', 'withdraw_supplier_quote', [q3.supplier_quote_id, 'price too high']);
  assert.equal(w.status, 'withdrawn');
  await refused(qcall('office', 'choose_supplier_quote', [q3.supplier_quote_id]), '55000', 'wrong_state');
  await refused(qcall('office', 'withdraw_supplier_quote', [q3.supplier_quote_id, 'again please']), '55000', 'wrong_state');
  await refused(qcall('office', 'link_supplier_quote_po', [q3.supplier_quote_id, draft]), '55000', 'wrong_state');
  // a chosen quote with no PO yet can still be withdrawn
  const q4 = await quote('office', { need });
  await qcall('office', 'choose_supplier_quote', [q4.supplier_quote_id]);
  assert.equal((await qcall('office', 'withdraw_supplier_quote', [q4.supplier_quote_id, 'went elsewhere'])).status, 'withdrawn');
  // another company: not found once its own switch is on
  await refused(qcall('otherAdmin', 'choose_supplier_quote', [q4.supplier_quote_id]), '42501', 'switch_off');
  await owner.query(`UPDATE public.organization_settings SET hidden_nav = array_append(hidden_nav, 'supplier-quotes:on') WHERE organization_id = $1`, [orgB]);
  await refused(qcall('otherAdmin', 'choose_supplier_quote', [q4.supplier_quote_id]), 'P0002');
  // the audit rows hold no prices, refs or supplier names
  const audit = (await owner.query(`SELECT new_data::text AS d FROM security_audit.audit_log WHERE entity_table = 'supplier_quotes'`)).rows.map((r) => r.d).join(' ');
  assert.doesNotMatch(audit, /Acme|Best Metals|Cheap Co|12\.5|37\.5/);
});

test('p194: row security, append-only, a deleted draft PO empties the link only', async () => {
  await setSwitch('supplier-quotes:on', true);
  const file = (await owner.query(`INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'supplier_quote','q.pdf',$2,$3) RETURNING id`, [orgA, `${orgA}/supplier-quote/6-q.pdf`, people.office])).rows[0].id;
  const q = await quote('office', { file });
  const count = (person, flags) => as(person, async (c) => (await c.query('SELECT count(*)::int AS n FROM public.supplier_quotes WHERE id = $1', [q.supplier_quote_id])).rows[0].n, flags);
  assert.equal(await count('admin'), 1);
  assert.equal(await count('office'), 1);
  for (const p of ['workshop', 'viewer', 'otherAdmin']) assert.equal(await count(p), 0);
  assert.equal(await count('office', { hidden: 'purchase-orders' }), 0);
  await refused(as('admin', (c) => c.query(`UPDATE public.supplier_quotes SET need = 'x' WHERE id = $1`, [q.supplier_quote_id])), '42501');
  await refused(as('admin', (c) => c.query('DELETE FROM public.supplier_quote_lines WHERE supplier_quote_id = $1', [q.supplier_quote_id])), '42501');
  await refused(owner.query(`UPDATE public.supplier_quotes SET supplier_name = 'X' WHERE id = $1`, [q.supplier_quote_id]), '42501', 'append_only');
  await refused(owner.query(`UPDATE public.supplier_quote_lines SET unit_price = 1, net = round(qty, 2) WHERE supplier_quote_id = $1`, [q.supplier_quote_id]), '42501', 'append_only');
  await refused(owner.query(`UPDATE public.supplier_quotes SET status = 'open', chosen_at = null, chosen_by = null WHERE status = 'chosen'`), '42501', 'append_only');
  await owner.query('DELETE FROM public.filed_documents WHERE id = $1', [file]);
  assert.equal((await quoteRow(q.supplier_quote_id)).filed_document_id, null);
  const draft = await po(items3, 'draft');
  await qcall('office', 'link_supplier_quote_po', [q.supplier_quote_id, draft]);
  await owner.query('DELETE FROM public.purchase_orders WHERE id = $1', [draft]);
  const after = await quoteRow(q.supplier_quote_id);
  assert.deepEqual([after.status, after.chosen_po_id], ['chosen', null]);
});

test('p196: a support session (read-only or elevated) reads row metadata but cannot read or change a stored file, whatever else is permitted', async () => {
  const hasStorage = (await owner.query(`SELECT to_regclass('storage.objects') IS NOT NULL AS ok`)).rows[0].ok;
  if (!hasStorage) return;
  const marker = randomUUID();
  const mine = `${orgA}/supplier-bill/${marker}.pdf`;
  const theirs = `${orgB}/supplier-bill/${marker}.pdf`;
  const names = [mine, theirs];
  await setSwitch('supplier-bills:on', true);
  const visible = (person, flags) => as(person, async (c) => (await c.query('SELECT name FROM storage.objects WHERE name = ANY($1::text[]) ORDER BY name', [names])).rows.map((r) => r.name), flags);
  try {
    await owner.query(`INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'supplier_bill','a.pdf',$2,$3)`, [orgA, mine, people.office]);
    for (const n of names) await owner.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('filed-documents', $1)`, [n]);
    // Control: an ordinary admin sees their own company's file only.
    assert.deepEqual(await visible('admin'), [mine]);
    // Now add a rule that would let anyone do anything: the support exclusion is restrictive, so it must still win.
    await owner.query('CREATE POLICY "test broad storage access" ON storage.objects FOR ALL TO authenticated USING (true) WITH CHECK (true)');
    await owner.query('ALTER TABLE public.filed_documents DISABLE TRIGGER support_read_only'); // so the table RULE itself is what is tested
    for (const readOnly of [true, false]) {
      const flags = { support: true, readOnly };
      assert.deepEqual(await visible('admin', flags), [], `support (readOnly ${readOnly}) must not read a stored file`);
      await refused(as('admin', (c) => c.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('filed-documents', $1)`, [`${orgA}/supplier-bill/${marker}-new.pdf`]), flags), '42501');
      assert.equal((await as('admin', (c) => c.query(`UPDATE storage.objects SET name = name || '.moved' WHERE bucket_id = 'filed-documents' AND name = $1`, [mine]), flags)).rowCount, 0);
      assert.equal((await as('admin', (c) => c.query(`DELETE FROM storage.objects WHERE bucket_id = 'filed-documents' AND name = $1`, [mine]), flags)).rowCount, 0);
      // Row metadata of their own company stays readable (support has the admin role for reading), never another company's.
      const rows = await as('admin', (c) => c.query('SELECT storage_path FROM public.filed_documents WHERE storage_path = ANY($1::text[])', [names]), flags);
      assert.deepEqual(rows.rows.map((r) => r.storage_path), [mine]);
      // But a support session cannot register a file (the insert rule itself, with the trigger switched off above).
      await refused(as('admin', (c) => c.query(`INSERT INTO public.filed_documents (organization_id, kind, file_name, storage_path, uploaded_by) VALUES ($1,'supplier_bill','x.pdf',$2,$3)`,
        [orgA, `${orgA}/supplier-bill/${marker}-x.pdf`, people.admin]), flags), '42501');
    }
    await owner.query('DROP POLICY IF EXISTS "test broad storage access" ON storage.objects');
    assert.deepEqual(await visible('admin'), [mine]); // an ordinary admin is unaffected
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM storage.objects WHERE name = ANY($1::text[])', [names])).rows[0].n, 2);
  } finally {
    await owner.query('DROP POLICY IF EXISTS "test broad storage access" ON storage.objects');
    await owner.query('ALTER TABLE public.filed_documents ENABLE TRIGGER support_read_only');
    await owner.query('DELETE FROM storage.objects WHERE name = ANY($1::text[]) OR name LIKE $2', [names, `%${marker}%`]);
    await owner.query('DELETE FROM public.filed_documents WHERE storage_path = ANY($1::text[])', [names]);
  }
});

// ---------------------------------------------------------------- rollbacks (last)
test('rollbacks refuse while records exist, then remove everything', async () => {
  for (const file of ['p194_supplier_quotes', 'p193_supplier_bills', 'p192_material_certs', 'p196_filed_documents', 'p191_goods_in']) {
    await assert.rejects(owner.query(read(`supabase/proposals/${file}.rollback.sql`)), /rollback/);
    await owner.query('ROLLBACK').catch(() => {});
  }
  // the stub storage schema is there, so p196 made its bucket and its five storage policies (two of which read filed_documents)
  const storagePolicies = async () => (await owner.query(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'storage' AND policyname LIKE 'filed-documents%'`)).rows[0].n;
  assert.equal(await storagePolicies(), 6);
  await owner.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('filed-documents', $1)`, [`${orgA}/supplier-bill/1-x.pdf`]);
  await owner.query('DELETE FROM public.filed_documents');
  await assert.rejects(owner.query(read('supabase/proposals/p196_filed_documents.rollback.sql')), /bucket still holds files/);
  await owner.query('ROLLBACK').catch(() => {});
  await owner.query(`DELETE FROM storage.objects WHERE bucket_id = 'filed-documents'`);
  await owner.query('ALTER TABLE public.goods_receipt_lines DISABLE TRIGGER goods_receipt_lines_guard; DELETE FROM public.goods_receipt_lines; ALTER TABLE public.goods_receipt_lines ENABLE TRIGGER goods_receipt_lines_guard');
  await owner.query('ALTER TABLE public.goods_receipts DISABLE TRIGGER goods_receipts_guard; DELETE FROM public.goods_receipts; ALTER TABLE public.goods_receipts ENABLE TRIGGER goods_receipts_guard');
  await owner.query('DELETE FROM public.supplier_quote_lines; DELETE FROM public.supplier_quotes');
  await owner.query('DELETE FROM public.supplier_bill_lines; DELETE FROM public.supplier_bills WHERE credits_bill_id IS NOT NULL; DELETE FROM public.supplier_bills');
  await owner.query('DELETE FROM public.filed_documents');
  await owner.query('DELETE FROM public.material_certs');
  // Even with zero rows, p191 rollback must refuse while p193 is still installed.
  await assert.rejects(owner.query(read('supabase/proposals/p191_goods_in.rollback.sql')), /p193/);
  await owner.query('ROLLBACK').catch(() => {});
  for (const file of ['p194_supplier_quotes', 'p193_supplier_bills', 'p192_material_certs', 'p196_filed_documents', 'p191_goods_in']) {
    await owner.query(read(`supabase/proposals/${file}.rollback.sql`));
    await owner.query(read(`supabase/proposals/${file}.rollback.sql`)); // twice is a no-op
  }
  const left = (await owner.query(`SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('goods_receipts', 'goods_receipt_lines', 'filed_documents', 'material_certs', 'supplier_bills', 'supplier_bill_lines', 'supplier_quotes', 'supplier_quote_lines')`)).rows[0].n;
  assert.equal(left, 0);
  // the storage policies went first (no CASCADE), then the table; the empty bucket stays (it is deleted through the Storage API, never by SQL)
  assert.equal(await storagePolicies(), 0);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM storage.buckets WHERE id = 'filed-documents'`)).rows[0].n, 1);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname IN ('filed_documents_kind_allowed', 'void_supplier_bill_with_credits')`)).rows[0].n, 0);
  // and it applies cleanly again
  for (const file of ['p191_goods_in', 'p196_filed_documents', 'p192_material_certs', 'p193_supplier_bills', 'p194_supplier_quotes']) await owner.query(read(`supabase/proposals/${file}.sql`));
});
