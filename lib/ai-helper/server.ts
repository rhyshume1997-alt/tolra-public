// BOUNDARY: reserve a company request before one provider call. Return only validated, settled suggestions.
// Keep company switches, request allowances, audit and cloud key isolation intact. Local requests never read a key.
import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { anthropicProvider } from "@/lib/ai-helper/anthropic";
import { tierAllowance } from "@/lib/ai-helper/allowance";
import { AI_HELPER_EFFORT, AI_HELPER_MODELS, AI_REQUEST_TIMEOUT_MS, type AiHelperFeature, MAX_OUTPUT_TOKENS, actualPence, estimatePence, localTimeoutMs } from "@/lib/ai-helper/limits";
import { mockProvider } from "@/lib/ai-helper/mock";
import { localProvider } from "@/lib/ai-helper/providers/local";
import { xaiProvider } from "@/lib/ai-helper/providers/xai";
import { SHARED_TOLRA_AI_ACTIVE } from "@/lib/ai-helper/shared-ai-deactivation";
import { type AiFailure, type AiHelperProvider, AiProviderError, type AiUsage } from "@/lib/ai-helper/provider";
import { decryptSecret } from "@/lib/integrations/crypto";
import { createSupabaseAdminClient } from "@/lib/server/supabase-admin";
import { TOLRA_AI_KEY_CONTEXT } from "@/lib/ai-helper/tolra-key-context";

// Anthropic remains the default. The mock is forbidden on Vercel and xAI retains its own model allow-list.
export function aiHelperProvider(env: Record<string, string | undefined> = process.env): AiHelperProvider | null {
  if (env.AI_HELPER_PROVIDER === "mock") return env.VERCEL_ENV ? null : mockProvider();
  if (env.AI_HELPER_PROVIDER === "xai") return xaiProvider();
  if (env.AI_HELPER_PROVIDER === "local") return localProvider(env);
  return anthropicProvider();
}

export type RunOutcome<T> =
  | { kind: "ok"; requestId: string; value: T }
  | { kind: "off" }
  | { kind: "cap"; requestId?: string }
  | { kind: "no_key"; requestId: string }
  | { kind: "failed"; failure: AiFailure; detail?: "auth" | "rate" | "key" | "tolra_key" | "tolra_auth" }
  | { kind: "unavailable" };

/** The person-facing line for every outcome but ok. Nothing was changed in any of them. */
export function outcomeMessage(outcome: Exclude<RunOutcome<unknown>, { kind: "ok" }>): { status: number; error: string; code: string } {
  switch (outcome.kind) {
    case "off": return { status: 404, error: "The AI helper is off for this company.", code: "off" };
    case "cap": return { status: 429, error: "This company's AI limit for the month has been reached, so nothing was sent to the AI. Try again next month or ask your admin for help.", code: "cap" };
    case "no_key": return { status: 409, error: "No AI key is set for this company. An admin can add the company's own key in the AI section.", code: "no_key" };
    case "failed":
      if (outcome.detail === "tolra_key" || outcome.detail === "tolra_auth") return { status: 503, error: "The Tolra AI account is not available right now. Ask Tolra to check it or carry on by hand. Nothing was changed.", code: "tolra_key_unavailable" };
      if (outcome.detail === "auth") return { status: 503, error: "The AI service refused this company's key. An admin can check it in the AI section. Nothing was changed.", code: "key_refused" };
      if (outcome.detail === "key") return { status: 503, error: "The company's AI key can't be read on this server. An admin can enter it again in the AI section. Nothing was changed.", code: "key_unreadable" };
      if (outcome.failure === "refused") return { status: 422, error: "The AI declined to read this. Nothing was changed: fill the quote in by hand.", code: "refused" };
      if (outcome.failure === "invalid") return { status: 502, error: "The AI's answer could not be used. Nothing was changed: try again or fill the quote in by hand.", code: "invalid" };
      return { status: 503, error: "The AI service is not answering right now. Nothing was changed: try again later or carry on by hand.", code: "model_down" };
    case "unavailable": return { status: 503, error: "The AI helper is not available right now. Nothing was changed.", code: "unavailable" };
  }
}

type RunInput<T> = {
  supabase: SupabaseClient;
  organizationId: string;
  feature: AiHelperFeature;
  system: string;
  data: string;
  schema: Record<string, unknown>;
  /** Turns the model's JSON into the suggestion (throws when it can't); `store` is what the database keeps. */
  validate: (json: unknown) => { value: T; store: Record<string, unknown> } | Promise<{ value: T; store: Record<string, unknown> }>;
  provider?: AiHelperProvider | null;
};

