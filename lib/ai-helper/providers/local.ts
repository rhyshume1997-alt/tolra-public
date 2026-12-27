/**
 * Server-only Ollama adapter. A feature request and server environment produce one bounded JSON answer or a safe error.
 * Never send credentials, follow redirects, take an endpoint from the request, or log prompts or responses.
 */
import "server-only";

import { AI_HELPER_MODELS } from "@/lib/ai-helper/limits";
import { type AiHelperProvider, AiProviderError } from "@/lib/ai-helper/provider";

type ChatResponse = {
  choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown } }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
};

function chatUrl(base: string): string {
  // URL alone also accepts inputs like http:host, extra slashes and backslashes.
  if (!/^https?:\/\/[^/]/i.test(base) || /[\s\\?#@]/.test(base) || !URL.canParse(base)) {
    throw new AiProviderError("unavailable", undefined, undefined, true);
  }
  return new URL(base).href.replace(/\/+$/, "") + "/chat/completions";
}

async function readAnswer(response: Response): Promise<ChatResponse> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    const status = response.status;
    const detail = status === 401 || status === 403 ? "auth" : status === 429 ? "rate" : undefined;
    throw new AiProviderError("unavailable", undefined, detail, [400, 401, 403, 404, 413, 429].includes(status));
  }
  const reader = response.body?.getReader();
  if (!reader) throw new AiProviderError("unavailable");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 256 * 1024) {
      void reader.cancel().catch(() => {});
      throw new AiProviderError("unavailable");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function tokens(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function localProvider(env: Record<string, string | undefined> = process.env): AiHelperProvider {
  return {
    id: "local",
    async complete(req) {
      const url = chatUrl(env.LOCAL_LLM_BASE_URL ?? "http://127.0.0.1:11434/v1");
      const rfqModel = req.model === AI_HELPER_MODELS.rfq ? env.LOCAL_LLM_RFQ_MODEL?.trim() : undefined;
      const model = rfqModel || env.LOCAL_LLM_MODEL?.trim() || "qwen3.5:4b";
      let body: ChatResponse;
      try {
        const response = await fetch(url, {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(req.timeoutMs),
          body: JSON.stringify({
            model,
            stream: false,
            max_tokens: req.maxOutputTokens,
            messages: [
              { role: "system", content: req.system },
              { role: "user", content: req.data },
            ],
            response_format: { type: "json_schema", json_schema: { name: "answer", schema: req.schema } },
          }),
        });
        body = await readAnswer(response);
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        throw new AiProviderError("unavailable");
      }
      const usage = { inputTokens: tokens(body?.usage?.prompt_tokens), outputTokens: tokens(body?.usage?.completion_tokens) };
      const choice = body?.choices?.[0];
      if (choice?.finish_reason === "content_filter" || choice?.message?.refusal) throw new AiProviderError("refused", usage);
      const content = choice?.message?.content;
      if (choice?.finish_reason !== "stop" || typeof content !== "string") throw new AiProviderError("invalid", usage);
      try {
        return { json: JSON.parse(content), usage, model };
      } catch {
        throw new AiProviderError("invalid", usage);
      }
    },
  };
}
