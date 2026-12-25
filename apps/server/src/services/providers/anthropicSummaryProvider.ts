import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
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
 * Anthropic Messages API 實作（LLM_PROVIDER=anthropic 時使用）。
 * 請求順序：system（快取）→ 逐字稿 blocks（每段一個，最後一個加快取斷點）→ 上一版摘要 + 指令。
 */
export class AnthropicSummaryProvider implements SummaryProvider {
  private readonly client = new Anthropic();
  private readonly model = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5";
  private readonly effort = readEffort();

  async summarize(input: SummarizeInput): Promise<SummarizeResult> {
    const transcriptBlocks: Anthropic.Beta.BetaTextBlockParam[] = input.paragraphs.map((p, i, all) => ({
      type: "text",
      text: formatParagraph(p),
      // 只有最後一個逐字稿 block 設斷點；舊 block 由上一輪的斷點覆蓋
      ...(i === all.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
    }));

    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: [{ type: "text", text: SUMMARY_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
      messages: [
        {
          role: "user",
          content: [
            ...transcriptBlocks,
            { type: "text", text: buildInstructionBlock(input.previousSummary, input.glossary) },
          ],
        },
      ],
      output_config: { effort: this.effort, format: zodOutputFormat(SummarySchema) },
    });

    if (response.stop_reason === "refusal") {
      throw new Error("模型拒絕處理這段內容（含備援模型），請檢查逐字稿內容。");
    }
    if (response.stop_reason === "max_tokens") {
      throw new Error("摘要輸出超過 token 上限，請先縮短術語表或聯絡開發者調整 max_tokens。");
    }

    const text = response.content
      .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
      .map((block) => block.text)
      .join("");
    const summary = SummarySchema.parse(JSON.parse(text));

    return {
      summary,
      model: response.model,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }
}
