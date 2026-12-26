import { z } from "zod";

/**
 * 會議摘要的結構化輸出。同一份 schema 供後端驗證 LLM 回傳、前端渲染、
 * 以及 Anthropic structured outputs 的 format 使用。
 */
export const SummarySchema = z.object({
  /** 150~300 字的會議脈絡敘述，讓中途加入的人能立刻跟上 */
  context: z.string(),
  topics: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      summary: z.string(),
      startSec: z.number(),
    }),
  ),
  decisions: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      atSecond: z.number(),
      status: z.enum(["active", "superseded"]),
      note: z.string().nullable(),
    }),
  ),
  actionItems: z.array(
    z.object({
      id: z.string(),
      owner: z.string().nullable(),
      task: z.string(),
      due: z.string().nullable(),
      status: z.enum(["open", "done", "cancelled"]),
    }),
  ),
  openQuestions: z.array(z.object({ id: z.string(), text: z.string() })),
  /** 這版摘要涵蓋到逐字稿的第幾秒 */
  lastProcessedSecond: z.number(),
});

export type Summary = z.infer<typeof SummarySchema>;

/** 一句 final 的語音辨識結果；id 由前端產生，重連補送時用來避免重複 */
export interface TranscriptSegment {
  id: string;
  paragraphId: string;
  text: string;
  startSec: number;
  endSec: number;
}

/** 段落 = 兩次「整理到目前為止」之間的逐字稿；endSec 為 null 表示仍在進行中 */
export interface Paragraph {
  id: string;
  index: number;
  startSec: number;
  endSec: number | null;
  summarized: boolean;
}

export interface UsageRecord {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export type SummaryStatus = "idle" | "queued" | "running";

export interface SummaryVersion {
  version: number;
  /** 這版摘要涵蓋的所有段落（含先前整理失敗而補上的段落） */
  paragraphIds: string[];
  at: string;
  model: string;
  usage: UsageRecord;
  summary: Summary;
}

/** 前端 → 後端 */
export type ClientMessage =
  | { type: "meeting.start" }
  /** active 為 false 表示會議已結束，接回來只為了補送逐字稿或再整理 */
  /** mustExist：找不到時回 meeting.resume_failed，不開新的一場 */
  | { type: "meeting.resume"; meetingId: string; active: boolean; mustExist?: boolean }
  | { type: "transcript.segment"; id: string; text: string; startSec: number; endSec: number }
  | { type: "summary.request"; glossary: string }
  | { type: "meeting.end" };

/** 後端 → 前端 */
export type ServerMessage =
  | {
      type: "meeting.state";
      meetingId: string;
      paragraphs: Paragraph[];
      segments: TranscriptSegment[];
      summary: Summary | null;
      version: number;
      status: SummaryStatus;
      lastSummarizedAt: string | null;
    }
  | { type: "meeting.resume_failed"; meetingId: string; message: string }
  | { type: "transcript.accepted"; segment: TranscriptSegment }
  | { type: "paragraph.opened"; paragraph: Paragraph }
  | { type: "paragraph.closed"; paragraphId: string; endSec: number }
  | { type: "summary.updated"; version: SummaryVersion }
  | { type: "summary.status"; state: SummaryStatus; message?: string }
  | { type: "error"; message: string };

/** 把秒數轉成 mm:ss 顯示 */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}
