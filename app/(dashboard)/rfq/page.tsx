"use client";

/** RFQ Control Centre. Both presentations reuse the same intake, quote and mail handlers.
 * The Customer and Received date boxes (components/list-lookup) narrow the list and the Show counts only; the tiles count every RFQ.
 * Edit and moving an RFQ between New, Clarification and Ready are components/rfq/edit-rfq-dialog.tsx; a status this page doesn't know is a plain badge.
 * A long list is drawn 100 cards at a time; the tiles, the Show counts and the filters cover every RFQ, drawn or not. Show, Filters, the customer
 * and dates are as they were left when a person comes back (lib/quotes/list-view.ts). While a box is open over the cards they aren't drawn again unless
 * something they show has changed (components/quotes/still-behind.tsx); `watch` names everything the cards show.
 * There are no tick boxes: this page has no export, and the database can't archive an RFQ, so ticks would have nothing to do. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmailLinkPanel, EmailViewer, type LinkedEmail, loadLinkedEmails } from "@/components/inbound-email-links";
import { toast } from "sonner";
import { FileText, HelpCircle, Inbox, MailCheck, Plus, Send, Sparkles } from "lucide-react";

import { ColumnToggle } from "@/components/column-toggle";
import { FilterBar } from "@/components/filter-bar";
import { ListLookupBar } from "@/components/list-lookup";
import { RfqRedesign } from "@/components/rfq/rfq-redesign";
import { EditRfqDialog, MoveRfqSelect } from "@/components/rfq/edit-rfq-dialog";
import { EmailAttachments } from "@/components/rfq/email-attachments";
import { RfqCustomerMatch, RfqQuoteButton, useRfqCustomerMatches } from "@/components/rfq/customer-match";
import { ClarifyTo, useReplyRecipients } from "@/components/rfq/clarify-recipients";
import { RowsInParts } from "@/components/ui/rows-in-parts";
import { ShowMoreRows } from "@/components/quotes/show-more";
import { StillBehind } from "@/components/quotes/still-behind";
import { ListUntilFresh } from "@/components/quotes/list-until-fresh";
import { useSalesListView } from "@/lib/quotes/list-view";
import { usePageOpen } from "@/lib/quotes/page-open";
import { clearSalesCache, readNewest, readSalesCache, SALES_PAGE_SIZE, SUPERSEDED, writeSalesCache } from "@/lib/quotes/sales-cache";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { RoleGate } from "@/components/role-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useCompanyProfile } from "@/lib/company";
import { ListFilterNotice, useListFilter } from "@/components/list-filter-notice";
import { ReadyLink } from "@/components/ui/ready-link";
import { calendarDate, fmtDate } from "@/lib/dates";
import { type LookupOf, inLookup, lookupWords } from "@/lib/list-lookup";
import { DEMO_MODE } from "@/lib/demo";
import { renderTemplate } from "@/lib/email/templates/defaults";
import { friendlyError } from "@/lib/friendly-error";
import { gbp } from "@/lib/money";
import { RFQ_DISPLAY_KEY, rfqCardFields } from "@/lib/rfq-display";
import { useColumnVisibility } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";
import { useSaving } from "@/lib/use-saving";
import { useUser } from "@/lib/use-user";
import { INBOX_CHECK_URL, INBOX_NEW_EVENT, type InboxCheckReply, runsInboxCheck } from "@/lib/inbox-auto-check";
import { fetchAll, truncationNotice } from "@/lib/fetch-all";
import { ClarifyOutcomeUnknown, inAppClarificationToast, logRfqClarification, rfqClarificationToast, sendRfqClarificationInApp } from "@/lib/rfq-clarification";
import { viewOwner } from "@/lib/kept-view";
import { rfqsBegun } from "@/lib/rfq/early-read";
import { everyRow } from "@/lib/rfq/every-row";
import { useClarifyTemplate } from "@/lib/rfq/use-clarify-template";
import { linkedRecordId } from "@/lib/record-link";
import { plainStatus } from "@/lib/rfq-edit";
import { replyTargetByRfq } from "@/lib/rfq-reply-target";
import { type LinkedQuote, type RfqStage, linkedQuotes, matchesStatusFilter, rfqFigures, rfqSpec, rfqStage, rfqStageLabel, showsStatusBadge } from "@/lib/rfq-stage";

type RfqRow = {
  id: string;
  customer: string;
  email: string;
  phone: string;
  description: string;
  value: number;
  quantity?: number;
  material?: string;
  status: "new" | "clarification" | "ready" | "quoted";
  received: string;
  /** The same day as YYYY-MM-DD (UK time), for the Received date boxes. Missing on demo rows. */
  receivedOn?: string;
  notes?: string;
};

/** What the Customer and date boxes look at (components/list-lookup). */
const lookupOf: LookupOf<RfqRow> = { name: (rfq) => rfq.customer, date: (rfq) => rfq.receivedOn };

