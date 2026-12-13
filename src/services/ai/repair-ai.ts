import type { AiModelConfig } from "../../types";
import { EmptyAiResponseError, InvalidAiJsonError, type AiTransport } from "./ai-transport";
import { batchTranslationCandidates, invalidTranslationReason } from "../clipping/translation-candidates";
import type { TranslationCandidate, TranslationDecision } from "../clipping/translation-candidates";

export interface TranslationResult {
  translations: TranslationDecision[];
  untranslated: Array<{ candidate: TranslationCandidate; reason: string }>;
}

export class RepairAi {
  constructor(private transport: AiTransport) {}

  async translateEnglishParagraphs(
    config: AiModelConfig,
    title: string,
    candidates: TranslationCandidate[]
  ): Promise<TranslationResult> {
    const batches = batchTranslationCandidates(candidates);
    const translations: TranslationDecision[] = [];
    const untranslated: TranslationResult["untranslated"] = [];
    for (let index = 0; index < batches.length; index += 1) {
      const batch = batches[index];
      try {
        const payload = await this.transport.requestJson<unknown>(config, [
          {
            role: "system",
            content: [
              "按 Skill 判断整段。整段是外文才翻译成简体中文；整段是中文就 action 为 skip，不要因为里面有 ChatGPT 这类英文术语而翻译。",
              "每个输入 id 必须返回且只能返回一次。只输出严格 JSON，不要输出 Markdown。"
            ].join("\n")
          },
          {
            role: "user",
            content: JSON.stringify({
              title,
              paragraphs: batch.map((candidate) => ({ id: candidate.id, text: candidate.content })),
              requiredJsonShape: {
                translations: [
                  { id: "translation-1", translation: "对应的简体中文翻译" },
                  { id: "translation-2", action: "skip" }
                ]
              }
            })
          }
        ]);
        const result = normalizeTranslationResponse(payload, batch);
        translations.push(...result.translations);
        untranslated.push(...result.untranslated);
      } catch (error) {
        if (error instanceof EmptyAiResponseError || error instanceof InvalidAiJsonError) {
          const reason = error instanceof EmptyAiResponseError ? "模型未返回译文" : "翻译响应无法解析";
          untranslated.push(...batch.map((candidate) => ({ candidate, reason })));
          continue;
        }
        // One unreachable batch must not discard the formatting and heading work already done:
        // keep these paragraphs in the original language and let the caller report it.
        const message = error instanceof Error ? error.message : String(error);
        untranslated.push(...batch.map((candidate) => ({ candidate, reason: `翻译请求失败：${message.slice(0, 80)}` })));
      }
    }
    return { translations, untranslated };
  }
}

function normalizeTranslationResponse(
  value: unknown,
  candidates: TranslationCandidate[]
): TranslationResult {
  if (!value || typeof value !== "object" || !("translations" in value) || !Array.isArray(value.translations)) {
    return {
      translations: [],
      untranslated: candidates.map((candidate) => ({ candidate, reason: "翻译响应格式错误" }))
    };
  }

  const byId = new Map<string, { action?: unknown; translation?: unknown } | null>();
  for (const item of value.translations) {
    if (!item || typeof item !== "object" || typeof item.id !== "string") continue;
    byId.set(item.id, byId.has(item.id) ? null : item);
  }

  const translations: TranslationDecision[] = [];
  const untranslated: TranslationResult["untranslated"] = [];
  for (const candidate of candidates) {
    const record = byId.get(candidate.id);
    if (record?.action === "skip") continue;
    if (!record) {
      untranslated.push({ candidate, reason: record === null ? "重复返回" : "未返回译文" });
      continue;
    }
    const reason = invalidTranslationReason(record.translation);
    if (reason) untranslated.push({ candidate, reason });
    else translations.push({ id: candidate.id, translation: (record.translation as string).trim() });
  }
  return { translations, untranslated };
}
