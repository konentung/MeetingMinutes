import { FinishReason, GoogleGenAI, ThinkingLevel } from "@google/genai";
import { z } from "zod";
import { SummarySchema } from "@meeting-minutes/shared";
import { SUMMARY_SYSTEM_PROMPT, buildInstructionBlock } from "../../prompts/summary";
import {
  formatParagraph,
  readEffort,
  type Effort,
  type SummarizeInput,
  type SummarizeResult,
  type SummaryProvider,
} from "../summaryProvider";

const THINKING_LEVEL: Record<Effort, ThinkingLevel> = {
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

/** zod → JSON Schema，只算一次 */
const RESPONSE_JSON_SCHEMA = z.toJSONSchema(SummarySchema);

/**
 * Google Gemini 實作（LLM_PROVIDER=gemini）。
 * 快取靠 Gemini 的 implicit caching：systemInstruction 固定、逐字稿 parts 只增不改、變動內容放最後。
 * usageMetadata.cachedContentTokenCount 回報命中數。
 */
export class GeminiSummaryProvider implements SummaryProvider {
  private readonly client: GoogleGenAI;
  private readonly model = process.env.GEMINI_MODEL ?? "gemini-3.1-pro-preview";
  private readonly effort = readEffort();

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
    this.client = new GoogleGenAI(apiKey ? { apiKey } : {});
  }

  async summarize(input: SummarizeInput): Promise<SummarizeResult> {
    const response = await this.client.models.generateContent({
      model: this.model,
      contents: [
        {
          role: "user",
          parts: [
            ...input.paragraphs.map((p) => ({ text: formatParagraph(p) })),
            { text: buildInstructionBlock(input.previousSummary, input.glossary) },
          ],
        },
      ],
      config: {
        systemInstruction: SUMMARY_SYSTEM_PROMPT,
        responseMimeType: "application/json",
        responseJsonSchema: RESPONSE_JSON_SCHEMA,
        thinkingConfig: { thinkingLevel: THINKING_LEVEL[this.effort] },
        maxOutputTokens: 16000,
      },
    });

    const candidate = response.candidates?.[0];
    const finish = candidate?.finishReason;
    if (finish === FinishReason.MAX_TOKENS) {
      throw new Error("摘要輸出超過 token 上限，請再按一次重試");
    }
    if (finish && finish !== FinishReason.STOP) {
      throw new Error(`模型未正常完成（${finish}），請再按一次重試`);
    }
    const text = response.text;
    if (!text) {
      throw new Error("模型沒有回傳內容，請再按一次重試");
    }

    const summary = SummarySchema.parse(JSON.parse(text));
    const usage = response.usageMetadata;
    const cached = usage?.cachedContentTokenCount ?? 0;
    return {
      summary,
      model: this.model,
      usage: {
        inputTokens: (usage?.promptTokenCount ?? 0) - cached,
        outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      },
    };
  }
}