const STAGE_META: Record<RfqStage, { label: string; badge: string }> = {
  outstanding: { label: "Outstanding", badge: "bg-amber-100 text-amber-800" },
  quoted: { label: "Quoted", badge: "rounded-md border-green-300 bg-green-100 text-green-800 dark:border-green-700 dark:bg-green-900/40 dark:text-green-200" },
  won: { label: "Won", badge: "bg-green-100 text-green-700" },
  lost: { label: "Lost", badge: "bg-red-100 text-red-700" },
};

// Sample rows are only used when DEMO_MODE is on; real tenants trust the database, including an empty result.
const sampleRfqs: RfqRow[] = [
  { id: "1", customer: "Aerospace Components Ltd", email: "procurement@aerospace.example", phone: "01698 000 0003", description: "CNC machined titanium brackets x50", value: 8400, status: "new", received: "8 May 2026", notes: "Drawing Rev 3 attached. Grade 5 Ti-6Al-4V." },
  { id: "2", customer: "Defence Manufacturing Co", email: "procurement@defencemanufacturing.example", phone: "01698 000 0004", description: "Precision milled components x200", value: 12850, status: "clarification", received: "6 May 2026", notes: "Material grade not specified." },
  { id: "3", customer: "Precision Engineering Group", email: "quotes@precision.example", phone: "01698 000 0005", description: "Stainless steel shafts x30", value: 6200, status: "ready", received: "5 May 2026", notes: "316 grade confirmed." },
];

const statusMeta = {
  new: { label: "New", badge: "bg-blue-600 text-white", icon: Inbox },
  clarification: { label: "Clarification", badge: "bg-amber-500 text-white", icon: HelpCircle },
  ready: { label: "Ready", badge: "bg-green-600 text-white", icon: Sparkles },
  quoted: { label: "Quoted", badge: "bg-slate-600 text-white", icon: FileText },
};
/** A stored status this version doesn't know: a plain badge with its own words. */
const unknownMeta = (status: string) => ({ label: plainStatus(status), badge: "bg-slate-200 text-slate-800", icon: FileText });

const TEMPLATES: Record<string, { subject: string; body: (company: string) => string }> = {
  "Material spec": {
    subject: "Material specification needed for your RFQ",
    body: (company) => `Hi,\n\nThanks for your RFQ. Before we can quote, could you please confirm the material specification (grade, condition and any certification you need)?\n\nBest regards,\n${company}`,
  },
  "Missing drawings": {
    subject: "Drawings needed for your RFQ",
    body: (company) => `Hi,\n\nThanks for your RFQ. We couldn't find drawings with your request. Could you please send the drawings (PDF or STEP, latest revision) so we can quote accurately?\n\nBest regards,\n${company}`,
  },
  "Quantity confirm": {
    subject: "Please confirm quantities for your RFQ",
    body: (company) => `Hi,\n\nThanks for your RFQ. Could you please confirm the quantities you need (and whether you would like prices for any additional quantity breaks)?\n\nBest regards,\n${company}`,
  },
};

type CachedRfqSnapshot = {
  rfqs: RfqRow[];
  linked: Map<string, LinkedQuote>;
  inboundByRfq: Map<string, string>;
  mailLinksFailed: boolean;
};

