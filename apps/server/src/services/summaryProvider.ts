import type { Summary, UsageRecord } from "@meeting-minutes/shared";
import { AnthropicSummaryProvider } from "./providers/anthropicSummaryProvider";
import { GeminiSummaryProvider } from "./providers/geminiSummaryProvider";
import { OllamaSummaryProvider } from "./providers/ollamaSummaryProvider";
import { OpenAICompatibleSummaryProvider } from "./providers/openaiCompatibleSummaryProvider";
import { OpenAISummaryProvider } from "./providers/openaiSummaryProvider";

/** 一個已封閉段落的逐字稿文字 */
export interface ParagraphText {
  index: number;
  startSec: number;
  endSec: number;
  lines: Array<{ startSec: number; text: string }>;
}

export interface SummarizeInput {
  /** 同一場會議固定不變，讓供應商把快取路由到同一組機器 */
  cacheKey: string;
  paragraphs: ParagraphText[];
  previousSummary: Summary | null;
  glossary: string;
}

export interface SummarizeResult {
  summary: Summary;
  usage: UsageRecord;
  model: string;
}

/** 摘要供應商介面：換模型廠商只需新增一個實作，MeetingSession 不用動 */
export interface SummaryProvider {
  summarize(input: SummarizeInput): Promise<SummarizeResult>;
}

export const EFFORT_LEVELS = ["low", "medium", "high"] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];

export function readEffort(): Effort {
  const raw = process.env.SUMMARY_EFFORT ?? "low";
  return (EFFORT_LEVELS as readonly string[]).includes(raw) ? (raw as Effort) : "low";
}

/**
 * 把一個段落格式化成固定文字；段落封閉後內容不再變動，才能被快取。
 * 時間直接給秒數，不用 mm:ss，否則模型會把 03:02 填成 302 秒。
 */
export function formatParagraph(p: ParagraphText): string {
  const header = `[段落 ${p.index + 1}] ${Math.floor(p.startSec)} ~ ${Math.floor(p.endSec)} 秒`;
  const body = p.lines.map((l) => `[${Math.floor(l.startSec)}] ${l.text}`).join("\n");
  return `${header}\n${body}`;
}

export const PROVIDER_NAMES = ["openai", "anthropic", "gemini", "ollama", "openai-compatible"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

/** 各供應商必填的 API key 環境變數名稱；null 表示不需要 key 或非必填 */
export const PROVIDER_KEY_ENV: Record<ProviderName, string | null> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  ollama: null,
  "openai-compatible": null,
};

export function readProviderName(): ProviderName {
  const raw = (process.env.LLM_PROVIDER ?? "openai").toLowerCase();
  if ((PROVIDER_NAMES as readonly string[]).includes(raw)) return raw as ProviderName;
  throw new Error(`不支援的 LLM_PROVIDER：${raw}（可用：${PROVIDER_NAMES.join("、")}）`);
}

/** 依 LLM_PROVIDER 環境變數建立供應商，預設 openai */
export function createSummaryProvider(): SummaryProvider {
  switch (readProviderName()) {
    case "anthropic":
      return new AnthropicSummaryProvider();
    case "gemini":
      return new GeminiSummaryProvider();
    case "ollama":
      return new OllamaSummaryProvider();
    case "openai-compatible":
      return new OpenAICompatibleSummaryProvider();
    case "openai":
      return new OpenAISummaryProvider();
  }
}
