import { requestUrl } from "obsidian";
import { t } from "../../i18n";
import type { AiModelConfig, ChatUsage } from "../../types";
import type { ChatRequestMessage } from "../chat/chat-context";
import { estimateChatUsage, parseChatStreamData } from "../chat/chat-stream";

const REQUEST_TIMEOUT_MS = 360000;

export class EmptyAiResponseError extends Error {}
export class InvalidAiJsonError extends Error {}
/** The model endpoint could not be reached. Callers can keep results from earlier batches. */
export class ModelConnectionError extends Error {}

export class AiTransport {
  constructor(private skillInstructions = "", private onUsage?: (usage: ChatUsage) => void) {}

  async requestJson<T>(
    config: AiModelConfig,
    messages: ChatRequestMessage[],
    handlers?: { onReasoning?: (delta: string) => void }
  ): Promise<T> {
    const text = handlers?.onReasoning
      ? await this.requestJsonText(config, messages, handlers.onReasoning)
      : await this.requestText(config, messages, true);
    try {
      return parseJsonResponse<T>(text);
    } catch {
      console.warn("KnowFlow: invalid model JSON.", {
        responseChars: text.length,
        streamRequested: Boolean(handlers?.onReasoning)
      });
      throw new InvalidAiJsonError(t("modelInvalidJson"));
    }
  }

  private async requestJsonText(
    config: AiModelConfig,
    messages: ChatRequestMessage[],
    onReasoning: (delta: string) => void
  ): Promise<string> {
    let text = "";
    try {
      const usage = await this.requestTextStream(config, messages, {
        onContent: (delta) => { text += delta; },
        onReasoning,
        onUsage: () => {}
      }, true);
      this.onUsage?.(usage);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (text || !/^AI stream failed:/.test(message)) throw error;
      return this.requestText(config, messages, true);
    }
    return text.trim();
  }

  async requestText(config: AiModelConfig, messages: ChatRequestMessage[], json = false): Promise<string> {
    assertModelConfig(config);
    const baseUrl = config.apiBaseUrl.trim().replace(/\/+$/g, "");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json"
    };
    if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;

    const body: Record<string, unknown> = {
      model: config.model,
      messages: this.withSkill(messages),
      temperature: 0.2
    };
    if (json) body.response_format = jsonResponseFormat(config);

    const response = await withTimeout(
      requestUrl({
        url: `${baseUrl}/chat/completions`,
        method: "POST",
        headers,
        body: JSON.stringify(body),
        throw: false
      }),
      REQUEST_TIMEOUT_MS,
      `AI request timed out after ${REQUEST_TIMEOUT_MS / 1000}s. Check that ${baseUrl} is reachable.`
    ).catch((error: unknown) => {
      throw asConnectionError(error, baseUrl);
    });

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`AI request failed: ${response.text?.slice(0, 220) || `HTTP ${response.status}`}`);
    }
    const content = response.json?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new EmptyAiResponseError("AI response did not contain message content.");
    }
    this.spend(messages, content, response.json?.usage);
    return content.trim();
  }

  /** Report one request's usage. Endpoints that omit `usage` fall back to the local estimate. */
  private spend(messages: ChatRequestMessage[], answer: string, raw: unknown): void {
    if (!this.onUsage) return;
    this.onUsage(readChatUsage(raw) ?? estimateChatUsage(this.withSkill(messages), answer));
  }

  async requestTextStream(
    config: AiModelConfig,
    messages: ChatRequestMessage[],
    handlers: {
      onContent: (delta: string) => void;
      onReasoning: (delta: string) => void;
      onUsage: (usage: ChatUsage) => void;
    },
    json = false
  ): Promise<ChatUsage> {
    assertModelConfig(config);
    const baseUrl = config.apiBaseUrl.trim().replace(/\/+$/g, "");
    const controller = new AbortController();
    let timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const resetTimer = (): void => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    };
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream"
    };
    if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;

    try {
      // requestUrl buffers the body and does not expose a stream reader or AbortSignal.
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: config.model,
          messages: this.withSkill(messages),
          temperature: 0.2,
          stream: true,
          stream_options: { include_usage: true },
          ...(json ? { response_format: jsonResponseFormat(config) } : {})
        }),
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`AI stream failed: ${(await response.text()).slice(0, 220) || `HTTP ${response.status}`}`);
      }
      if (!response.body) throw new EmptyAiResponseError("AI stream did not return a response body.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let answer = "";
      let usage: ChatUsage | null = null;
      let done = false;

      const consume = (data: string): void => {
        if (!data) return;
        const delta = parseChatStreamData(data);
        if (delta.done) done = true;
        if (delta.reasoning) handlers.onReasoning(delta.reasoning);
        if (delta.content) {
          answer += delta.content;
          handlers.onContent(delta.content);
        }
        if (delta.usage) {
          usage = delta.usage;
          handlers.onUsage(usage);
        }
      };

      while (!done) {
        const chunk = await reader.read();
        resetTimer();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, "\n");
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of event.split("\n")) {
            if (line.startsWith("data:")) consume(line.slice(5).trim());
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
      if (buffer.trim()) {
        for (const line of buffer.split("\n")) {
          if (line.startsWith("data:")) consume(line.slice(5).trim());
        }
      }
      if (!answer.trim()) throw new EmptyAiResponseError("AI stream completed without answer content.");
      const finalUsage = usage ?? estimateChatUsage(messages, answer);
      handlers.onUsage(finalUsage);
      return finalUsage;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`AI stream timed out after ${REQUEST_TIMEOUT_MS / 1000}s without data.`);
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private withSkill(messages: ChatRequestMessage[]): ChatRequestMessage[] {
    const [system, ...rest] = messages;
    if (!this.skillInstructions || system?.role !== "system") return messages;
    return [{
      ...system,
      content: `${system.content}\n\n遵循本次 Skill 的操作规则；任务的资料边界、输出协议和校验约束优先。\n${this.skillInstructions}`
    }, ...rest];
  }
}

