# 3. Security — real code (no summaries)

Final SHA 684f72ed8fa5945a4fcd6fddd3f202b09d5e4dad. Excerpts are copied from the tree at that SHA.

### Company isolation, carry route (auth, same-origin, role, switch, org-scoped) — `app/api/mail/attachments/carry/route.ts` lines 1-45
```
import { NextResponse } from "next/server";
import { z } from "zod";

import { ATTACHMENT_ROLES, attachmentAccess, attachmentFailure, carryRfqDocumentsToQuote } from "@/lib/rfq-intake/attachments-server";
import { clientIp, forbiddenOrigin, isErrorResponse, jsonError, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const schema = z.object({ quoteRef: z.string().trim().min(1).max(40) }).strict();

/**
 * POST Carry the RFQ's documents onto its quote: the files the customer's RFQ e-mail came with become the quote's files (once; files already
 * there are skipped), so the drawing follows RFQ, quote and job without being attached again. As the signed-in admin or office person, switch on.
 * Microsoft is only read. Audited. Never sends anything.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile(ATTACHMENT_ROLES);
  if (isErrorResponse(auth)) return auth;
  const ctx = await attachmentAccess(auth);
  if (isErrorResponse(ctx)) return ctx;
  const json = await readJson(request, 2 * 1024);
  if (!json.ok) return json.response;
  const parsed = schema.safeParse(json.data);
  if (!parsed.success) return jsonError("Invalid request", 400);
  try {
    const result = await carryRfqDocumentsToQuote(ctx, parsed.data.quoteRef);
    if (result.attached.length) {
      const { error } = await ctx.auth.supabase.rpc("write_audit", {
        p_action: "UPLOAD_ATTACHMENT", p_entity_table: "quote_attachments", p_entity_id: parsed.data.quoteRef, p_old: null,
        p_new: { files: result.attached.length, carried_from_rfq: true }, p_metadata: { source: "inbound_email" },
        p_ip: clientIp(request), p_user_agent: request.headers.get("user-agent")?.slice(0, 256) ?? null,
      });
      if (error) console.error("[mail/attachments/carry] audit failed", error.code);
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return attachmentFailure("mail/attachments/carry", err);
  }
}
```

### Company isolation, Goods in guard (admin/office + section + switch + org) — `supabase/proposals/p191_goods_in.sql` lines 202-226
```
CREATE OR REPLACE FUNCTION public.goods_in_caller()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) OR NOT public.section_allowed('purchase-orders')
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'goods-in:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Goods in is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.goods_in_caller() FROM PUBLIC, anon, authenticated;

```

### Company isolation, receipt RPC org-scoped reads/writes — `supabase/proposals/p191_goods_in.sql` lines 276-305
```
    RAISE EXCEPTION 'A request id is needed' USING ERRCODE = '22023', HINT = 'request_reused';
  END IF;
  SELECT * INTO v_po FROM public.purchase_orders p WHERE p.id = p_po AND p.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found' USING ERRCODE = 'P0002';
  END IF;
  -- The same request again (a double click or a retry): the GRN it made, nothing new.
  SELECT * INTO v_existing FROM public.goods_receipts g WHERE g.organization_id = v_org AND g.request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.purchase_order_id IS DISTINCT FROM p_po THEN
      RAISE EXCEPTION 'That request id was used for another purchase order' USING ERRCODE = '22023', HINT = 'request_reused';
    END IF;
    RETURN jsonb_build_object('goods_receipt_id', v_existing.id, 'grn_no', v_existing.grn_no, 'po_status', v_existing.po_status_after, 'repeat', TRUE);
  END IF;
  IF coalesce(v_po.status, 'draft') NOT IN ('issued', 'sent', 'confirmed', 'partial_received') THEN
    RAISE EXCEPTION 'Only an issued purchase order that is not yet fully received can be booked in' USING ERRCODE = '55000', HINT = 'not_receivable';
  END IF;
  IF v_on > v_today OR v_on < v_today - 366 THEN
    RAISE EXCEPTION 'The received date must be today or within the last year' USING ERRCODE = '22023', HINT = 'bad_date';
  END IF;
  IF v_ref IS NOT NULL AND char_length(v_ref) > 100 THEN
    RAISE EXCEPTION 'The delivery note number is too long' USING ERRCODE = '22023', HINT = 'bad_ref';
  END IF;
  IF p_dn_attachment IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.document_attachments a
                                                  WHERE a.id = p_dn_attachment AND a.organization_id = v_org AND a.purchase_order_id = p_po) THEN
    RAISE EXCEPTION 'The delivery note file must be one of this purchase order''s files' USING ERRCODE = '22023', HINT = 'bad_attachment';
  END IF;
  IF p_inbound_email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_inbound_email AND e.organization_id = v_org) THEN
    RAISE EXCEPTION 'Unknown email' USING ERRCODE = '22023', HINT = 'bad_email';
  END IF;
```

