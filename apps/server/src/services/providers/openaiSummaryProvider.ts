import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { SummarySchema } from "@meeting-minutes/shared";
import { SUMMARY_SYSTEM_PROMPT, buildInstructionBlock } from "../../prompts/summary";
import {
  formatParagraph,
  readEffort,
  type SummarizeInput,
  type SummarizeResult,
  type SummaryProvider,
} from "../summaryProvider";

/**
 * OpenAI Responses API 實作。
 * 快取是自動的前綴比對：instructions 固定、逐字稿 blocks 只增不改、會變的內容放最後，
 * 再用 prompt_cache_key（= meetingId）讓同一場會議路由到同一組快取。
 */
export class OpenAISummaryProvider implements SummaryProvider {
  private readonly client = new OpenAI();
  private readonly model = process.env.OPENAI_MODEL ?? "gpt-5.5";
  private readonly effort = readEffort();

  async summarize(input: SummarizeInput): Promise<SummarizeResult> {
    const response = await this.client.responses.parse({
      model: this.model,
      instructions: SUMMARY_SYSTEM_PROMPT,
      input: [
        {
          role: "user",
          content: [
            ...input.paragraphs.map((p) => ({ type: "input_text" as const, text: formatParagraph(p) })),
            { type: "input_text" as const, text: buildInstructionBlock(input.previousSummary, input.glossary) },
          ],
        },
      ],
      reasoning: { effort: this.effort },
      text: { format: zodTextFormat(SummarySchema, "meeting_summary") },
      max_output_tokens: 16000,
      prompt_cache_key: input.cacheKey,
    });

    if (response.status === "incomplete") {
      const reason = response.incomplete_details?.reason ?? "unknown";
      throw new Error(`模型輸出未完成（${reason}），請再按一次重試`);
    }
    const refusal = response.output
      .filter((item) => item.type === "message")
      .flatMap((item) => item.content)
      .find((part) => part.type === "refusal");
    if (refusal) {
      throw new Error(`模型拒絕處理這段內容：${refusal.refusal}`);
    }
    if (!response.output_parsed) {
      throw new Error("模型回傳的 JSON 無法解析，請再按一次重試");
    }

    const summary = SummarySchema.parse(response.output_parsed);
    const usage = response.usage;
    const cached = usage?.input_tokens_details?.cached_tokens ?? 0;
    return {
      summary,
      model: response.model,
      usage: {
        // 與 Anthropic 口徑一致：inputTokens 為未命中快取的部分
        inputTokens: (usage?.input_tokens ?? 0) - cached,
        outputTokens: usage?.output_tokens ?? 0,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      },
    };
  }
}