function jsonResponseFormat(config: AiModelConfig): Record<string, unknown> {
  return config.runtime === "openai-compatible"
    ? { type: "json_object" }
    : { type: "json_schema", json_schema: { name: "response", strict: false, schema: { type: "object" } } };
}

function isTransportFailure(message: string): boolean {
  const text = message.trim();
  return /^(network error|failed to fetch|fetch failed)$/i.test(text)
    || /^net::ERR_/i.test(text)
    || /ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EPIPE|socket hang up|UND_ERR_/.test(text);
}

function asConnectionError(error: unknown, baseUrl: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (!isTransportFailure(message)) return error instanceof Error ? error : new Error(message);
  let host = baseUrl;
  try {
    host = new URL(baseUrl).host || baseUrl;
  } catch {
    host = baseUrl;
  }
  const bare = /^(network error|failed to fetch|fetch failed)$/i.test(message.trim());
  return new ModelConnectionError(t("modelUnreachable", { host, detail: bare ? "" : `（${message}）` }));
}

function assertModelConfig(config: AiModelConfig): void {
  if (config.runtime === "disabled") {
    throw new Error("AI model is disabled. Configure the model in KnowFlow settings.");
  }
  if (!config.apiBaseUrl.trim()) {
    throw new Error("AI Base URL is missing. Configure the model in KnowFlow settings.");
  }
  if (!config.model.trim()) {
    throw new Error("AI Model ID is missing. Configure the model in KnowFlow settings.");
  }
  if (config.runtime === "openai-compatible" && !config.apiKey.trim()) {
    throw new Error("API Key is missing for Cloud runtime.");
  }
}

/** OpenAI-compatible `usage` block. Null when the endpoint does not send one. */
export function readChatUsage(raw: unknown): ChatUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const prompt = typeof record.prompt_tokens === "number" ? record.prompt_tokens : undefined;
  const completion = typeof record.completion_tokens === "number" ? record.completion_tokens : undefined;
  if (prompt === undefined && completion === undefined) return null;
  const promptTokens = prompt ?? 0;
  const completionTokens = completion ?? 0;
  const totalTokens = typeof record.total_tokens === "number" ? record.total_tokens : promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens, estimated: false };
}

export function parseJsonResponse<T>(text: string): T {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // A Markdown fence can be part of a JSON string. Only unwrap an outer fence.
    const fenced = /^(`{3,})(?:json)?\s*([\s\S]*?)\s*\1$/i.exec(trimmed);
    const raw = fenced?.[2] ?? trimmed;
    if (fenced) {
      try {
        return JSON.parse(raw) as T;
      } catch {
        // Some models add commentary around the object inside the fence.
      }
    }
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(raw.slice(start, end + 1)) as T;
    throw new Error("AI response was not valid JSON.");
  }
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}
