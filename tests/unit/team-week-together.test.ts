/**
 * BOUNDARY (module 7, Dashboard, and weekly hours): what waits for the weekly approval state (lib/time-week loadWeek).
 * Inputs: a stand-in client whose approval answer is held back. Output: pass / fail only.
 * Must not change: a screen where hours are approved reads its revision before any of the records; only the dashboard's team view, where nothing
 * can be approved, asks for them together, and a failed approval read still fails it.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { loadTeamWeek } from "@/lib/dashboard/load-team-week";
import { loadWeek } from "@/lib/time-week";

let asked: string[];
let approval: { answer: (value: { data: unknown; error: unknown }) => void };
const client = () => {
  const request = (name: string) => {
    const chain: unknown = new Proxy({}, {
      get: (_target, key) => (key === "then"
        ? (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
          asked.push(name);
          const reply = name === "time_week_status" ? new Promise((answer) => { approval = { answer }; }) : Promise.resolve({ data: [], error: null });
          return reply.then(ok, bad);
        }
        : () => chain),
    });
    return chain;
  };
  return { from: request, rpc: request } as unknown as Parameters<typeof loadWeek>[0];
};
const settle = () => new Promise((done) => setTimeout(done, 5));
const row = { user_id: "ann", revision: "r1", state: "not_approved", approved_revision: null, approved_at: null, approved_by: null, totals: null, note: null };

beforeEach(() => { asked = []; });

describe("the week's records and its approval state", () => {
  it("weekly hours reads the revision first, and nothing else until it is in", async () => {
    const week = loadWeek(client(), "2026-12-21", null);
    await settle();
    expect(asked).toEqual(["time_week_status"]);
    approval.answer({ data: [row], error: null });
    expect((await week).people.map((person) => [person.userId, person.status?.revision])).toEqual([["ann", "r1"]]);
  });

  it("the dashboard's team view asks for the hours beside it, and still lists a person with no hours", async () => {
    const team = loadTeamWeek(client(), new Date("2026-12-23T10:00:00Z"));
    await settle();
    expect(asked).toContain("attendance_events");
    approval.answer({ data: [row], error: null });
    expect((await team).rows).toHaveLength(1);
  });

  it("a failed approval read fails the team view: no hours are shown", async () => {
    const team = loadTeamWeek(client(), new Date("2026-12-23T10:00:00Z"));
    const failed = expect(team).rejects.toBeTruthy();
    await settle();
    approval.answer({ data: null, error: { message: "boom" } });
    await failed;
  });
});
