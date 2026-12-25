// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Job Board): the first tap on Send out opens its dialog at once, because the board fetched the dialogs' code in a quiet moment.
 * Must not be changed: with the company switch off, or for a person who can press none of the buttons, that code is never fetched.
 */
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetched: 0 }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: "office", session: null }), useMaybeUser: () => ({ activeRole: "office", session: null }) }));
vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("@/components/jobs/outsourced-dialogs", () => {
  h.fetched += 1;
  const dialog = (title: string) => function Dialog({ job }: { job: { job_no: string } | null }) { return job ? `${title} ${job.job_no}` : null; };
  return { SendOutDialog: dialog("Sending out"), BackInDialog: dialog("Back in"), RemoveBookingDialog: dialog("Booking"), UndoDialog: dialog("Undo") };
});

import { OutsourcedControls, OutsourcedProvider } from "@/components/jobs/outsourced-jobs";
import type { OutsourcedRecord } from "@/lib/jobs/outsourced-state";
import { INERT_OUTSOURCED, type OutsourcedJobsValue } from "@/lib/jobs/use-outsourced-jobs";

const record = { jobId: "job-1", state: "to_be_sent", supplierId: null, supplierName: null, dueBack: null, markedAt: "2026-11-30T09:00:00Z", sentOutAt: null, backInAt: null } as OutsourcedRecord;
let root: Root;
let host: HTMLElement;
let idle: (() => void)[] = [];
const quietMoment = () => act(async () => { for (const run of idle.splice(0)) run(); for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const board = (over: Partial<OutsourcedJobsValue>) => act(async () => {
  const value = { ...INERT_OUTSOURCED, availability: "ready" as const, record: () => record, ...over };
  root.render(createElement(OutsourcedProvider as ComponentType<{ value: OutsourcedJobsValue }>, { value }, createElement(OutsourcedControls, { job: { id: "job-1", job_no: "J-1" } })));
});

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(window, { requestIdleCallback: (run: () => void) => idle.push(run), cancelIdleCallback: () => { idle = []; } });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); });

// In this order: once fetched, the code stays with the page.
it("switch off, still loading, or nothing the person may press: the code is not fetched", async () => {
  for (const over of [{ availability: "off" }, { availability: "loading" }, {}] as Partial<OutsourcedJobsValue>[]) {
    await board(over);
    await quietMoment();
  }
  expect(h.fetched).toBe(0);
});

it("the first tap opens the dialog at once", async () => {
  await board({ canManage: true });
  expect(h.fetched).toBe(0); // never in the way of the list
  await quietMoment();
  expect(h.fetched).toBe(1);
  act(() => { host.querySelector<HTMLButtonElement>('[data-testid="outsourced-send_out"]')!.click(); });
  expect(host.textContent).toContain("Sending out J-1");
});