type AllowanceTierRead =
  | { status: "tier"; tier: string }
  | { status: "none" }
  | { status: "unavailable"; code: string };

function isMissingAllowanceColumn(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  const code = String(error?.code ?? "");
  if (code === "42703" || code === "PGRST204") return true;
  const text = String(error?.message ?? "");
  return /ai_allowance_tier/i.test(text) && /(does not exist|could not find|schema cache)/i.test(text);
}

/**
 * The company's allowance tier, or none when unset / before the column exists (42703 / PGRST204).
 * Any other database, permission, or transport failure returns "unavailable" so runAiHelper fails closed
 * and never falls open to bypass the monthly request allowance.
 */
async function companyAllowanceTier(supabase: SupabaseClient, organizationId: string): Promise<AllowanceTierRead> {
  if (typeof (supabase as { from?: unknown }).from !== "function") return { status: "none" };
  try {
    const { data, error } = await supabase.from("organizations").select("ai_allowance_tier").eq("id", organizationId).maybeSingle();
    if (error) {
      if (isMissingAllowanceColumn(error)) return { status: "none" };
      return { status: "unavailable", code: String(error.code ?? "error") };
    }
    const tier = (data as { ai_allowance_tier?: unknown } | null)?.ai_allowance_tier;
    return typeof tier === "string" && tierAllowance(tier) !== null
      ? { status: "tier", tier }
      : { status: "none" };
  } catch {
    return { status: "unavailable", code: "exception" };
  }
}

const digest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The caller's session reserves before one model call. Only the key read (cloud) and settlement use the
 * service role. Show a suggestion only after validation and successful settlement, including its audit row.
 */
