/**
 * Jobs: outsourced jobs on the Job Board, in the browser (components/jobs/outsourced-*.tsx, lib/jobs/outsourced-*; proposal p177).
 * OFF (no "outsourced-jobs:on" marker in organization_settings.hidden_nav, the default): no button, no chip, no flag, and the feature's own read
 * (job_outsourcing) is never made. ON, database update not applied (this stack has no p177): the same as OFF plus no error banner (a missing
 * table is "not available yet"). ON with the update applied: the three labels and colours, the row buttons for admin and office only, Send out with
 * the supplier picker (and "Add 'X' as a new supplier" through the real Suppliers path), Back in, the overdue list, the purchase-order prompt,
 * "No machine yet", and a real read error with Retry.
 *
 * The p177 table and functions are not on this stack (proposals are applied by hand), so for the "update applied" cases the requests to
 * job_outsourcing and the three functions are answered by the test with a small in-memory copy (page.route); everything else (jobs, suppliers,
 * purchase orders, machine plans, bookings) is the real stack. What the database itself refuses (roles, other company, wrong state, double send,
 * support session, immutable history) is proved in the scratch rehearsal (supabase/proposals/p177_outsourced_jobs.rehearsal.md), not here.
 *
 * Shares the alpha company, so the marker is set and removed through SQL on that company only, and afterAll removes it again whatever happened.
 * Rows carry the run id so teardown removes them with the rest of the run. Serial, as the marker is shared state. Like the other specs there is
 * no per-spec skip for a missing backend (global setup fails); the one conditional skip is "update not applied" when the stack does have p177.
 * Must not change: the marker text (lib/jobs/outsourced-switch.ts) or the visible texts asserted here.
 */
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

import { OUTSOURCED_JOBS_ON_MARKER } from "@/lib/jobs/outsourced-switch";

import { adminClient, withDb } from "../support/fixtures";
import { playControl, signIn, world } from "./helpers";

const w = world();
let org = "";
const J: Record<string, string> = {};
const ids: Record<string, string> = {};
let supplierName = "";
let supplierId = "";
let newSupplierName = "";
let poId = "";

test.describe.configure({ mode: "serial" });

type Row = { id: string; job_id: string; state: string; supplier_id: string | null; supplier_name: string | null; due_back: string | null; marked_at: string; sent_out_at: string | null; back_in_at: string | null };
type Mock = { rows: Row[]; calls: { fn: string; body: Record<string, unknown> }[]; bookings: { id: string; machine_id: string; estimated_hours: number }[]; fail: boolean };

/** UK calendar date, YYYY-MM-DD, `days` from today. */
const ukDate = (days: number) => {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
};
const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

const setSwitch = (on: boolean) => withDb(async (db) => {
  const done = await db.query(
    "update public.organization_settings set hidden_nav = case when $2::boolean then array_append(array_remove(hidden_nav, $3), $3) else array_remove(hidden_nav, $3) end where organization_id = $1",
    [org, on, OUTSOURCED_JOBS_ON_MARKER],
  );
  if (done.rowCount !== 1) throw new Error(`no organization_settings row for ${org}`);
});
const tableExists = () => withDb(async (db) => (await db.query("select to_regclass('public.job_outsourcing') is not null as there")).rows[0].there as boolean);