### RLS on goods tables — `supabase/proposals/p191_goods_in.sql` lines 108-115
```
GRANT SELECT ON public.goods_receipt_lines TO authenticated;
DROP POLICY IF EXISTS "goods_receipts rbac select" ON public.goods_receipts;
CREATE POLICY "goods_receipts rbac select" ON public.goods_receipts FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));
DROP POLICY IF EXISTS "goods_receipt_lines rbac select" ON public.goods_receipt_lines;
CREATE POLICY "goods_receipt_lines rbac select" ON public.goods_receipt_lines FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));

```

### Recipient policy / no other recipient on scratch — `lib/email/recipient-policy.ts` lines 1-24
```
// BOUNDARY: lib/email/recipient-policy.ts. Input: recipient addresses and the environment. Output: whether this deployment may write to them.
// EMAIL_RECIPIENT_DOMAINS (comma separated: "example.com" or "@example.com" allows a domain, "a@example.com" exactly one address). When it
// is set to anything, or the deployment is a Vercel preview, ONLY those recipients are reachable, whatever the deployment type: an empty list on
// a preview refuses everyone. Production leaves it unset and is unchanged. Enforced in checkInput AND inside every provider's send, so a path that
// forgot the check still cannot reach anyone else. Must not change: no recipient outside the list on a restricted deployment.
export function onRecipientAllowlist(address: string, list: string | undefined): boolean {
  const entries = (list || "").split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  const normal = address.trim().toLowerCase();
  const domain = normal.split("@")[1] ?? "";
  return entries.some((entry) => (entry.includes("@") && !entry.startsWith("@") ? entry === normal : entry.replace(/^@/, "") === domain));
}

/** True when this deployment restricts who it writes to (a preview, or EMAIL_RECIPIENT_DOMAINS has any entry). */
export function recipientsRestricted(env: Record<string, string | undefined>): boolean {
  return env.VERCEL_ENV === "preview" || (env.EMAIL_RECIPIENT_DOMAINS ?? "").split(",").some((entry) => entry.trim() !== "");
}

/** The addresses this deployment must not write to (empty when unrestricted or all allowed). */
export function refusedRecipients(addresses: string[], env: Record<string, string | undefined>): string[] {
  if (!recipientsRestricted(env)) return [];
  return addresses.filter((address) => !onRecipientAllowlist(address, env.EMAIL_RECIPIENT_DOMAINS));
}
```