export async function runAiHelper<T>(input: RunInput<T>): Promise<RunOutcome<T>> {
  const provider = input.provider === undefined ? aiHelperProvider() : input.provider;
  const local = provider?.id === "local";
  const timeoutMs = local ? localTimeoutMs(process.env.LOCAL_LLM_TIMEOUT_MS) : AI_REQUEST_TIMEOUT_MS;
  const model = AI_HELPER_MODELS[input.feature];
  const maxOutputTokens = MAX_OUTPUT_TOKENS[input.feature];
  // Every byte sent counts (E9 Q4): the system prompt, the data and the JSON schema the answer must follow.
  const estimate = estimatePence(model, Buffer.byteLength(input.system + input.data + JSON.stringify(input.schema), "utf8"), maxOutputTokens, provider?.id);
  // Without the service role nothing could be settled: refuse before anything is reserved.
  const service = createSupabaseAdminClient();
  if (!service) {
    console.error("[ai-helper] service role not configured");
    return { kind: "unavailable" };
  }
  // C4: no shared Tolra key. The company's mode is read first (ai_helper_status, the caller's own read that the routes already make; no new
  // SQL). A company in shared mode is refused here: nothing is reserved, no key is read, no provider is called. An unreadable status refuses too.
  if (!SHARED_TOLRA_AI_ACTIVE) {
    const { data: mode, error: modeError } = await input.supabase.rpc("ai_helper_status");
    if (modeError) {
      console.error("[ai-helper] mode read refused", modeError.code ?? "error");
      return { kind: "unavailable" };
    }
    if ((mode as { tolra_enabled?: boolean } | null)?.tolra_enabled === true) return { kind: "unavailable" };
  }
  const reserveArgs = { p_estimate_pence: estimate, p_input_digest: digest(input.data), p_input_bytes: Buffer.byteLength(input.data, "utf8") };
  const featureArgs = { p_feature: input.feature, ...reserveArgs };
  let reservation;
  if (local) {
    // The keyless RPC checks the monthly allowance itself. Cloud RPCs require a key and a positive estimate.
    reservation = await input.supabase.rpc("ai_helper_reserve_local", featureArgs);
  } else {
    const tierRead = await companyAllowanceTier(input.supabase, input.organizationId);
    if (tierRead.status === "unavailable") {
      console.error("[ai-helper] allowance tier read refused", tierRead.code);
      return { kind: "unavailable" };
    }
    reservation = tierRead.status === "tier"
      ? await input.supabase.rpc("ai_helper_reserve_allowance", featureArgs)
      : input.feature === "assistant"
        ? await input.supabase.rpc("ai_helper_reserve_assistant", reserveArgs)
        : await input.supabase.rpc("ai_helper_reserve", featureArgs);
  }
  const { data: reserved, error } = reservation;
  if (error) {
    if (error.hint === "ai_helper_off") return { kind: "off" };
    console.error("[ai-helper] reserve refused", error.code ?? "error");
    return { kind: "unavailable" };
  }
  const answer = reserved as { ok?: boolean; reason?: string; request_id?: string; key_source?: "own" | "tolra" } | null;
  // The allowance reserver refuses without writing a request row, so there is no request id: show the same monthly-limit message.
  if (answer?.ok === false && answer.reason === "allowance") return { kind: "cap" };
  if (!answer?.request_id) return { kind: "unavailable" };
  const requestId = answer.request_id;
  if (!answer.ok) {
    if (answer.reason === "cap") return { kind: "cap", requestId };
    return local ? { kind: "unavailable" } : { kind: "no_key", requestId };
  }

  // costPence: the actual cost from the provider's usage, unless given (the full reservation for an attempt that may have been billed).
  const settle = async (status: "suggested" | "failed", failure: AiFailure | null, usage: AiUsage, usedModel: string | null, output: Record<string, unknown> | null, costPence?: number) => {
    const { error: settleError } = await service.rpc("ai_helper_settle", {
      p_request: requestId, p_status: status, p_failure: failure, p_cost_pence: costPence ?? actualPence(model, usage, provider?.id),
      // The audit column accepts only [a-z0-9.-], excluding Ollama tags such as qwen3.5:4b.
      p_model: local && usedModel ? "local" : usedModel, p_output: output,
    });
    if (settleError) console.error("[ai-helper] settle refused", settleError.code ?? "error");
    return !settleError;
  };
  const none = { inputTokens: 0, outputTokens: 0 };
  // C4 backstop for the race (mode switched on between the read above and the reservation): settle at 0 and read no key.
  if (answer.key_source === "tolra" && (local || !SHARED_TOLRA_AI_ACTIVE)) {
    await settle("failed", "unavailable", none, null, null, 0);
    return { kind: "unavailable" };
  }

  let apiKey: string;
  try {
    if (local) {
      apiKey = "";
    } else if (answer.key_source === "tolra") {
      // Service-only RPC checks the reserved request, its company and its recorded
      // source again. No key is read before the caller's atomic cap reservation.
      const { data: encrypted, error: keyError } = await service.rpc("ai_helper_tolra_key", { p_request: requestId, p_org: input.organizationId });
      if (keyError) throw keyError;
      apiKey = decryptSecret(typeof encrypted === "string" ? encrypted : "", TOLRA_AI_KEY_CONTEXT);
    } else {
      const { data: secret, error: secretError } = await service.from("ai_helper_secrets").select("api_key_enc").eq("organization_id", input.organizationId).maybeSingle();
      if (secretError) throw secretError;
      apiKey = decryptSecret(String((secret as { api_key_enc?: unknown } | null)?.api_key_enc ?? ""), { organizationId: input.organizationId, provider: "anthropic", purpose: "api_key" });
    }
  } catch {
    await settle("failed", "unavailable", none, null, null);
    return { kind: "failed", failure: "unavailable", detail: answer.key_source === "tolra" ? "tolra_key" : "key" };
  }
  if (!provider) {
    await settle("failed", "unavailable", none, null, null);
    return { kind: "failed", failure: "unavailable" };
  }

  let completion;
  try {
    completion = await provider.complete({ model, system: input.system, data: input.data, schema: input.schema, maxOutputTokens, effort: AI_HELPER_EFFORT[input.feature], timeoutMs, apiKey });
  } catch (err) {
    const failure: AiFailure = err instanceof AiProviderError ? err.kind : "unavailable";
    const usage = err instanceof AiProviderError ? err.usage : none;
    console.error("[ai-helper] model call failed", failure, err instanceof AiProviderError ? err.detail ?? "" : "");
    // E9 Q4: given back only when the provider certainly did no work (it rejected the request, or answered and told us its usage:
    // refused / invalid). Anything else (timeout, 5xx, connection, unknown) may have been billed: settled at the full reservation.
    const certain = err instanceof AiProviderError && (err.rejectedBeforeWork || err.kind !== "unavailable");
    await settle("failed", failure, usage, model, null, certain ? undefined : estimate);
    return { kind: "failed", failure, detail: err instanceof AiProviderError ? (answer.key_source === "tolra" && err.detail === "auth" ? "tolra_auth" : err.detail) : undefined };
  }

  let checked;
  try {
    checked = await input.validate(completion.json);
  } catch {
    await settle("failed", "invalid", completion.usage, model, null);
    return { kind: "failed", failure: "invalid" };
  }
  if (!(await settle("suggested", null, completion.usage, model, checked.store))) return { kind: "unavailable" };
  return { kind: "ok", requestId, value: checked.value };
}