const row = (page: Page, key: string): Locator => page.locator(`tr[data-job-id="${ids[J[key]]}"]`);
const newMock = (): Mock => ({ rows: [], calls: [], bookings: [], fail: false });
const record = (key: string, state: string, over: Partial<Row> = {}): Row => ({
  id: `00000000-0000-4000-8000-${String(Object.keys(J).indexOf(key) + 1).padStart(12, "0")}`, job_id: ids[J[key]], state,
  supplier_id: state === "to_be_sent" ? null : supplierId, supplier_name: state === "to_be_sent" ? null : supplierName, due_back: null,
  marked_at: new Date(Date.now() - 86_400_000).toISOString(), sent_out_at: state === "to_be_sent" ? null : new Date(Date.now() - 3_600_000).toISOString(), back_in_at: state === "complete" ? new Date().toISOString() : null, ...over,
});
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Answers the feature's own requests from `mock` (the table and the three functions, and the job's bookings); everything else goes to the real stack. */
async function mockOutsourcing(page: Page, mock: Mock) {
  await page.route("**/rest/v1/job_outsourcing*", (route) => {
    if (route.request().method() !== "GET") return route.continue();
    if (mock.fail) return json(route, { code: "57014", message: "canceling statement due to statement timeout" }, 500);
    // fetchAll pages with offset/limit and stops at an empty page: answer the first page only.
    const offset = Number(new URL(route.request().url()).searchParams.get("offset") ?? 0);
    return json(route, offset > 0 ? [] : mock.rows);
  });
  await page.route("**/rest/v1/rpc/mark_job_outsourced", (route) => {
    const body = route.request().postDataJSON() as { p_job: string };
    mock.calls.push({ fn: "mark_job_outsourced", body });
    mock.rows.push({ id: `mock-${mock.rows.length}`, job_id: body.p_job, state: "to_be_sent", supplier_id: null, supplier_name: null, due_back: null, marked_at: new Date().toISOString(), sent_out_at: null, back_in_at: null });
    return json(route, { job_id: body.p_job, state: "to_be_sent" });
  });
  await page.route("**/rest/v1/rpc/send_out_job", async (route) => {
    const body = route.request().postDataJSON() as { p_job: string; p_supplier: string; p_due_back: string | null };
    mock.calls.push({ fn: "send_out_job", body });
    const name = (await adminClient().from("suppliers").select("name").eq("id", body.p_supplier).single()).data?.name as string;
    const target = mock.rows.find((r) => r.job_id === body.p_job)!;
    Object.assign(target, { state: "in_progress", supplier_id: body.p_supplier, supplier_name: name, due_back: body.p_due_back, sent_out_at: new Date().toISOString() });
    return json(route, { job_id: body.p_job, state: "in_progress" });
  });
  await page.route("**/rest/v1/rpc/receive_back_job", (route) => {
    const body = route.request().postDataJSON() as { p_job: string };
    mock.calls.push({ fn: "receive_back_job", body });
    Object.assign(mock.rows.find((r) => r.job_id === body.p_job)!, { state: "complete", back_in_at: new Date().toISOString() });
    return json(route, { job_id: body.p_job, state: "complete" });
  });
  await page.route("**/rest/v1/rpc/undo_outsource_job", (route) => {
    const body = route.request().postDataJSON() as { p_job: string };
    mock.calls.push({ fn: "undo_outsource_job", body });
    const at = mock.rows.findIndex((r) => r.job_id === body.p_job && r.state === "to_be_sent");
    if (at >= 0) mock.rows.splice(at, 1);
    return json(route, { job_id: body.p_job, state: "not_outsourced" });
  });
  // The offer to remove a booking reads this job's own bookings; the board's other machine_bookings reads go on to the real stack.
  await page.route("**/rest/v1/machine_bookings*", (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET" || url.searchParams.get("status") !== "eq.booked") return route.continue();
    const wanted = url.searchParams.get("job_id")?.replace("eq.", "");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    return json(route, wanted === ids[J.markRemove] && offset === 0 ? mock.bookings : []);
  });
  await page.route("**/rest/v1/rpc/delete_machine_booking", (route) => {
    mock.calls.push({ fn: "delete_machine_booking", body: route.request().postDataJSON() as Record<string, unknown> });
    return route.fulfill({ status: 204, body: "" });
  });
}

test.beforeAll(async () => {
  org = w.tenants.alpha.id;
  for (const key of ["plain", "markRemove", "markKeep", "tbs", "tbs2", "prog", "over", "done"]) J[key] = `J-OS${key.toUpperCase()}-${w.runId}`;
  supplierName = `ZZ OS Plating ${w.runId}`;
  newSupplierName = `ZZ OS New Co ${w.runId}`;
  const admin = adminClient();
  const one = async (table: string, column: string, value: string, extra: Record<string, unknown>) => {
    const found = (await admin.from(table).select("id").eq("organization_id", org).eq(column, value).maybeSingle()).data;
    if (found) return found.id as string;
    const made = await admin.from(table).insert({ organization_id: org, [column]: value, ...extra }).select("id").single();
    expect(made.error).toBeNull();
    return made.data!.id as string;
  };
  for (const key of Object.keys(J)) ids[J[key]] = await one("jobs", "job_no", J[key], { customer: "Outsourced Co", description: `Outsourced ${key}` });
  supplierId = await one("suppliers", "name", supplierName, { email: `plating.${w.runId}@example.test` });
  // A received purchase order to the same supplier, linked to the in-progress job: the "is it back in?" prompt.
  const po = await admin.from("purchase_orders").insert({ organization_id: org, po_ref: `PO-OS-${w.runId}`, supplier: supplierName, status: "received", job_id: ids[J.prog], received_at: new Date(Date.now() + 3_600_000).toISOString() }).select("id").single();
  expect(po.error).toBeNull();
  poId = po.data!.id as string;
  await setSwitch(false);
});

