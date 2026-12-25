import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { SummarySchema } from "@meeting-minutes/shared";
import { SUMMARY_SYSTEM_PROMPT, buildInstructionBlock } from "../../prompts/summary";
import { formatParagraph, type SummarizeInput, type SummarizeResult, type SummaryProvider } from "../summaryProvider";

/**
 * 任何提供 OpenAI 相容 Chat Completions 端點的服務（xAI、DeepSeek、Mistral、Groq、Ollama…）。
 * 只用最通用的子集：messages + response_format json_schema；不傳 reasoning / temperature，
 * 因為各家支援不一。快取由各家自行決定，這裡只讀 prompt_tokens_details.cached_tokens（有就顯示）。
 */
export class OpenAICompatibleSummaryProvider implements SummaryProvider {
  private readonly client: OpenAI;
  private readonly model: string;

  constructor() {
    const baseURL = process.env.OPENAI_COMPAT_BASE_URL;
    const model = process.env.OPENAI_COMPAT_MODEL;
    if (!baseURL || !model) {
      throw new Error("LLM_PROVIDER=openai-compatible 需要設定 OPENAI_COMPAT_BASE_URL 與 OPENAI_COMPAT_MODEL");
    }
    this.model = model;
    // 有些本機服務（Ollama）不驗 key，給個佔位值避免 SDK 拒絕建立 client
    this.client = new OpenAI({ baseURL, apiKey: process.env.OPENAI_COMPAT_API_KEY ?? "not-needed" });
  }

  async summarize(input: SummarizeInput): Promise<SummarizeResult> {
    const userText = [
      ...input.paragraphs.map(formatParagraph),
      buildInstructionBlock(input.previousSummary, input.glossary),
    ].join("\n\n");

    const completion = await this.client.chat.completions.parse({
      model: this.model,
      messages: [
        { role: "system", content: SUMMARY_SYSTEM_PROMPT },
        { role: "user", content: userText },
      ],
      response_format: zodResponseFormat(SummarySchema, "meeting_summary"),
      max_completion_tokens: 16000,
    });

    const choice = completion.choices[0];
    if (!choice) throw new Error("模型沒有回傳內容，請再按一次重試");
    if (choice.finish_reason === "length") throw new Error("摘要輸出超過 token 上限，請再按一次重試");
    if (choice.message.refusal) throw new Error(`模型拒絕處理這段內容：${choice.message.refusal}`);
    if (!choice.message.parsed) throw new Error("模型回傳的 JSON 無法解析，請再按一次重試");

    const summary = SummarySchema.parse(choice.message.parsed);
    const usage = completion.usage;
    const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0;
    return {
      summary,
      model: completion.model,
      usage: {
        inputTokens: (usage?.prompt_tokens ?? 0) - cached,
        outputTokens: usage?.completion_tokens ?? 0,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      },
    };
  }
}