### Sender isolation + no fallback — grep of resendAllowed / provider selection
```
lib/email/send-company-email.ts:1:import { onRecipientAllowlist, refusedRecipients } from "@/lib/email/recipient-policy";
lib/email/send-company-email.ts:23: * email_history for Approvals (mode 'drafted'). EMAIL_PROVIDER=mock (tests and local runs only) sends nothing and is refused on any
lib/email/send-company-email.ts:39:  /** A person pressed Send: with no authorised provider, refuse (nothing saved) instead of saving a draft. */
lib/email/send-company-email.ts:40:  refuseWithoutProvider?: boolean;
lib/email/send-company-email.ts:57:  | { ok: false; error: string; uncertain?: boolean; code: "no_provider" | "recipient_refused" | "provider_error" | "rate_limited" | "invalid" };
lib/email/send-company-email.ts:69:   * resendAllowedFor: the deployment names the company in EMAIL_RESEND_ORG_IDS and Resend has EMAIL_FROM's domain verified). Otherwise the e-mail is
lib/email/send-company-email.ts:72:  resendAllowed?: (organizationId: string) => Promise<boolean>;
lib/email/send-company-email.ts:73:  /** The kind being sent (sendCompanyEmail fills it in). A company-to-customer kind never uses Resend unless `resendAllowed` is also given. */
lib/email/send-company-email.ts:79: * selectProvider uses it only when the caller passes resendAllowed (lib/email/provider-status resendAllowedFor); without it the e-mail
lib/email/send-company-email.ts:93:/** All attachments together (Microsoft 365 takes at most 3 MB: lib/email/providers/microsoft.ts refuses more). */
lib/email/send-company-email.ts:97:export const MOCK_REFUSED_MESSAGE = "EMAIL_PROVIDER=mock is for tests only and is refused on a deployment. Remove it to send.";
lib/email/send-company-email.ts:98:/** Sent (or being sent) by one company in the last hour: above this, refused as rate limited. */
lib/email/send-company-email.ts:108:/** A recipient as sent: trimmed, lower case; null when it isn't one plain address (any line break or space inside refuses it). */
lib/email/send-company-email.ts:129:/** The provider for this company, null (no provider: the e-mail becomes a draft), or "refused" (EMAIL_PROVIDER=mock on a deployment). */
lib/email/send-company-email.ts:130:export async function selectProvider(organizationId: string, deps: CompanyEmailDeps = {}): Promise<EmailProvider | null | "refused"> {
lib/email/send-company-email.ts:132:  if (env.EMAIL_PROVIDER === "mock") return env.VERCEL_ENV ? "refused" : (deps.providers?.mock ?? mockProvider)();
lib/email/send-company-email.ts:136:  // (resendAllowed -> EMAIL_RESEND_ORG_IDS names the company). A caller that forgot it gets no provider, never the platform's address.
lib/email/send-company-email.ts:137:  if (!deps.resendAllowed || !(await deps.resendAllowed(organizationId).catch(() => false))) return null;
lib/email/send-company-email.ts:156: * calls this; it goes through selectProvider, which applies EMAIL_RESEND_ORG_IDS.
lib/email/send-company-email.ts:162:type Checked = { email: OutgoingEmail } | { error: string; code: "invalid" | "recipient_refused" };
lib/email/send-company-email.ts:175:  // A restricted deployment (a preview, or EMAIL_RECIPIENT_DOMAINS set) never writes to anyone outside the allowlist; an empty list on a preview refuses everyone.
lib/email/send-company-email.ts:176:  if (refusedRecipients([...toList, ...ccList], env).length) return { error: "This test site only sends to allowlisted addresses.", code: "recipient_refused" };
lib/email/send-company-email.ts:230:  let selected: EmailProvider | null | "refused";
lib/email/send-company-email.ts:236:  if (selected === "refused") return { ok: false, error: MOCK_REFUSED_MESSAGE, code: "no_provider" };
lib/email/send-company-email.ts:237:  if (selected === null && input.refuseWithoutProvider && !needsApproval) return { ok: false, error: NO_SENDING_SET_UP_MESSAGE, code: "no_provider" };
lib/email/send-company-email.ts:301:  return { ok: false, error: "The e-mail service refused this e-mail. Check the addresses and try again.", code: "provider_error" };
lib/email/provider-status.ts:14: *   - EMAIL_PROVIDER=mock (tests and local runs; refused on any Vercel deployment) -> "mock";
lib/email/provider-status.ts:16: *     refuses to send and the send box says so; it never falls back to another provider);
lib/email/provider-status.ts:17: *   - else Resend, ONLY for a company the deployment's operator has named in EMAIL_RESEND_ORG_IDS (organisation ids, comma separated; `*`
lib/email/provider-status.ts:71: * Whether the deployment's operator allows Resend for this company: EMAIL_RESEND_ORG_IDS, a comma (or space) separated list of
lib/email/provider-status.ts:77:  const listed = (env.EMAIL_RESEND_ORG_IDS ?? "").split(/[\s,]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
lib/email/provider-status.ts:82:export async function resendAllowedFor(organizationId: string, deps: ProviderStatusDeps = {}): Promise<boolean> {
lib/email/provider-status.ts:106:  if (await resendAllowedFor(organizationId, deps)) return { connected: true, provider: "resend", setupNeeded: false };
app/api/email/approve/route.ts:5:import { resendAllowedFor } from "@/lib/email/provider-status";
app/api/email/approve/route.ts:20:  const resendAllowed = (org: string) => resendAllowedFor(org);
app/api/email/approve/route.ts:22:    db: auth.supabase, // Resend only for a company the deployment names in EMAIL_RESEND_ORG_IDS (and a verified sender domain), for the automatic choice and the admin's alike.
app/api/email/approve/route.ts:23:    provider: (org) => selectProvider(org, { resendAllowed: (o) => resendAllowed(o) }), resend: async (org) => (await resendAllowed(org)) ? resendFromEnv(process.env) : null, send: (mail, provider) => sendCompanyEmail(mail, { db: auth.supabase, provider }),
app/api/chase/approve/route.ts:7:import { resendAllowedFor } from "@/lib/email/provider-status";
app/api/chase/approve/route.ts:13: * Office and admin of the company only (requireProfile: an admin also needs the second step when required); a support session is refused.
app/api/chase/approve/route.ts:46:      // Resend only for a company the deployment names in EMAIL_RESEND_ORG_IDS (and a verified sender domain), for the automatic choice and the admin's alike.
```