test.afterAll(async () => {
  await setSwitch(false);
  const admin = adminClient();
  if (poId) await admin.from("purchase_orders").delete().eq("id", poId);
  await admin.from("suppliers").delete().eq("organization_id", org).in("name", [supplierName, newSupplierName]);
});

test("switch off (the default): no button, no chip, no flag, and the feature's own read is never made", async ({ page }) => {
  test.setTimeout(120_000);
  await setSwitch(false);
  const reads: string[] = [];
  page.on("request", (request) => { if (/\/rest\/v1\/job_outsourcing/.test(request.url())) reads.push(request.url()); });
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/jobs");
  const plain = row(page, "plain");
  await expect(plain).toBeVisible();
  await expect(playControl(plain, J.plain)).toBeVisible();
  await expect(plain.getByRole("button", { name: /Mark as outsourced/ })).toHaveCount(0);
  await expect(plain.getByTestId("no-machine-flag")).toHaveCount(0);
  await expect(plain.getByTestId("outsourced-chip")).toHaveCount(0);
  await expect(page.getByTestId("outsourced-panel")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(reads).toEqual([]);
});

test("switch on but the database update is not applied: the board is exactly as before, with no error", async ({ page }) => {
  test.setTimeout(120_000);
  test.skip(await tableExists(), "this stack has p177 applied, so 'not applied yet' cannot be shown on it");
  await setSwitch(true);
  const reads: string[] = [];
  page.on("request", (request) => { if (/\/rest\/v1\/job_outsourcing/.test(request.url())) reads.push(request.url()); });
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/jobs");
  const plain = row(page, "plain");
  await expect(plain).toBeVisible();
  await expect.poll(() => reads.length, { message: "the feature asked the database (and was told the table is missing)" }).toBeGreaterThan(0);
  await page.waitForLoadState("networkidle");
  await expect(playControl(plain, J.plain)).toBeVisible();
  await expect(plain.getByRole("button", { name: /Mark as outsourced/ })).toHaveCount(0);
  await expect(plain.getByTestId("no-machine-flag")).toHaveCount(0);
  await expect(page.getByTestId("outsourced-error")).toHaveCount(0);
  await expect(page.getByTestId("outsourced-panel")).toHaveCount(0);
});

test("switch on, update applied: labels, colours, buttons, overdue list, purchase-order prompt, No machine yet", async ({ page }) => {
  test.setTimeout(180_000);
  await setSwitch(true);
  const mock = newMock();
  mock.rows.push(record("tbs", "to_be_sent"), record("prog", "in_progress", { due_back: ukDate(5) }), record("over", "in_progress", { due_back: ukDate(-3) }), record("done", "complete", { due_back: ukDate(-9) }));
  await mockOutsourcing(page, mock);
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/jobs");

  const tbs = row(page, "tbs");
  await expect(tbs.getByTestId("outsourced-chip")).toHaveText("Outsourced (To be sent)");
  await expect(tbs.getByTestId("outsourced-chip")).toHaveAttribute("data-colour", "grey");
  // The chip stands in for the in-house status, and an outsourced job has no Play (it needs no machine).
  await expect(tbs.getByTestId("job-status")).not.toContainText("Not started");
  await expect(playControl(tbs, J.tbs)).toHaveCount(0);
  await expect(tbs.getByRole("button", { name: `Send out: ${J.tbs}` })).toBeVisible();
  await expect(tbs.getByRole("button", { name: `Undo outsourcing: ${J.tbs}` })).toBeVisible();
  await expect(tbs.getByRole("button", { name: /Mark as outsourced|Back in/ })).toHaveCount(0);

  const prog = row(page, "prog");
  await expect(prog.getByTestId("outsourced-chip")).toHaveText(`Outsourced (In progress): ${supplierName}, due back ${ddmm(ukDate(5))}`);
  await expect(prog.getByTestId("outsourced-chip")).toHaveAttribute("data-colour", "yellow");
  await expect(prog.getByTestId("outsourced-overdue")).toHaveCount(0);
  await expect(prog.getByRole("button", { name: `Back in: ${J.prog}` })).toBeVisible();

  const over = row(page, "over");
  await expect(over.getByTestId("outsourced-chip")).toContainText(`due back ${ddmm(ukDate(-3))}`);
  await expect(over.getByTestId("outsourced-overdue")).toHaveText("Overdue");

  const done = row(page, "done");
  await expect(done.getByTestId("outsourced-chip")).toHaveText("Outsourced (Complete)");
  await expect(done.getByTestId("outsourced-chip")).toHaveAttribute("data-colour", "green");
  await expect(done.getByRole("button", { name: /Mark as outsourced|Send out|Back in|Undo/ })).toHaveCount(0);
  await expect(prog.getByRole("button", { name: /Undo/ })).toHaveCount(0);

  // An in-house job with no machine: the button, and the small flag.
  const plain = row(page, "plain");
  await expect(plain.getByRole("button", { name: `Mark as outsourced: ${J.plain}` })).toBeVisible();
  await expect(plain.getByTestId("no-machine-flag")).toHaveText("No machine yet");
  await expect(playControl(plain, J.plain)).toBeVisible();

  // The panel: the overdue job, and the purchase order that was received for the in-progress job (a prompt: nothing moved by itself).
  const panel = page.getByTestId("outsourced-panel");
  await expect(panel.getByTestId("outsourced-overdue-list").locator(`li[data-job-id="${ids[J.over]}"]`)).toContainText(`${J.over} ${supplierName}, due back ${ddmm(ukDate(-3))} (3 days late)`);
  await expect(panel.getByTestId("outsourced-overdue-list").locator(`li[data-job-id="${ids[J.prog]}"]`)).toHaveCount(0);
  const prompt = panel.getByTestId("outsourced-po-prompts").locator(`li[data-job-id="${ids[J.prog]}"]`);
  await expect(prompt).toContainText(`PO-OS-${w.runId} from ${supplierName} was received. Is ${J.prog} back in?`);
  expect(mock.calls).toEqual([]);
  await expect(prog.getByTestId("outsourced-chip")).toContainText("Outsourced (In progress)");
});

test("Back in asks first, then moves the job to Complete (from the row, and from the purchase-order prompt)", async ({ page }) => {
  test.setTimeout(180_000);
  await setSwitch(true);
  const mock = newMock();
  mock.rows.push(record("prog", "in_progress", { due_back: ukDate(5) }), record("over", "in_progress", { due_back: ukDate(-3) }));
  await mockOutsourcing(page, mock);
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/jobs");
  await row(page, "over").getByRole("button", { name: `Back in: ${J.over}` }).click();
  const dialog = page.getByRole("dialog", { name: `${J.over} back in?` });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(mock.calls).toEqual([]);
  await row(page, "over").getByRole("button", { name: `Back in: ${J.over}` }).click();
  await page.getByRole("dialog", { name: `${J.over} back in?` }).getByRole("button", { name: "Back in", exact: true }).click();
  await expect(row(page, "over").getByTestId("outsourced-chip")).toHaveText("Outsourced (Complete)");
  expect(mock.calls).toEqual([{ fn: "receive_back_job", body: { p_job: ids[J.over] } }]);
  await expect(page.getByTestId("outsourced-overdue-list")).toHaveCount(0);
  // The prompt for the in-progress job: pressing its Back in asks too, and only then moves the job.
  const prompt = page.getByTestId("outsourced-po-prompts").locator(`li[data-job-id="${ids[J.prog]}"]`);
  await prompt.getByRole("button", { name: `Back in: ${J.prog}` }).click();
  await page.getByRole("dialog", { name: `${J.prog} back in?` }).getByRole("button", { name: "Back in", exact: true }).click();
  await expect(row(page, "prog").getByTestId("outsourced-chip")).toHaveText("Outsourced (Complete)");
  expect(mock.calls.map((c) => c.fn)).toEqual(["receive_back_job", "receive_back_job"]);
});

test("Mark as outsourced offers (never forces) to remove an existing booking", async ({ page }) => {
  test.setTimeout(180_000);
  await setSwitch(true);
  const mock = newMock();
  mock.bookings.push({ id: "00000000-0000-4000-8000-0000000000b1", machine_id: "00000000-0000-4000-8000-0000000000c1", estimated_hours: 6 });
  await mockOutsourcing(page, mock);
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/jobs");
  // Keep: the job is marked, the booking is left alone.
  await row(page, "markKeep").getByRole("button", { name: `Mark as outsourced: ${J.markKeep}` }).click();
  await expect(row(page, "markKeep").getByTestId("outsourced-chip")).toHaveText("Outsourced (To be sent)");
  await expect(page.getByRole("dialog", { name: `Remove ${J.markKeep} from the schedule?` })).toHaveCount(0); // that job holds no booking
  // Remove: marked, then the offer, then Remove booking calls the existing removal function with the booking's id.
  await row(page, "markRemove").getByRole("button", { name: `Mark as outsourced: ${J.markRemove}` }).click();
  const offer = page.getByRole("dialog", { name: `Remove ${J.markRemove} from the schedule?` });
  await expect(offer).toContainText("a machine booking (6 h)");
  await offer.getByRole("button", { name: "Keep booking" }).click();
  expect(mock.calls.filter((c) => c.fn === "delete_machine_booking")).toEqual([]);
  expect(mock.calls.map((c) => c.fn)).toEqual(["mark_job_outsourced", "mark_job_outsourced"]);
  await expect(row(page, "markRemove").getByTestId("outsourced-chip")).toHaveText("Outsourced (To be sent)");
});

test("Send out: pick a supplier (or add one through the existing Suppliers path), optional due-back date", async ({ page }) => {
  test.setTimeout(180_000);
  await setSwitch(true);
  const mock = newMock();
  mock.rows.push(record("tbs", "to_be_sent"), record("tbs2", "to_be_sent"));
  await mockOutsourcing(page, mock);
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/jobs");

  // An existing supplier, with a due-back date.
  await row(page, "tbs").getByRole("button", { name: `Send out: ${J.tbs}` }).click();
  let dialog = page.getByRole("dialog", { name: `Send out ${J.tbs}` });
  await expect(dialog.getByRole("button", { name: "Send out", exact: true })).toBeDisabled();
  const picker = dialog.getByTestId("supplier-picker");
  await picker.getByRole("combobox").fill(supplierName.toLowerCase());
  await expect(picker.getByTestId("add-supplier-option")).toHaveCount(0); // it exists (any capital letters): never offered as new
  await picker.getByRole("option", { name: supplierName }).click();
  await expect(dialog.getByTestId("supplier-chosen")).toContainText(supplierName);
  const due = ukDate(7);
  await dialog.getByLabel("Due back (optional)").fill(due);
  await dialog.getByRole("button", { name: "Send out", exact: true }).click();
  await expect(row(page, "tbs").getByTestId("outsourced-chip")).toHaveText(`Outsourced (In progress): ${supplierName}, due back ${ddmm(due)}`);
  expect(mock.calls).toEqual([{ fn: "send_out_job", body: { p_job: ids[J.tbs], p_supplier: supplierId, p_due_back: due } }]);

  // A new supplier, no due-back date: "Add 'X' as a new supplier" saves it (trimmed) through the real Suppliers path, once.
  await row(page, "tbs2").getByRole("button", { name: `Send out: ${J.tbs2}` }).click();
  dialog = page.getByRole("dialog", { name: `Send out ${J.tbs2}` });
  await dialog.getByTestId("supplier-picker").getByRole("combobox").fill(`  ${newSupplierName}  `);
  await dialog.getByTestId("add-supplier-option").click();
  await expect(dialog.getByTestId("supplier-chosen")).toContainText(newSupplierName);
  const made = await adminClient().from("suppliers").select("id, name").eq("organization_id", org).eq("name", newSupplierName);
  expect(made.data).toHaveLength(1);
  await dialog.getByRole("button", { name: "Send out", exact: true }).click();
  await expect(row(page, "tbs2").getByTestId("outsourced-chip")).toHaveText(`Outsourced (In progress): ${newSupplierName}`);
  expect(mock.calls[1]).toEqual({ fn: "send_out_job", body: { p_job: ids[J.tbs2], p_supplier: made.data![0].id, p_due_back: null } });
});

test("Undo takes a mistaken mark back (asks first, only while To be sent); the job can be marked again", async ({ page }) => {
  test.setTimeout(180_000);
  await setSwitch(true);
  const mock = newMock();
  mock.rows.push(record("tbs", "to_be_sent"));
  await mockOutsourcing(page, mock);
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/jobs");
  await row(page, "tbs").getByRole("button", { name: `Undo outsourcing: ${J.tbs}` }).click();
  await page.getByRole("dialog", { name: `Undo outsourcing for ${J.tbs}?` }).getByRole("button", { name: "Cancel" }).click();
  expect(mock.calls).toEqual([]);
  await row(page, "tbs").getByRole("button", { name: `Undo outsourcing: ${J.tbs}` }).click();
  await page.getByRole("dialog", { name: `Undo outsourcing for ${J.tbs}?` }).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(row(page, "tbs").getByTestId("outsourced-chip")).toHaveCount(0);
  expect(mock.calls).toEqual([{ fn: "undo_outsource_job", body: { p_job: ids[J.tbs] } }]);
  await expect(row(page, "tbs").getByRole("button", { name: `Mark as outsourced: ${J.tbs}` })).toBeVisible();
});

test("viewer sees the status only; workshop sees Back in and nothing else; office sees the buttons", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await setSwitch(true);
  const seen: Record<string, number> = {};
  const back: Record<string, number> = {};
  for (const role of ["workshop", "viewer", "office"] as const) {
    const context = role === "workshop" ? page.context() : await browser.newContext();
    const p = role === "workshop" ? page : await context.newPage();
    const mock = newMock();
    mock.rows.push(record("tbs", "to_be_sent"), record("prog", "in_progress", { due_back: ukDate(5) }));
    await mockOutsourcing(p, mock);
    await signIn(p, w.tenants.alpha.users[role]);
    await p.goto("/jobs");
    await expect(row(p, "prog").getByTestId("outsourced-chip")).toContainText("Outsourced (In progress)");
    seen[role] = await row(p, "tbs").getByRole("button", { name: /Send out|Back in|Mark as outsourced/ }).count() + await row(p, "plain").getByRole("button", { name: /Mark as outsourced/ }).count();
    // Owner decision: workshop may press Back in (and only that); the Undo control and Mark / Send out stay with admin and office.
    back[role] = await row(p, "prog").getByRole("button", { name: `Back in: ${J.prog}` }).count();
    expect(await row(p, "tbs").getByRole("button", { name: /Undo/ }).count()).toBe(role === "office" ? 1 : 0);
    if (role !== "workshop") await context.close();
  }
  expect(seen).toEqual({ workshop: 0, viewer: 0, office: 2 });
  expect(back).toEqual({ workshop: 1, viewer: 0, office: 1 });
});

test("a real read error is shown with Retry, never as an empty board", async ({ page }) => {
  test.setTimeout(120_000);
  await setSwitch(true);
  const mock = newMock();
  mock.rows.push(record("prog", "in_progress", { due_back: ukDate(5) }));
  mock.fail = true;
  await mockOutsourcing(page, mock);
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/jobs");
  const error = page.getByTestId("outsourced-error");
  await expect(error).toContainText("Outsourced jobs can't be read right now.");
  await expect(row(page, "prog").getByTestId("outsourced-chip")).toHaveCount(0);
  // The board re-reads this list on its own whenever the machine plans finish loading (the refresh key), so the moment the read starts working again
  // the panel may leave by itself, before or while Retry is pressed. Press Retry only while the error is still there; either way it must end healthy.
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  mock.fail = false;
  await expect(async () => {
    if (await error.count()) await error.getByRole("button", { name: "Retry" }).click({ timeout: 3_000 });
    await expect(error).toHaveCount(0, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await expect(row(page, "prog").getByTestId("outsourced-chip")).toContainText("Outsourced (In progress)");
});
