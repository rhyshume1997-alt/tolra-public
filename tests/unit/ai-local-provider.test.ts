// Boundary: synthetic server env, provider responses and caller RPCs only. Verify key isolation, zero cost and validated settlement.
// Never contact a real model or use production credentials.
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AI_HELPER_MODELS, type AiHelperFeature, actualPence, estimatePence } from "@/lib/ai-helper/limits";
import type { AiCompletionRequest } from "@/lib/ai-helper/provider";
import { aiHelperProvider, runAiHelper } from "@/lib/ai-helper/server";

vi.mock("server-only", () => ({}));
const service = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => service }));

const fetchStub = vi.fn<typeof fetch>();
const request: AiCompletionRequest = {
  model: AI_HELPER_MODELS.roundup, system: "Summarise", data: '{"count":2}',
  schema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
  maxOutputTokens: 2000, effort: "low", timeoutMs: 90000, apiKey: "sk-ant-must-never-leave",
};
const answer = { summary: "Two items" };
function response(usage: Record<string, number> = {}, finish = "stop", content = JSON.stringify(answer)) {
  return Response.json({ ...usage, done: true, done_reason: finish, message: { content } });
}

beforeEach(() => {
  vi.stubEnv("AI_HELPER_PROVIDER", "local");
  for (const name of ["LOCAL_LLM_BASE_URL", "LOCAL_LLM_NUM_CTX", "LOCAL_LLM_MODEL", "LOCAL_LLM_RFQ_MODEL", "LOCAL_LLM_TIMEOUT_MS"]) vi.stubEnv(name, undefined);
  vi.stubGlobal("fetch", fetchStub.mockReset().mockImplementation(async () => response()));
  service.rpc.mockReset().mockResolvedValue({ error: null });
  service.from.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("local chat completions", () => {
  it("is opt-in, sends one schema-bound request to Ollama without credentials and accepts missing usage", async () => {
    expect(aiHelperProvider({})?.id).toBe("anthropic");
    expect(aiHelperProvider({ AI_HELPER_PROVIDER: "anthropic" })?.id).toBe("anthropic");
    const provider = aiHelperProvider()!;
    expect(provider.id).toBe("local");
    expect(await provider.complete(request)).toEqual({
      json: answer, usage: { inputTokens: 0, outputTokens: 0 }, model: "qwen3.5:4b",
    });
    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [url, init] = fetchStub.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:11434/api/chat");
    expect(init).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    expect(JSON.stringify(init)).not.toContain(request.apiKey);
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "qwen3.5:4b", stream: false, think: false, options: { num_ctx: 16384, num_predict: 2000, temperature: 0 },
      messages: [{ role: "system", content: request.system }, { role: "user", content: request.data }],
      format: request.schema,
    });
  });

  it.each([
    [{ prompt_eval_count: 12 }, { inputTokens: 12, outputTokens: 0 }],
    [{ eval_count: 4 }, { inputTokens: 0, outputTokens: 4 }],
  ])("keeps partial usage %j", async (usage, expected) => {
    fetchStub.mockResolvedValueOnce(response(usage));
    expect((await aiHelperProvider()!.complete(request)).usage).toEqual(expected);
  });

  it.each(["", "file:///tmp/v1", "ftp://localhost", "http:host", "https:///v1", "http://", "http://bad host",
    "http://user:pass@host/v1", "http://host:70000", "https://host/v1?redirect=x", "https://host/v1#fragment",
  ])("rejects invalid base %j before fetch", async (base) => {
    vi.stubEnv("LOCAL_LLM_BASE_URL", base);
    await expect(aiHelperProvider()!.complete(request)).rejects.toMatchObject({ kind: "unavailable", rejectedBeforeWork: true });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("rejects truncated, refused, malformed and oversized answers without retrying", async () => {
    fetchStub.mockResolvedValueOnce(response({}, "length")).mockResolvedValueOnce(response({}, "content_filter"))
      .mockResolvedValueOnce(response({}, "stop", "bad")).mockResolvedValueOnce(response({}, "stop", "x".repeat(256 * 1024)));
    for (const kind of ["invalid", "refused", "invalid", "unavailable"]) {
      await expect(aiHelperProvider()!.complete(request)).rejects.toMatchObject({ kind });
    }
    expect(fetchStub).toHaveBeenCalledTimes(4);
  });

  it.each(["null", "[]", "true", "42", '"text"', '{"lines":'])("rejects incomplete or non-object JSON %s", async (content) => {
    fetchStub.mockResolvedValueOnce(response({ eval_count: 19 }, "stop", content));
    await expect(aiHelperProvider()!.complete(request)).rejects.toMatchObject({ kind: "invalid", usage: { outputTokens: 19 } });
  });

  it("requires a completed response even for parseable content", async () => {
    fetchStub.mockResolvedValueOnce(Response.json({ done: false, done_reason: "stop", message: { content: "{}" } }));
    await expect(aiHelperProvider()!.complete(request)).rejects.toMatchObject({ kind: "invalid" });
  });

  it.each([["32768", 32768], ["4096", 16384], ["1e99", 16384], ["bad", 16384]] as const)(
    "bounds the configured context %s without changing the RFQ output cap", async (value, expected) => {
      vi.stubEnv("LOCAL_LLM_NUM_CTX", value);
      vi.stubEnv("LOCAL_LLM_BASE_URL", "http://localhost:11434/proxy/");
      await aiHelperProvider()!.complete({ ...request, model: AI_HELPER_MODELS.rfq, maxOutputTokens: 8000 });
      const [url, init] = fetchStub.mock.calls[0];
      expect(url).toBe("http://localhost:11434/proxy/api/chat");
      expect(JSON.parse(String(init?.body))).toMatchObject({ think: false, options: { num_ctx: expected, num_predict: 8000 } });
    });

  it("only local is free, including when a local model is named like a priced cloud model", () => {
    for (const model of ["custom:4b", AI_HELPER_MODELS.rfq]) {
      expect(estimatePence(model, 1000, 2000, "local")).toBe(0);
      expect(actualPence(model, { inputTokens: 500, outputTokens: 200 }, "local")).toBe(0);
    }
    expect(estimatePence(AI_HELPER_MODELS.rfq, 1000, 2000)).toBeGreaterThan(0);
    expect(() => estimatePence("custom:4b", 1000, 2000, "anthropic")).toThrow("No price for model");
    expect(() => estimatePence("qwen3.5:4b", 1000, 2000, "xai")).toThrow("No price for model");
  });
});

describe("local runAiHelper", () => {
  const run = (feature: AiHelperFeature, reservation: unknown = { ok: true, request_id: "req" }) => {
    const rpc = vi.fn(async (name: string, args?: unknown) => {
      if (name === "ai_helper_status") return { data: { key_set: false, tolra_enabled: false }, error: null };
      if (name === "ai_helper_reserve_local") return { data: reservation, error: null };
      throw new Error(`Unexpected RPC ${name} ${String(args)}`);
    });
    const outcome = runAiHelper({
      supabase: { rpc } as unknown as SupabaseClient, organizationId: "org", feature,
      system: request.system, data: request.data, schema: request.schema,
      validate: (json) => ({ value: json, store: { checked: true } }),
    });
    return { rpc, outcome };
  };

  it.each(["roundup", "assistant", "rfq"] as const)("runs %s keylessly, reserving and settling zero pence", async (feature) => {
    vi.stubEnv("LOCAL_LLM_BASE_URL", "https://ollama.internal/v1/");
    vi.stubEnv("LOCAL_LLM_MODEL", "small:4b");
    vi.stubEnv("LOCAL_LLM_RFQ_MODEL", "large:8b");
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchStub.mockResolvedValueOnce(response({ prompt_eval_count: 2000, eval_count: 500 }));
    const { rpc, outcome } = run(feature);
    expect(await outcome).toEqual({ kind: "ok", requestId: "req", value: answer });
    expect(rpc).toHaveBeenCalledWith("ai_helper_reserve_local", expect.objectContaining({ p_feature: feature, p_estimate_pence: 0 }));
    expect(timeout).toHaveBeenCalledWith(90000);
    const [url, init] = fetchStub.mock.calls[0];
    expect(url).toBe("https://ollama.internal/api/chat");
    expect(JSON.parse(String(init?.body)).model).toBe(feature === "rfq" ? "large:8b" : "small:4b");
    expect(service.from).not.toHaveBeenCalled();
    expect(service.rpc).toHaveBeenCalledTimes(1);
    expect(service.rpc).toHaveBeenCalledWith("ai_helper_settle", expect.objectContaining({
      p_request: "req", p_status: "suggested", p_model: "local", p_cost_pence: 0, p_output: { checked: true },
    }));
  });

  it("uses the general model for RFQs without an override and falls back to 90s for an invalid timeout", async () => {
    vi.stubEnv("LOCAL_LLM_MODEL", "custom:4b");
    vi.stubEnv("LOCAL_LLM_TIMEOUT_MS", "-100");
    const timeout = vi.spyOn(AbortSignal, "timeout");
    expect(await run("rfq").outcome).toMatchObject({ kind: "ok" });
    expect(JSON.parse(String(fetchStub.mock.calls[0][1]?.body)).model).toBe("custom:4b");
    expect(timeout).toHaveBeenCalledWith(90000);
  });

  it("withholds an answer if the audit and suggestion cannot be saved", async () => {
    service.rpc.mockResolvedValueOnce({ error: { code: "42501" } });
    expect(await run("rfq").outcome).toEqual({ kind: "unavailable" });
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it("uses the local timeout and settles an unavailable server at zero without cloud fallback", async () => {
    vi.stubEnv("LOCAL_LLM_TIMEOUT_MS", "120000");
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchStub.mockRejectedValueOnce(new Error("connection refused"));
    expect(await run("rfq").outcome).toMatchObject({ kind: "failed", failure: "unavailable" });
    expect(timeout).toHaveBeenCalledWith(120000);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(service.rpc).toHaveBeenCalledWith("ai_helper_settle", expect.objectContaining({ p_status: "failed", p_cost_pence: 0 }));
    expect(service.from).not.toHaveBeenCalled();
  });

  it("honours the monthly request allowance before calling Ollama", async () => {
    expect(await run("assistant", { ok: false, reason: "allowance" }).outcome).toEqual({ kind: "cap" });
    expect(fetchStub).not.toHaveBeenCalled();
    expect(service.rpc).not.toHaveBeenCalled();
  });
});
