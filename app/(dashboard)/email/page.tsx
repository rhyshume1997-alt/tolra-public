"use client";

/** Email history: the new view is the only view. */

import { useCallback, useEffect, useMemo, useState } from "react";

import { EmailRedesign, type EmailRow } from "@/components/email/email-redesign";
import { RoleGate } from "@/components/role-gate";
import { fmtDateTime } from "@/lib/dates";
import { friendlyError } from "@/lib/friendly-error";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";
import { toast } from "sonner";

const STATUS_LABEL: Record<string, string> = {
  drafted: "Drafted", copied: "Copied", sent_manually: "Sent manually", sent_via_system: "Submitted", not_delivered: "Not delivered", failed: "Failed", sending: "Sending", unknown: "Needs checking",
};

export default function EmailPage() {
  const [filters, setFilters] = useState(new Set(["all"]));
  const [rows, setRows] = useState<EmailRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { activeRole } = useUser();
  const [settling, setSettling] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (!supabase) throw new Error("Supabase is not configured.");
      // delivery_status exists only once proposal p184 is applied: without it, read the history as before.
      const base = "id, to_email, subject, body, status, related_to_type, drafted_at, sent_at";
      const db = supabase;
      const read = (columns: string) => db.from("email_history").select(columns).order("drafted_at", { ascending: false }).limit(100);
      let result = await read(`${base}, delivery_status`);
      if (result.error) result = await read(base);
      const { data, error: queryError } = result;
      if (queryError) throw queryError;
      setRows(((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => ({
        id: String(row.id),
        to: String(row.to_email || ""),
        subject: String(row.subject || ""),
        body: String(row.body || ""),
        // Microsoft accepting a send only means it was submitted; a bounce that p184 matched to this e-mail marks it not delivered.
        status: row.status === "sent_via_system" && row.delivery_status === "not_delivered" ? "not_delivered" : String(row.status || "drafted"),
        related: String(row.related_to_type || "general").replace(/_/g, " "),
        when: fmtDateTime(String(row.sent_at || row.drafted_at)),
      })));
    } catch (err) {
      setError(friendlyError(err, "Couldn't load email history."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** An admin who checked settles a job e-mail whose outcome was unknown (it went, or it didn't and may be sent again). */
  async function settle(item: EmailRow, as: "sent" | "failed") {
    setSettling(item.id);
    try {
      const response = await fetch("/api/send-job/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ historyId: item.id, as }) });
      if (!response.ok) throw new Error("settle failed");
      toast.success(as === "sent" ? "Marked as sent" : "Marked as not sent. It can be sent again.");
      await load();
    } catch (err) {
      toast.error(friendlyError(err, "Couldn't update that email. Try again."));
    } finally {
      setSettling(null);
    }
  }

  const visible = useMemo(() => filters.has("all") ? rows : rows.filter((row) => filters.has(row.status) || (filters.has("failed") && row.status === "not_delivered")), [filters, rows]);
  const count = (status: string) => (loading || error ? "—" : String(rows.filter((row) => row.status === status || (status === "failed" && row.status === "not_delivered")).length));

  return (
    <RoleGate allowed={["admin", "office"]}>
      <EmailRedesign
        filters={filters}
        setFilters={setFilters}
        visible={visible}
        loading={loading}
        error={error}
        count={count}
        load={load}
        statusLabel={(status) => STATUS_LABEL[status] ?? status}
        settle={activeRole === "admin" ? settle : undefined}
        settling={settling}
      />
    </RoleGate>
  );
}