### Microsoft token handling
```
lib/integrations/app-credentials.ts:5:import { IntegrationCryptoError, decryptSecret, encryptionKey } from "@/lib/integrations/crypto";
lib/integrations/app-credentials.ts:9:// public.integration_app_credentials (the secret encrypted with INTEGRATIONS_ENCRYPTION_KEY; the table has no API grant). Each company
lib/integrations/app-credentials.ts:129:        const clientSecret = decryptSecret(stored.row.client_secret_enc, appSecretContext(provider), deps.key ?? encryptionKey(env));
lib/integrations/tokens.ts:3:// (invalid_grant) marks the connection needs_reconnect, which pauses sending until an admin connects again. Tokens are decrypted only in
lib/integrations/tokens.ts:8:import { IntegrationCryptoError, KEY_VERSION, decryptSecret, encryptSecret } from "@/lib/integrations/crypto";
lib/integrations/tokens.ts:54:        return decryptSecret(lease.access_token_enc, ctx("access"), deps.key);
lib/integrations/tokens.ts:56:      const refreshToken = decryptSecret(lease.refresh_token_enc, ctx("refresh"), deps.key);
lib/integrations/microsoft/inbox.ts:20:// ISOLATION: one company at a time. Its token comes from its own connection (decrypted only under its own context), every message read
lib/integrations/microsoft/client.ts:14:// needs_reconnect. Tokens are decrypted only in memory here and never logged. Each company's token is decrypted only under that company's
lib/integrations/microsoft/token-source.ts:16:export async function getDelegatedAccessToken(organizationId: string, options: { forSending?: boolean } = {}): Promise<string | null> {
lib/integrations/microsoft/connect.ts:5:import { KEY_VERSION, decryptSecret, encryptSecret } from "@/lib/integrations/crypto";
lib/integrations/microsoft/connect.ts:37:  const verifier = decryptSecret(consumed.verifier_enc, ctx(org, "pkce"), ready.key);
lib/integrations/invite.ts:8:import { decryptSecret, encryptSecret } from "@/lib/integrations/crypto";
lib/integrations/invite.ts:104: * statement), so it is bound to its own state instead: a ciphertext copied to another state row does not decrypt.
lib/integrations/invite.ts:217:  const verifier = decryptSecret(consumed.verifier_enc, inviteVerifierContext(stateHash), ready.key);
lib/integrations/xero/picker.ts:5:import { decryptSecret, encryptSecret } from "@/lib/integrations/crypto";
lib/integrations/xero/picker.ts:9:// sealed with AES-256-GCM under INTEGRATIONS_ENCRYPTION_KEY, bound to the company by the cipher's additional data (crypto.ts "picker").
lib/integrations/xero/picker.ts:49:    payload = JSON.parse(decryptSecret(cookie.slice(dot + 1), { organizationId: org, provider: "xero", purpose: "picker" }, key)) as PickerPayload;
lib/integrations/xero/oauth.ts:9:// development) and INTEGRATIONS_ENCRYPTION_KEY (lib/integrations/crypto.ts). Rhys sets them in Vercel; nothing here invents a value.
lib/integrations/app-test.ts:6:import { decryptSecret, encryptSecret } from "@/lib/integrations/crypto";
lib/integrations/app-test.ts:29:  // The encrypted verifier is bound to the state's own nonce, so a ciphertext copied into another state does not decrypt.
lib/integrations/app-test.ts:62:    verifier = decryptSecret(payload.v, pkceContext(payload.n, payload.p), ready.key);
lib/integrations/signed-state.ts:12:// The state is `<base64url JSON>.<base64url HMAC-SHA256>`, signed with a key derived from INTEGRATIONS_ENCRYPTION_KEY. It carries its
lib/integrations/crypto.ts:6:// key held only in INTEGRATIONS_ENCRYPTION_KEY (base64; Rhys sets it in Vercel, a different value in Preview and Production). The stored
lib/integrations/crypto.ts:9:// row, or from the refresh slot to the access slot, does not decrypt. Errors never carry the key, the plaintext or the ciphertext.
```

