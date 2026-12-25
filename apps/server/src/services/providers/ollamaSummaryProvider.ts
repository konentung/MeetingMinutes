import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { z } from "zod";
import { SummarySchema } from "@meeting-minutes/shared";
import { SUMMARY_SYSTEM_PROMPT, buildInstructionBlock } from "../../prompts/summary";
import { formatParagraph, type SummarizeInput, type SummarizeResult, type SummaryProvider } from "../summaryProvider";

const DEFAULT_BASE_URL = "http://127.0.0.1:11434";
const DEFAULT_MODEL = "gemma4:12b-it-q4_K_M";
const DEFAULT_NUM_CTX = 32768;
const MAX_OUTPUT_TOKENS = 6000;
/** 兩次整理可能隔十幾分鐘，保留模型在記憶體裡才不用重新載入，也才吃得到前綴快取 */
const KEEP_ALIVE = "30m";

/** zod → JSON Schema，只算一次 */
const RESPONSE_JSON_SCHEMA = z.toJSONSchema(SummarySchema);

const ChatResponseSchema = z.object({
  model: z.string(),
  message: z.object({ content: z.string() }),
  done_reason: z.string().optional(),
  prompt_eval_count: z.number().optional(),
  prompt_eval_cached_count: z.number().optional(),
  eval_count: z.number().optional(),
});

interface ChatReply {
  status: number;
  text: string;
}

function readNumCtx(): number {
  const raw = process.env.OLLAMA_NUM_CTX;
  if (!raw) return DEFAULT_NUM_CTX;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= MAX_OUTPUT_TOKENS) {
    throw new Error(`OLLAMA_NUM_CTX 必須是大於 ${MAX_OUTPUT_TOKENS} 的整數，目前是「${raw}」`);
  }
  return value;
}

/**
 * 本機 Ollama 實作（LLM_PROVIDER=ollama），逐字稿不離開這台電腦，也不消耗雲端額度。
 * 走原生 /api/chat 而不是 OpenAI 相容端點，因為只有原生 API 能逐次指定 num_ctx，
 * 並用 truncate: false 讓過長的逐字稿報錯，而不是被無聲截斷。
 */
export class OllamaSummaryProvider implements SummaryProvider {
  private readonly baseUrl = (process.env.OLLAMA_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  private readonly model = process.env.OLLAMA_MODEL || DEFAULT_MODEL;
  private readonly numCtx = readNumCtx();

  async summarize(input: SummarizeInput): Promise<SummarizeResult> {
    const userText = [
      ...input.paragraphs.map(formatParagraph),
      buildInstructionBlock(input.previousSummary, input.glossary),
    ].join("\n\n");

    const reply = await this.postChat({
      model: this.model,
      messages: [
        { role: "system", content: SUMMARY_SYSTEM_PROMPT },
        { role: "user", content: userText },
      ],
      format: RESPONSE_JSON_SCHEMA,
      stream: false,
      think: false,
      truncate: false,
      shift: false,
      keep_alive: KEEP_ALIVE,
      options: { num_ctx: this.numCtx, num_predict: MAX_OUTPUT_TOKENS, temperature: 0 },
    });

    if (reply.status !== 200) throw this.toError(reply);

    const body = ChatResponseSchema.parse(JSON.parse(reply.text));
    if (body.done_reason === "length") {
      throw new Error("摘要輸出超過長度上限，請再按一次重試，或調高 OLLAMA_NUM_CTX");
    }

    const promptTokens = body.prompt_eval_count ?? 0;
    const cached = body.prompt_eval_cached_count ?? 0;
    return {
      summary: SummarySchema.parse(JSON.parse(body.message.content)),
      model: body.model,
      usage: {
        inputTokens: promptTokens - cached,
        outputTokens: body.eval_count ?? 0,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      },
    };
  }

  /** 用 node:http 而不是 fetch：fetch 等 300 秒沒回應就會斷線，長會議的本機推論可能更久 */
  private postChat(payload: object): Promise<ChatReply> {
    const url = new URL(`${this.baseUrl}/api/chat`);
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const onError = (cause: Error): void =>
        reject(new Error(`連不上本機的 Ollama（${this.baseUrl}），請先執行 ollama serve`, { cause }));
      const req = send(url, { method: "POST", headers: { "Content-Type": "application/json" } }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
        res.on("error", onError);
      });
      req.on("error", onError);
      req.end(JSON.stringify(payload));
    });
  }

  private toError(reply: ChatReply): Error {
    const detail = reply.text.slice(0, 300);
    if (reply.status === 404) {
      return new Error(`Ollama 找不到模型，請先執行 ollama pull ${this.model}`);
    }
    if (/context|too long|exceed/i.test(detail)) {
      return new Error(`逐字稿超過本地模型的長度上限（${this.numCtx} tokens），請調高 OLLAMA_NUM_CTX`);
    }
    return new Error(`Ollama 回應 ${reply.status}：${detail}`);
  }
}