export default function RfqPage() {
  const { profile, session } = useUser();
  const canChange = !session?.support && !session?.read_only;
  const orgId = profile?.organization_id ?? null;
  const owner = viewOwner(profile);
  const cachedOnMount = supabase ? readSalesCache<CachedRfqSnapshot>(orgId, "rfqs") : null;
  // Customer match on each RFQ and the quote opened with that customer (components/rfq/customer-match): inbox-flow:on only.
  const customerMatches = useRfqCustomerMatches(useCompanyUiSwitch("inbox-flow:on"));
  const { profile: company } = useCompanyProfile();
  const { saving, run } = useSaving();
  const { hidden: hiddenFields, isVisible } = useColumnVisibility(RFQ_DISPLAY_KEY);
  const cardFields = useMemo(() => rfqCardFields(hiddenFields), [hiddenFields]);
  const [rfqs, setRfqs] = useState<RfqRow[]>(() => cachedOnMount?.rfqs ?? (DEMO_MODE ? sampleRfqs : []));
  const [linked, setLinked] = useState<Map<string, LinkedQuote>>(() => cachedOnMount?.linked ?? new Map());
  // /rfq?filter=clarification (the dashboard's "View all"): outstanding RFQs awaiting clarification only.
  const [listFilter, clearListFilter] = useListFilter("rfq");
  const { phase: stage, setPhase: setStage, filters, setFilters, lookup, setLookup, limit, setLimit } = useSalesListView<RfqStage | "all">({ profile, page: "rfqs", firstPhase: "outstanding", listFilter });
  const [loading, setLoading] = useState(() => !cachedOnMount);
  // The rows on screen are cached ones: shown, but not usable (ListUntilFresh) and no link is resolved against them until a fresh read lands.
  const [updating, setUpdating] = useState(() => Boolean(cachedOnMount));
  const cachedRowsShown = useRef(updating);
  /** Called as soon as a change is saved: the cached lists it may affect go, and a read already running asks again (lib/quotes/sales-cache). */
  const listsChanged = () => clearSalesCache(orgId);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<RfqRow | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [clarifying, setClarifying] = useState<RfqRow | null>(null);
  // The mail app was opened for this RFQ; it's only logged as sent once the person confirms it went.
  const [mailOpened, setMailOpened] = useState(false);
  /** The in-app send may have gone: the mail app and a second Send are not offered until Sent Items has been checked. */
  const [sendUnknown, setSendUnknown] = useState(false);
  const [creating, setCreating] = useState(false);
  // Microsoft 365 mail (admin and office; office needs proposal p188): RFQs made from an e-mail (rfq id -> stored message id), and the reply / forward dialog.
  const [inboundByRfq, setInboundByRfq] = useState<Map<string, string>>(() => cachedOnMount?.inboundByRfq ?? new Map());
  const [mailLinksFailed, setMailLinksFailed] = useState(() => cachedOnMount?.mailLinksFailed ?? false);
  // Customer PO / supplier e-mails linked or suggested (migration 125; empty without it), by RFQ, and the e-mail open in the viewer.
  const [emailLinks, setEmailLinks] = useState<Map<string, LinkedEmail>>(new Map());
  const [viewEmail, setViewEmail] = useState<string | null>(null);
  // /rfq?email=<id> (the quote screen's "View email"): open that stored e-mail once.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("email");
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname);
    setViewEmail(id);
  }, []);
  // /rfq?rfq=<id> (the Inbox's "Open RFQ", lib/record-link rfqHref): open that RFQ once a fresh list has loaded.
  useEffect(() => {
    if (loading || updating || error) return;
    const id = linkedRecordId(window.location.search, "rfq");
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname);
    const found = rfqs.find((rfq) => rfq.id === id);
    if (found) setViewing(found);
    else toast.info("That RFQ isn't in your list any more.");
  }, [error, loading, rfqs, updating]);
  const [checking, setChecking] = useState(false);
  // null until the server says how this company's inbox is read; there is no Check inbox button until it can be (hidden until built, Rhys
  // Tue 20 Oct). "delegated": its own Microsoft 365 connection (C1, /api/mail/check: admin and office); "legacy": the app-only mailbox
  // (/api/mail/poll: admins only).
  const [mailCheck, setMailCheck] = useState<"delegated" | "legacy" | null>(null);
  const [mailing, setMailing] = useState<{ rfq: RfqRow; mode: "reply" | "forward" } | null>(null);
  const [mailTo, setMailTo] = useState("");
  const [mailComment, setMailComment] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  const signOffName = company?.name ?? "";
  // The company's own clarification text (Settings > Email templates); null = the default (also when it takes too long to come).
  const clarifyTemplate = useClarifyTemplate(!loading && !updating);
  /** The newest press of Clarify. Another press, or another box opened while the wording is read, leaves the earlier one unanswered. */
  const clarifyAsked = useRef(0);
  const otherBox = viewing ?? editingId ?? viewEmail ?? mailing ?? (creating || null);
  useEffect(() => { if (otherBox) clarifyAsked.current += 1; }, [otherBox]);
  const openClarify = useCallback(async (rfq: RfqRow) => {
    const asked = ++clarifyAsked.current;
    setViewing(null);
    const clarifyOverride = await clarifyTemplate();
    if (asked !== clarifyAsked.current) return;
    const email = renderTemplate("rfq_clarify", { company_name: signOffName, customer_name: rfq.customer }, clarifyOverride);
    setSubject(email.subject);
    setBody(email.text);
    setMailOpened(false);
    setSendUnknown(false);
    setClarifying(rfq);
  }, [signOffName, clarifyTemplate]);

  // Clarify sends in-app (a reply on the RFQ's e-mail) for admin and office; the To box shows exactly who it goes to (Codex #769).
  const inboxFlow = useCompanyUiSwitch("inbox-flow:on");
  const holdsAdmin = profile?.role === "admin" || profile?.secondary_role === "admin";
  const inAppEmail = inboxFlow && clarifying && (holdsAdmin || profile?.role === "office") ? inboundByRfq.get(clarifying.id) : undefined;
  const replyTo = useReplyRecipients(inAppEmail);

  const checksInbox = runsInboxCheck(profile);
  useEffect(() => {
    if (!checksInbox) return;
    let live = true;
    const answer = (res: Response) => (res.ok ? res.json() : {});
    void (async () => {
      const delegated = (await fetch(INBOX_CHECK_URL).then(answer).catch(() => ({}))) as { available?: boolean };
      if (delegated.available === true) { if (live) setMailCheck("delegated"); return; }
      if (!holdsAdmin) return;
      const legacy = (await fetch("/api/mail/status").then(answer).catch(() => ({}))) as { configured?: boolean };
      if (live && legacy.configured === true) setMailCheck("legacy");
    })();
    return () => { live = false; };
  }, [checksInbox, holdsAdmin]);

  const pageOpen = usePageOpen();
  /** `visit`: the page was just opened, rather than something on it having asked for the list again. */
  const loadRfqs = useCallback(async (options?: { silent?: boolean; visit?: boolean }) => {
    const silent = options?.silent === true;
    if (!silent) setLoading(true);
    setError(null);
    try {
      if (!supabase) {
        if (!DEMO_MODE) throw new Error("Supabase is not configured.");
        setRfqs(sampleRfqs);
        setLoading(false);
        return;
      }
      // RFQs, linked quotes and inbound email pointers side by side. An answer already out of date when it lands is not used (readNewest).
      const begun = options?.visit ? await readNewest("rfqs", () => rfqsBegun(owner), pageOpen) : null;
      const read = begun ?? await readNewest("rfqs", () => Promise.all([
        fetchAll((from, to) => supabase!.from("rfqs").select("*").order("created_at", { ascending: false }).order("id").range(from, to)),
        everyRow((from, to) => supabase!.from("quotes").select("id, quote_ref, status, rfq_id, created_at").not("rfq_id", "is", null).order("created_at", { ascending: true }).order("id").range(from, to)),
        everyRow((from, to) => supabase!.from("inbound_emails").select("id, rfq_id, received_at").not("rfq_id", "is", null).order("id").range(from, to)),
      ]), pageOpen);
      if (read === SUPERSEDED) return; // the newer read fills the list and ends the loading state
      const [{ rows: data, truncated }, quoteRes, { data: inboundRows, error: inboundError }] = read;
      if (truncated) toast.warning(truncationNotice(data.length));
      if (quoteRes.error) throw quoteRes.error;
      const nextMailLinksFailed = Boolean(inboundError);
      const nextLinked = linkedQuotes(quoteRes.data ?? []);
      const nextRfqs = (data as Array<Record<string, unknown>>).map((rfq) => ({
        id: String(rfq.id),
        customer: String(rfq.customer || ""),
        email: String(rfq.email || ""),
        phone: String(rfq.phone || ""),
        description: String(rfq.description || ""),
        value: Number(rfq.estimated_value ?? 0),
        quantity: Number(rfq.quantity ?? 0),
        material: String(rfq.material || ""),
        status: String(rfq.status || "new") as RfqRow["status"],
        received: fmtDate(String(rfq.created_at)),
        receivedOn: calendarDate(rfq.created_at),
        notes: rfq.notes ? String(rfq.notes) : "",
      }));
      setMailLinksFailed(nextMailLinksFailed);
      setInboundByRfq(replyTargetByRfq(inboundRows ?? []));
      // Never holds the list up and never an error: without 125 (or if this read fails) there is simply nothing to show.
      void loadLinkedEmails().then((rows) => setEmailLinks(new Map((rows ?? []).filter((email) => email.rfqId).map((email) => [email.rfqId!, email]))));
      setLinked(nextLinked);
      setRfqs(nextRfqs);
      writeSalesCache(orgId, "rfqs", {
        rfqs: nextRfqs,
        linked: nextLinked,
        inboundByRfq: replyTargetByRfq(inboundRows ?? []),
        mailLinksFailed: nextMailLinksFailed,
      });
    } catch (err) {
      clearSalesCache(orgId);
      setError(friendlyError(err, "Couldn't load RFQs."));
      if (cachedRowsShown.current) {
        setRfqs(DEMO_MODE ? sampleRfqs : []);
        setLinked(new Map());
        setInboundByRfq(new Map());
      }
    }
    cachedRowsShown.current = false;
    setUpdating(false);
    setLoading(false);
  }, [orgId, owner, pageOpen]);

  useEffect(() => {
    const cached = supabase ? readSalesCache<CachedRfqSnapshot>(orgId, "rfqs") : null;
    if (cached) {
      setRfqs(cached.rfqs);
      setLinked(cached.linked);
      setInboundByRfq(cached.inboundByRfq);
      setMailLinksFailed(cached.mailLinksFailed);
      setLoading(false);
      cachedRowsShown.current = true;
      setUpdating(true);
      void loadRfqs({ silent: true, visit: true });
    } else {
      void loadRfqs({ visit: true });
    }
  }, [loadRfqs, orgId]);
  // The browser check (lib/inbox-auto-check.ts) stored new e-mails: show their RFQs.
  useEffect(() => {
    const reload = () => void loadRfqs();
    window.addEventListener(INBOX_NEW_EVENT, reload);
    return () => window.removeEventListener(INBOX_NEW_EVENT, reload);
  }, [loadRfqs]);

  const stageOf = useCallback((rfq: RfqRow) => rfqStage(rfq, linked.get(rfq.id)), [linked]);
  const matching = useMemo(() => rfqs.filter((rfq) => (listFilter ? stageOf(rfq) === "outstanding" && rfq.status === "clarification" : (stage === "all" || stageOf(rfq) === stage) && matchesStatusFilter(filters, stageOf(rfq), rfq.status))), [filters, listFilter, rfqs, stage, stageOf]);
  // The customer and received dates picked narrow the list only.
  const visible = useMemo(() => inLookup(matching, lookup, lookupOf), [lookup, matching]);
  const drawn = useMemo(() => (visible.length > limit ? visible.slice(0, limit) : visible), [limit, visible]);
  // The intake counts are of RFQs still outstanding: a quoted RFQ keeps its old intake status, which nothing updates. The same
  // figures as the dashboard (lib/rfq-stage rfqFigures).
  const figures = useMemo(() => rfqFigures(rfqs, linked), [rfqs, linked]);
  const shownFigures = useMemo(() => rfqFigures(inLookup(rfqs, lookup, lookupOf), linked), [linked, lookup, rfqs]);
  const count = (status: "new" | "clarification" | "ready") => (loading || error ? "\u2014" : String(figures[status]));

  async function saveRfq(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const organizationId = await getCurrentOrganizationId();
        const { error } = await supabase.from("rfqs").insert({
          organization_id: organizationId,
          customer: String(form.get("customer") || ""),
          email: String(form.get("email") || ""),
          phone: String(form.get("phone") || ""),
          description: String(form.get("description") || ""),
          quantity: Number(form.get("quantity") || 0),
          material: String(form.get("material") || ""),
          estimated_value: Number(form.get("value") || 0),
          status: String(form.get("status") || "new"),
          notes: String(form.get("notes") || ""),
        });
        if (error) throw error;
        listsChanged();
        toast.success("RFQ saved");
        formEl.reset();
        setCreating(false);
        await loadRfqs();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't save the RFQ. Try again."));
      }
    });
  }

  /** An RFQ was edited or moved, or the list turned out to be behind: read it again, with the cards left on screen meanwhile. */
  function rfqChanged() {
    listsChanged();
    void loadRfqs({ silent: true });
  }

  /** Reads new inbox messages into RFQs (Microsoft 365, admin only). Doesn't change the mailbox. */
  async function checkInbox() {
    setChecking(true);
    try {
      if (mailCheck === "delegated") {
        // The same endpoint and throttle as the browser check: a check a moment ago answers "recent" instead of reading again.
        const res = await fetch(INBOX_CHECK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        const reply = (await res.json().catch(() => null)) as (InboxCheckReply & { error?: string }) | null;
        if (!reply?.status) throw new Error(reply?.error || "Couldn't check the inbox.");
        if (reply.status === "checked") toast.success(reply.reason);
        else if (reply.status === "recent") toast.info(reply.reason);
        else toast.error(reply.reason);
        if (reply.new) await loadRfqs();
        return;
      }
      const res = await fetch("/api/mail/poll", { method: "POST" });
      const result = (await res.json().catch(() => ({}))) as { error?: string; read?: number; inserted?: number; duplicates?: number };
      if (!res.ok) throw new Error(result.error || "Couldn't check the inbox.");
      toast.success(`Inbox checked: ${result.read ?? 0} read, ${result.inserted ?? 0} new, ${result.duplicates ?? 0} already seen`);
      if (result.inserted) await loadRfqs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't check the inbox.");
    } finally {
      setChecking(false);
    }
  }

  function openMail(rfq: RfqRow, mode: "reply" | "forward") {
    setViewing(null);
    setMailTo("");
    setMailComment("");
    setMailing({ rfq, mode });
  }

  /** Replies to, or forwards, the e-mail this RFQ was made from, from the connected mailbox. */
  async function sendMailAction() {
    if (!mailing) return;
    const inboundEmailId = inboundByRfq.get(mailing.rfq.id);
    await run(async () => {
      try {
        const res = await fetch(`/api/mail/${mailing.mode}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(mailing.mode === "reply" ? { inboundEmailId, comment: mailComment } : { inboundEmailId, to: mailTo, comment: mailComment }),
        });
        const result = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(result.error || "Couldn't send the email.");
        toast.success(mailing.mode === "reply" ? "Reply sent" : "Forwarded");
        setMailing(null);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Couldn't send the email.");
      }
    });
  }

  /** Opens the user's email app with the text (we can't send email from here). Nothing is logged yet. */
  function openClarification() {
    if (!clarifying) return;
    if (!clarifying.email) {
      toast.error("This RFQ has no email address. Add one before sending.");
      return;
    }
    window.location.href = `mailto:${encodeURIComponent(clarifying.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    setMailOpened(true);
  }

  /** Clarify > Send from Tolra: the person clicked Send, so it goes as a reply on the RFQ's own e-mail thread (lib/rfq-clarification). */
  async function sendClarificationInApp() {
    const rfq = clarifying;
    const inboundEmailId = inAppEmail;
    const to = replyTo.to;
    if (!rfq || !inboundEmailId || !to) return;
    await run(async () => {
      try {
        const outcome = await sendRfqClarificationInApp({ fetch, db: supabase as unknown as Parameters<typeof sendRfqClarificationInApp>[0]["db"] }, { inboundEmailId, rfqId: rfq.id, body, outstanding: stageOf(rfq) === "outstanding", to, subject });
        listsChanged();
        setClarifying(null);
        if (outcome.moved) setRfqs((current) => current.map((row) => (row.id === rfq.id ? { ...row, status: "clarification" } : row)));
        (outcome.statusFailed ? toast.warning : toast.success)(inAppClarificationToast(outcome));
      } catch (err) {
        if (err instanceof ClarifyOutcomeUnknown) setSendUnknown(true);
        toast.error(err instanceof Error ? err.message : "Couldn't send the email.");
      }
    });
  }

  /** The person confirmed they sent it: log it in email history as sent manually. */
  async function confirmClarificationSent() {
    if (!clarifying) return;
    const rfq = clarifying;
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        // One call (migration 110): the e-mail is logged and an outstanding RFQ moves to Awaiting clarification together, or neither.
        const { status, moved } = await logRfqClarification(supabase, rfq.id, subject, body);
        listsChanged();
        setClarifying(null);
        if (moved) setRfqs((current) => current.map((row) => (row.id === rfq.id ? { ...row, status: status as RfqRow["status"] } : row)));
        toast.success(rfqClarificationToast(moved));
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't log the email. Try again."));
      }
    });
  }

  const actions = (
    <>
      <ColumnToggle tableKey={RFQ_DISPLAY_KEY} />
        {mailCheck ? <Button variant="outline" disabled={checking} onClick={() => void checkInbox()}><MailCheck className="size-4" /> {checking ? "Checking\u2026" : "Check inbox"}</Button> : null}
        <Dialog open={creating} onOpenChange={setCreating}>
          <DialogTrigger asChild><Button className="bg-brand text-brand-ink hover:bg-brand-hover"><Plus className="size-4" /> New RFQ</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create New RFQ</DialogTitle><DialogDescription>Enter what the customer needs and how far the request has got.</DialogDescription></DialogHeader>
            <form onSubmit={saveRfq} className="grid gap-3">
              <Input name="customer" placeholder="Customer" required />
              <div className="grid gap-3 md:grid-cols-2"><Input name="email" type="email" inputMode="email" autoComplete="email" placeholder="Email" /><Input name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="Phone" /></div>
              <Textarea name="description" placeholder="Description" required />
              <div className="grid gap-3 md:grid-cols-3"><Input name="quantity" type="number" inputMode="numeric" min="0" step="1" placeholder="Quantity" /><select name="material" className="h-9 rounded-lg border px-3 text-sm"><option value="">Choose material</option><option>Titanium Grade 5</option><option>Aluminium 6082</option><option>Stainless Steel 304</option><option>Stainless Steel 316</option><option>Mild Steel</option><option>Brass C360</option><option>Other</option></select><Input name="value" type="number" inputMode="decimal" min="0" step="0.01" placeholder="Value" /></div>
              <select name="status" className="h-9 rounded-lg border px-3 text-sm"><option value="new">New</option><option value="clarification">Clarification</option><option value="ready">Ready</option></select>
              <Textarea name="notes" placeholder="Notes" />
              <Button disabled={saving} className="bg-brand text-brand-ink hover:bg-brand-hover">{saving ? "Saving..." : "Save RFQ"}</Button>
            </form>
          </DialogContent>
        </Dialog>
    </>
  );
  const filterControls = (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
        <span className="text-[0.8125rem] font-semibold text-slate-600">Show</span>
        {(["outstanding", "quoted", "won", "lost", "all"] as const).map((value) => (
          <Button key={value} size="sm" variant={stage === value ? "default" : "outline"} aria-pressed={stage === value} className={stage === value ? "bg-brand text-brand-ink" : ""} onClick={() => setStage(value)}>
            {value === "all" ? "All" : `${STAGE_META[value].label} (${shownFigures[value]})`}
          </Button>
        ))}
      </div>
      {listFilter ? <ListFilterNotice label="RFQs awaiting clarification" onClear={clearListFilter} /> : null}
      <FilterBar activeValues={[...filters]} options={[{ label: "All", value: "all" }, { label: "New", value: "new" }, { label: "Clarification", value: "clarification" }, { label: "Ready", value: "ready" }]} onChange={setFilters} />
      <ListLookupBar who="Customer" dateLabel="Received date" all={rfqs} matching={matching} of={lookupOf} value={lookup} onChange={setLookup} />
      {mailLinksFailed && !error ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Couldn&apos;t check which RFQs came from an email, so Reply and Forward may be missing. <button onClick={() => void loadRfqs()} className="font-semibold underline">Retry</button></div> : null}
    </>
  );
  const dialogs = (
    <>
      <Dialog open={Boolean(viewing)} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent><DialogHeader><DialogTitle>{viewing?.customer}</DialogTitle><DialogDescription>Customer request details</DialogDescription></DialogHeader>{viewing ? <div className="space-y-3 text-sm"><p>{viewing.description}</p>{rfqSpec(viewing.quantity, viewing.material).quantity ? <p><strong>Quantity:</strong> {rfqSpec(viewing.quantity, viewing.material).quantity}</p> : null}{rfqSpec(viewing.quantity, viewing.material).material ? <p className="break-words"><strong>Material:</strong> {rfqSpec(viewing.quantity, viewing.material).material}</p> : null}<p><strong>Value:</strong> {gbp(viewing.value, 0)}</p><p><strong>Email:</strong> {viewing.email}</p><p><strong>Notes:</strong> {viewing.notes || "-"}</p><div className="flex flex-wrap gap-2"><RfqQuoteButton rfq={viewing} matches={customerMatches} label="Create Quote" /><Button variant="outline" onClick={() => openClarify(viewing)}>Clarify</Button>{canChange ? <Button variant="outline" onClick={() => { setEditingId(viewing.id); setViewing(null); }}>Edit</Button> : null}</div></div> : null}</DialogContent>
      </Dialog>
      <EditRfqDialog rfqId={editingId} fromEmail={editingId !== null && inboundByRfq.has(editingId)} onClose={() => setEditingId(null)} onSaved={() => { setEditingId(null); rfqChanged(); }} onStale={rfqChanged} />
      <EmailViewer emailId={viewEmail} onClose={() => setViewEmail(null)} />
      <Dialog open={Boolean(mailing)} onOpenChange={(open) => !open && setMailing(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{mailing?.mode === "forward" ? "Forward email" : "Reply to email"}</DialogTitle><DialogDescription>{mailing?.rfq.customer}{mailing?.mode === "reply" && mailing.rfq.email ? ` (${mailing.rfq.email})` : ""}. Sent from the connected Microsoft 365 mailbox.</DialogDescription></DialogHeader>
          <div className="grid gap-3">
            {mailing?.mode === "forward" ? <Input type="email" value={mailTo} onChange={(event) => setMailTo(event.target.value)} placeholder="Forward to" aria-label="Forward to" /> : null}
            <Textarea className="min-h-32" value={mailComment} onChange={(event) => setMailComment(event.target.value)} placeholder={mailing?.mode === "forward" ? "Note (optional)" : "Message"} aria-label="Message" />
            <Button disabled={saving || (mailing?.mode === "reply" ? !mailComment.trim() : !mailTo.trim())} onClick={() => void sendMailAction()}><Send className="size-4" /> {saving ? "Sending\u2026" : mailing?.mode === "forward" ? "Forward" : "Send reply"}</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(clarifying)} onOpenChange={(open) => !open && setClarifying(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Clarification Email</DialogTitle><DialogDescription>{clarifying?.customer}{clarifying?.email && !inAppEmail ? ` (${clarifying.email})` : ""}</DialogDescription></DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-2 md:grid-cols-3">
              {Object.entries(TEMPLATES).map(([name, template]) => (
                <Button key={name} variant="outline" onClick={() => { setSubject(template.subject); setBody(template.body(signOffName)); }}>{name}</Button>
              ))}
            </div>
            {inAppEmail ? <ClarifyTo state={replyTo} /> : null}
            <Input value={subject} maxLength={200} onChange={(event) => setSubject(event.target.value)} aria-label="Subject" />
            <Textarea className="min-h-44" value={body} onChange={(event) => setBody(event.target.value)} aria-label="Message" />
            {sendUnknown
              ? <p className="text-xs text-amber-700" data-testid="clarify-send-unknown">This may already have been sent. Check Sent Items in Outlook before sending it again or opening it in your email app.</p>
              : inAppEmail
              ? <p className="text-xs text-slate-500">Send goes as a reply on the customer&apos;s e-mail thread, to the addresses in To with the subject above, from the connected Microsoft 365 mailbox. Or open it in your email app and log it here.</p>
              : <p className="text-xs text-slate-500">This opens your email app with the message ready to send. Once you&apos;ve sent it, log it here.</p>}
            <div className="flex flex-wrap gap-2">
              {inAppEmail ? <Button data-testid="clarify-send-in-app" disabled={saving || sendUnknown || !body.trim() || !subject.trim() || !replyTo.to} onClick={() => void sendClarificationInApp()}><Send className="size-4" /> {saving ? "Sending…" : "Send"}</Button> : null}
              {sendUnknown ? null : <Button variant={mailOpened || inAppEmail ? "outline" : "default"} disabled={saving} onClick={openClarification}><Send className="size-4" /> Open in email app</Button>}
              {mailOpened ? <Button disabled={saving} onClick={() => void confirmClarificationSent()}>{saving ? "Saving\u2026" : "I\u2019ve sent it"}</Button> : null}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
  const cardFor = (rfq: RfqRow) => {
            // Once a quote exists the intake status (New, Ready...) no longer applies: show the Quoted icon, not the old status.
            const meta = statusMeta[showsStatusBadge(stageOf(rfq)) ? rfq.status : "quoted"] ?? unknownMeta(rfq.status);
            const Icon = meta.icon;
            return (
              <Card key={rfq.id} className="shadow-sm">
                <CardContent className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex gap-4">
                    <div className="flex size-11 items-center justify-center rounded-lg bg-slate-50"><Icon className="size-5 text-brand-accent" /></div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        {cardFields.filter((field) => field.group === "title").map((field) => {
                          if (field.key === "customer") return <h3 key={field.key} data-rfq-field="customer" className="font-semibold text-slate-950">{rfq.customer}</h3>;
                          if (field.key === "status") return showsStatusBadge(stageOf(rfq)) ? <Badge key={field.key} data-rfq-field="status" className={meta.badge}>{meta.label}</Badge> : null;
                          return <Badge key={field.key} data-rfq-field="stage" className={STAGE_META[stageOf(rfq)].badge}>{rfqStageLabel(stageOf(rfq), linked.get(rfq.id))}{linked.get(rfq.id) ? <> {"\u00b7"} <strong className="font-bold">{linked.get(rfq.id)!.ref}</strong></> : null}</Badge>;
                        })}
                      </div>
                      {!linked.get(rfq.id) ? <RfqCustomerMatch rfq={rfq} matches={customerMatches} /> : null}
                      {cardFields.filter((field) => field.group === "body").map((field) => <p key={field.key} data-rfq-field={field.key} className="mt-2 text-sm text-slate-600">{rfq.description}</p>)}
                      {cardFields.some((field) => field.group === "meta" && field.key !== "actions") ? (
                        <p className="mt-2 text-xs text-slate-500">
                          {cardFields.filter((field) => field.group === "meta" && field.key !== "actions").map((field, index) => (
                            <span key={field.key} data-rfq-field={field.key}>{index ? " \u00b7 " : ""}{field.key === "value" ? <>Value: <strong>{gbp(rfq.value, 0)}</strong></> : <>Received: {rfq.received}</>}</span>
                          ))}
                        </p>
                      ) : null}
                      {inboundByRfq.has(rfq.id) ? <div className="mt-3"><EmailAttachments emailId={inboundByRfq.get(rfq.id)!} quote={linked.get(rfq.id)} /></div> : null}
                      {emailLinks.get(rfq.id) ? <div className="mt-3"><EmailLinkPanel email={emailLinks.get(rfq.id)!} onViewEmail={setViewEmail} onLinked={() => { listsChanged(); void loadRfqs(); }} /></div> : null}
                    </div>
                  </div>
                  <div data-rfq-field="actions" className="flex flex-wrap gap-2">
                    {canChange && stageOf(rfq) === "outstanding" ? <MoveRfqSelect rfq={rfq} onMoved={(to) => { if (to) setRfqs((current) => current.map((row) => (row.id === rfq.id ? { ...row, status: to } : row))); rfqChanged(); }} /> : null}
                    <Button variant="outline" onClick={() => setViewing(rfq)}>View</Button>
                    {canChange ? <Button variant="outline" onClick={() => setEditingId(rfq.id)}>Edit</Button> : null}
                    {(holdsAdmin || (profile?.role === "office" && inboxFlow)) && inboundByRfq.has(rfq.id) ? <><Button variant="outline" onClick={() => openMail(rfq, "reply")}>Reply</Button><Button variant="outline" onClick={() => openMail(rfq, "forward")}>Forward</Button></> : null}
                    {rfq.status === "clarification" && stageOf(rfq) === "outstanding" ? <Button className="bg-amber-500 text-white hover:bg-amber-600" onClick={() => openClarify(rfq)}>Clarify</Button> : linked.get(rfq.id) ? <Button asChild variant="outline"><ReadyLink href={linked.get(rfq.id)!.id ? `/quotes?quote=${encodeURIComponent(linked.get(rfq.id)!.id!)}` : "/quotes"}>Open {linked.get(rfq.id)!.ref}</ReadyLink></Button> : <RfqQuoteButton rfq={rfq} matches={customerMatches} className="bg-brand text-brand-ink hover:bg-brand-hover" />}
                  </div>
                </CardContent>
              </Card>
            );
          };
  // `isVisible` stands for cardFields: it comes from the same choice of what to hide, but isn't a new value on every draw as cardFields can be.
  const cards = (
    <StillBehind covered={Boolean(viewing || editingId || viewEmail || clarifying || mailing || creating)} watch={[drawn, visible, linked, inboundByRfq, emailLinks, customerMatches, isVisible, updating, saving, canChange, holdsAdmin, profile?.role, inboxFlow]}>
      <RowsInParts rows={drawn}>{(part) => part.map(cardFor)}</RowsInParts>
      <ShowMoreRows many="RFQs" testId="rfqs-pagination" shown={drawn.length} total={visible.length} onShowMore={() => setLimit((n) => n + SALES_PAGE_SIZE)} onShowAll={() => setLimit(visible.length)} />
    </StillBehind>
  );

  return (
    <RoleGate allowed={["admin", "office"]}>
      <RfqRedesign
        actions={actions}
        filters={<ListUntilFresh updating={updating} className="grid min-w-0 gap-4">{filterControls}</ListUntilFresh>}
        dialogs={dialogs}
        cards={<div inert={updating} className="contents">{cards}</div>}
        tileValues={[count("new"), count("clarification"), count("ready")]}
        activeFilters={filters}
        filterBy={(value) => setFilters(new Set([value]))}
        loading={loading}
        error={error}
        retry={() => void loadRfqs()}
        hasRfqs={rfqs.length > 0}
        hasVisible={visible.length > 0}
        nothingMatches={lookupWords(lookup, "customer") ? `Nothing${lookupWords(lookup, "customer")} in what Show and Filters are set to. Choose All in both to look everywhere.` : undefined}
      />
    </RoleGate>
  );
}
