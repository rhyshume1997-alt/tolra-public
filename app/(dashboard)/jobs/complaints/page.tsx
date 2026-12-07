/**
 * BOUNDARY (Jobs, Track F p195). Route /jobs/complaints inside the dashboard shell.
 * Input: none (the screen reads its own query: ?email, ?attachment). Output: the customer complaints screen, behind the complaints:on switch
 * (admin and office only). Must not change: this file only mounts the screen; every rule lives in lib/complaints and the database.
 */
import type { Metadata } from "next";

import { ComplaintsScreen } from "@/components/complaints/complaints-screen";

export const metadata: Metadata = { title: "Customer complaints" };

export default function ComplaintsPage() {
  return <ComplaintsScreen />;
}