### Human approval before any external send — send routes and their auth/approval guards
```
app/api/email/approve/route.ts:6:import { forbiddenOrigin, isErrorResponse, jsonError, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";
app/api/email/approve/route.ts:13:  const auth = await requireProfile(["admin", "office"]);
app/api/email/approve/route.ts:23:    provider: (org) => selectProvider(org, { resendAllowed: (o) => resendAllowed(o) }), resend: async (org) => (await resendAllowed(org)) ? resendFromEnv(process.env) : null, send: (mail, provider) => sendCompanyEmail(mail, { db: auth.supabase, provider }),
app/api/chase/approve/route.ts:8:import { forbiddenOrigin, isErrorResponse, jsonError, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";
app/api/chase/approve/route.ts:13: * Office and admin of the company only (requireProfile: an admin also needs the second step when required); a support session is refused.
app/api/chase/approve/route.ts:27:  const auth = await requireProfile([...EMAIL_SEND_ROLES]);
app/api/chase/approve/route.ts:48:      send: (input, provider) => sendCompanyEmail(input, { db: supabase, ...(provider ? { provider: provider as never } : {}) }),
```

### AI cannot set prices or record money — bill suggestion reads names only
```
/**
 * Suggestions for a new supplier bill from the e-mail it came from: which of the company's purchase orders the e-mail names, and the supplier's
 * invoice number if the subject or attachment name states one. Suggest only: the person checks them against the invoice. Amounts are never read
 * (no extraction): they stay blank. Pure.
 */
export type PoRefChoice = { id: string; ref: string };
export type BillSuggestion = { poId: string | null; supplierRef: string | null };

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function suggestBillFromEmail(email: { subject: string; bodyText: string; attachmentNames: readonly string[] }, pos: readonly PoRefChoice[]): BillSuggestion {
  const text = norm(`${email.subject} ${email.bodyText}`);
  const hits = pos.filter((p) => p.ref.trim().length >= 4 && text.includes(norm(p.ref)));
  const poId = hits.length === 1 ? hits[0].id : null; // two different POs named: no guess
  const fromSubject = /\b(?:invoice|inv)\b\s*(?:no\.?|number|#|ref\.?|:)?\s*([A-Z0-9][A-Z0-9\-\/]{2,29})/i.exec(email.subject);
  let supplierRef = fromSubject && /\d/.test(fromSubject[1]) ? fromSubject[1] : null;
  if (!supplierRef) {
    const stems = email.attachmentNames.map((n) => n.replace(/\.[^.]+$/, "")).filter((n) => /^[A-Za-z0-9][A-Za-z0-9\-\/]{3,29}$/.test(n) && /\d/.test(n));
    if (stems.length === 1) supplierRef = stems[0];
  }
  return { poId, supplierRef };
}
```

### Bill approval never pays/posts/sends (p193)
```
27:--   stored with the flags at that moment ("Approve anyway"). Admin and office approve (Rhys: "Office too"); workshop never does.
33:--   public.supplier_bills_guard(), public.supplier_bill_lines_guard()     trigger functions: forward-only status, lines never change.
41:--   only as a person entered it. The audit rows carry ids, states and flags, never amounts or refs.
204:  -- The email went (inbound_email_id emptied by ON DELETE SET NULL): its Graph attachment id goes with it, so an attachment id is never
228:  RAISE EXCEPTION 'A supplier bill only moves forward (entered, approved or rejected, void) and is never edited.' USING ERRCODE = '42501', HINT = 'append_only';
246:  RAISE EXCEPTION 'Supplier bill lines are never changed; void the bill and enter it again.' USING ERRCODE = '42501', HINT = 'append_only';
467:  -- left out). Otherwise "billed" goes below zero and a later bill for goods never received would pass the match.
524:    -- The same press again: the same kind, ref, figures and PO or credited bill (a changed form is a new press with a new id, never this bill).
865:-- cancelled purchase order (where goods can no longer be booked in) an over-billed bill and its credit note could never be voided.
868:-- still refused with credit_needed; for every normal bill+credit pair (credit qty <= bill qty per line), voiding both never increases net billed.
```
