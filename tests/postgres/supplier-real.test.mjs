// Supplier proposals on the REAL migrations (the disposable Supabase from `npm run test:backend`, p191 -> p196 -> p193 applied in order by
// .github/workflows/supplier-regression.yml). No stubs: real auth.users, user_profiles, organization_members, RLS, grants and triggers.
// Proves: G09 (Office can make the permitted purchase-order updates, cannot change what is locked, cannot bypass a goods receipt or a bill's
// match), receive/void/bill flow as real roles, workshop/viewer/other-company refusals, no_po on an unreferenced credit, and the rollbacks.
// Inputs: TEST_DATABASE_URL (loopback only). Outputs: node:test results. Run only by the workflow, never against a hosted database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL;
if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('TEST_DATABASE_URL must be a loopback database.');
const tag = randomUUID().slice(0, 8);
const orgA = randomUUID(), orgB = randomUUID();
const people = Object.fromEntries(['admin', 'office', 'workshop', 'viewer', 'otherAdmin'].map((r) => [r, randomUUID()]));
let owner;
const connect = async () => { const c = new pg.Client({ connectionString: url }); await c.connect(); return c; };

async function as(person, fn, { aal = 'aal2' } = {}) {
  const c = await connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE authenticated');
    await c.query(`SELECT set_config('request.jwt.claims',$1,true), set_config('request.jwt.claim.sub',$2,true)`,
      [JSON.stringify({ sub: people[person], role: 'authenticated', aal, email: `${person}-${tag}@example.test` }), people[person]]);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { await c.end(); }
}
const one = (person, sql, args, o) => as(person, async (c) => (await c.query(sql, args)).rows[0], o);
const refused = (p, code, hint) => assert.rejects(p, (e) => { assert.equal(e.code, code, `${e.code} ${e.hint ?? ''}: ${e.message}`); if (hint) assert.equal(e.hint, hint, e.message); return true; });
const setSwitch = (m, on) => owner.query(`UPDATE public.organization_settings SET hidden_nav = CASE WHEN $2 THEN array_append(array_remove(hidden_nav,$1),$1) ELSE array_remove(hidden_nav,$1) END WHERE organization_id=$3`, [m, on, orgA]);
const items = [{ description: 'Bar 25mm', qty: 10, unit_price: 4 }, { description: 'Plate', qty: 2, unit_price: 30 }];
async function po(status = 'sent') {
  const id = (await owner.query(`INSERT INTO public.purchase_orders (organization_id, po_ref, supplier, items) VALUES ($1,'PO-'||substr(md5(random()::text),1,6),'Acme Steel',$2::jsonb) RETURNING id`, [orgA, JSON.stringify(items)])).rows[0].id;
  if (status !== 'draft') await owner.query('UPDATE public.purchase_orders SET status=$2 WHERE id=$1', [id, status]);
  return id;
}
const row = async (id) => (await owner.query('SELECT status, received_at, supplier, items FROM public.purchase_orders WHERE id=$1', [id])).rows[0];
const receive = (person, a) => one(person, 'SELECT public.receive_purchase_order_lines($1,$2::jsonb,null,null,null,null,null,false,$3) AS r', [a.po, JSON.stringify(a.lines), randomUUID()]).then((x) => x.r);
const enterArgs = (a) => [a.kind ?? 'bill', null, 'Acme Steel', `INV-${randomUUID().slice(0, 8)}`, new Date().toISOString().slice(0, 10), null, a.po ?? null, a.credits ?? null,
  a.net, '0.00', a.net, JSON.stringify(a.lines ?? []), null, null, null, null, randomUUID()];
const enter = (person, a) => one(person, 'SELECT public.enter_supplier_bill($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17) AS r', enterArgs(a)).then((x) => x.r);

before(async () => {
  owner = await connect();
  await owner.query(`INSERT INTO public.organizations (id, name, slug, status) VALUES ($1,'A '||$3,'a-'||$3,'active'), ($2,'B '||$3,'b-'||$3,'active')`, [orgA, orgB, tag]);
  await owner.query(`INSERT INTO public.organization_settings (organization_id, hidden_nav) VALUES ($1,'{}'), ($2,'{}')`, [orgA, orgB]);
  await owner.query(`INSERT INTO public.suppliers (organization_id, name) VALUES ($1,'Acme Steel')`, [orgA]);
  for (const [role, id] of Object.entries(people)) {
    const org = role === 'otherAdmin' ? orgB : orgA, r = role === 'otherAdmin' ? 'admin' : role;
    await owner.query(`INSERT INTO auth.users (id) VALUES ($1)`, [id]);
    await owner.query(`INSERT INTO public.user_profiles (id, email, organization_id, role, active) VALUES ($1,$2,$3,$4,true)`, [id, `${role}-${tag}@example.test`, org, r]);
    await owner.query(`INSERT INTO public.organization_members (user_id, organization_id, role, active) VALUES ($1,$2,$3,true) ON CONFLICT DO NOTHING`, [id, org, r]);
    await owner.query(`UPDATE public.organization_members SET role=$3, active=true WHERE user_id=$1 AND organization_id=$2`, [id, org, r]);
  }
});
after(async () => { await owner?.end(); });

