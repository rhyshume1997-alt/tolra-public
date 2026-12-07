// Track F proposals proved on a throwaway Postgres (run: node scripts/test-supplier-side-proposals.mjs). The proposal files are applied UNCHANGED on
// top of tests/postgres/supplier-side-fixture.sql (stubs of the tables and helpers they name), then called as the authenticated role under row
// security, as the browser would. Each proposal's rollback is run at the end and must refuse while records exist, then remove everything.
// Inputs: TOLRA_SUPPLIER_TEST_URL (a new throwaway database on 127.0.0.1). Outputs: node:test results. Never touches any other database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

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

/** One browser transaction as `person` (authenticated role, row security on). Rolls back on error and rethrows. */
async function as(person, fn, flags = {}) {
  const c = await connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE authenticated');
    await c.query(`SELECT set_config('test.user',$1,true), set_config('test.aal',$2,true), set_config('test.support',$3,true), set_config('test.read_only',$4,true), set_config('test.sections_hidden',$5,true)`,
      [people[person] ?? person, flags.aal ?? 'aal2', String(flags.support ?? false), String(flags.readOnly ?? false), flags.hidden ?? '']);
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
  for (const file of ['p191_goods_in', 'p196_filed_documents', 'p192_material_certs']) await owner.query(read(`supabase/proposals/${file}.sql`));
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

// ---------------------------------------------------------------- rollbacks (last)
test('rollbacks refuse while records exist, then remove everything', async () => {
  for (const file of ['p192_material_certs', 'p196_filed_documents', 'p191_goods_in']) {
    await assert.rejects(owner.query(read(`supabase/proposals/${file}.rollback.sql`)), /rollback/);
    await owner.query('ROLLBACK').catch(() => {});
  }
  // the stub storage schema is there, so p196 made its bucket and its three storage policies (one of which reads filed_documents)
  const storagePolicies = async () => (await owner.query(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'storage' AND policyname LIKE 'filed-documents%'`)).rows[0].n;
  assert.equal(await storagePolicies(), 3);
  await owner.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('filed-documents', $1)`, [`${orgA}/supplier-bill/1-x.pdf`]);
  await owner.query('DELETE FROM public.filed_documents');
  await assert.rejects(owner.query(read('supabase/proposals/p196_filed_documents.rollback.sql')), /bucket still holds files/);
  await owner.query('ROLLBACK').catch(() => {});
  await owner.query(`DELETE FROM storage.objects WHERE bucket_id = 'filed-documents'`);
  await owner.query('ALTER TABLE public.goods_receipt_lines DISABLE TRIGGER goods_receipt_lines_guard; DELETE FROM public.goods_receipt_lines; ALTER TABLE public.goods_receipt_lines ENABLE TRIGGER goods_receipt_lines_guard');
  await owner.query('ALTER TABLE public.goods_receipts DISABLE TRIGGER goods_receipts_guard; DELETE FROM public.goods_receipts; ALTER TABLE public.goods_receipts ENABLE TRIGGER goods_receipts_guard');
  await owner.query('DELETE FROM public.filed_documents');
  await owner.query('DELETE FROM public.material_certs');
  for (const file of ['p192_material_certs', 'p196_filed_documents', 'p191_goods_in']) {
    await owner.query(read(`supabase/proposals/${file}.rollback.sql`));
    await owner.query(read(`supabase/proposals/${file}.rollback.sql`)); // twice is a no-op
  }
  const left = (await owner.query(`SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('goods_receipts', 'goods_receipt_lines', 'filed_documents', 'material_certs')`)).rows[0].n;
  assert.equal(left, 0);
  // the storage policies went first (no CASCADE), then the table, then the empty bucket
  assert.equal(await storagePolicies(), 0);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM storage.buckets WHERE id = 'filed-documents'`)).rows[0].n, 0);
  // and it applies cleanly again
  for (const file of ['p191_goods_in', 'p196_filed_documents', 'p192_material_certs']) await owner.query(read(`supabase/proposals/${file}.sql`));
});