test('G09: Office makes the permitted updates on an issued PO and cannot touch what is locked', async () => {
  const id = await po('sent');
  await as('office', (c) => c.query(`UPDATE public.purchase_orders SET notes='chased by phone' WHERE id=$1`, [id]));
  await refused(as('office', (c) => c.query(`UPDATE public.purchase_orders SET supplier='Other Ltd' WHERE id=$1`, [id])), '42501');
  await refused(as('office', (c) => c.query(`UPDATE public.purchase_orders SET items='[]'::jsonb WHERE id=$1`, [id])), '42501');
  await refused(as('office', (c) => c.query(`UPDATE public.purchase_orders SET status='draft' WHERE id=$1`, [id])), '42501');
  await refused(as('office', (c) => c.query('DELETE FROM public.purchase_orders WHERE id=$1', [id])), '42501');
  const w = await as('workshop', (c) => c.query(`UPDATE public.purchase_orders SET status='cancelled' WHERE id=$1`, [id]));
  assert.equal(w.rowCount, 0);
  const o = await as('otherAdmin', (c) => c.query(`UPDATE public.purchase_orders SET status='cancelled' WHERE id=$1`, [id]));
  assert.equal(o.rowCount, 0);
  const after_ = await row(id);
  assert.equal(after_.status, 'sent'); assert.equal(after_.supplier, 'Acme Steel'); assert.deepEqual(after_.items, items);
});

test('G09: a direct "received" update (pre-existing open field) books no goods receipt, so a bill is still flagged no_receipt', async () => {
  await setSwitch('goods-in:on', true); await setSwitch('supplier-bills:on', true);
  const id = await po('sent');
  await as('office', (c) => c.query(`UPDATE public.purchase_orders SET status='received', received_at=now() WHERE id=$1`, [id])); // permitted today by 027, unchanged by p191
  assert.equal((await owner.query('SELECT count(*)::int n FROM public.goods_receipts WHERE purchase_order_id=$1', [id])).rows[0].n, 0);
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 1 }] }), '55000', 'not_receivable'); // and the receive function refuses a PO already received
  const bill = await enter('office', { po: id, net: '40.00', lines: [{ po_line: 0, description: 'Bar 25mm', qty: '10', unit_price: '4' }] });
  assert.ok(bill.flags.includes('no_receipt'), `flags ${JSON.stringify(bill.flags)}`);
  await refused(one('office', 'SELECT public.approve_supplier_bill($1,null,false)', [bill.supplier_bill_id]), '22023', 'needs_reason');
});

test('p191 as real roles: partial then full receipt, void, refusals', async () => {
  await setSwitch('goods-in:on', true);
  const id = await po('sent');
  for (const p of ['workshop', 'viewer']) await refused(receive(p, { po: id, lines: [{ line: 0, qty: 1 }] }), '42501');
  await refused(receive('otherAdmin', { po: id, lines: [{ line: 0, qty: 1 }] }), '42501', 'switch_off'); // their company's switch is off
  await owner.query(`UPDATE public.organization_settings SET hidden_nav = array_append(hidden_nav, 'goods-in:on') WHERE organization_id = $1`, [orgB]);
  await refused(receive('otherAdmin', { po: id, lines: [{ line: 0, qty: 1 }] }), 'P0002'); // switch on: still cannot see another company's PO
  const first = await receive('office', { po: id, lines: [{ line: 0, qty: 4 }] });
  assert.equal(first.po_status, 'partial_received');
  await refused(receive('office', { po: id, lines: [{ line: 0, qty: 7 }] }), '55000', 'over_received');
  const done = await receive('office', { po: id, lines: [{ line: 0, qty: 6 }, { line: 1, qty: 2 }] });
  assert.equal(done.po_status, 'received');
  assert.notEqual((await row(id)).received_at, null);
  const grn = (await owner.query('SELECT id FROM public.goods_receipts WHERE purchase_order_id=$1 AND voided_at IS NULL ORDER BY received_at DESC, id DESC LIMIT 1', [id])).rows[0].id;
  await one('office', 'SELECT public.void_goods_receipt($1,$2)', [grn, 'wrong order']);
});

test('p193: credit note naming no PO and no bill is flagged no_po; one naming a PO is not', async () => {
  await setSwitch('supplier-bills:on', true);
  const c1 = await enter('office', { kind: 'credit', net: '5.00' });
  assert.ok(c1.flags.includes('no_po'), `flags ${JSON.stringify(c1.flags)}`);
  await refused(one('office', 'SELECT public.approve_supplier_bill($1,null,false)', [c1.supplier_bill_id]), '22023', 'needs_reason');
  const id = await po('sent');
  const c2 = await enter('office', { kind: 'credit', po: id, net: '5.00' });
  assert.ok(!c2.flags.includes('no_po'), `flags ${JSON.stringify(c2.flags)}`);
});

test('rollbacks: p193 then p196 then p191 refuse while records exist (workflow runs them after this file)', async () => {
  assert.ok((await owner.query('SELECT count(*)::int n FROM public.goods_receipts')).rows[0].n > 0);
  assert.ok((await owner.query('SELECT count(*)::int n FROM public.supplier_bills')).rows[0].n > 0);
});
