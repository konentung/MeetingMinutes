import { randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { ApiError } from "@google/genai";
import type {
  Paragraph,
  ServerMessage,
  Summary,
  SummaryStatus,
  SummaryVersion,
  TranscriptSegment,
} from "@meeting-minutes/shared";
import { MeetingStore, type MeetingRecord } from "./meetingStore";
import type { ParagraphText, SummaryProvider } from "./summaryProvider";

/** 把 SDK 錯誤壓成一行給使用者看；完整內容已印在後端 log */
function describeError(error: unknown): string {
  if (error instanceof Anthropic.APIError) {
    // Anthropic 的錯誤本文是 { error: { message } }，比 error.message 乾淨
    const body = error.error as { error?: { message?: string } } | undefined;
    const detail = body?.error?.message ?? "";
    return `API 回應 ${error.status}${detail ? `（${detail}）` : ""}，可再按一次重試`;
  }
  if (error instanceof OpenAI.APIError || error instanceof ApiError) {
    return `API 回應 ${error.status ?? "?"}（${error.message.slice(0, 120)}），可再按一次重試`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 200 ? `${message.slice(0, 200)}…` : message;
}

export type SendMessage = (message: ServerMessage) => void;

interface SessionDeps {
  summaryProvider: SummaryProvider;
  store: MeetingStore;
}

/**
 * 一場會議的狀態機：段落、逐字稿、摘要版本，以及「單一飛行中 + 最多一個待送」的整理佇列。
 * 只有 requestSummary() 會呼叫模型；這裡沒有任何計時器或自動觸發。
 * 會議不綁定連線：斷線後狀態仍保留，重連時用 attach() 換成新的連線。
 */
export class MeetingSession {
  readonly meetingId: string;
  private readonly startedAt: string;
  private endedAt: string | null;
  private readonly paragraphs: Paragraph[];
  private readonly segments: TranscriptSegment[];
  private readonly summaries: SummaryVersion[];
  private summary: Summary | null;
  private status: SummaryStatus = "idle";
  private pendingGlossary: string | null = null;
  private client: SendMessage | null = null;

  /** 傳入 record 時接續先前存檔的會議，否則開一場新的 */
  constructor(
    private readonly deps: SessionDeps,
    record?: MeetingRecord,
  ) {
    const now = new Date().toISOString();
    this.meetingId = record?.meetingId ?? `${now.slice(0, 10)}-${randomUUID().slice(0, 8)}`;
    this.startedAt = record?.startedAt ?? now;
    this.endedAt = record?.endedAt ?? null;
    this.paragraphs = record?.paragraphs ?? [];
    this.segments = record?.segments ?? [];
    this.summaries = record?.summaries ?? [];
    this.summary = this.summaries.at(-1)?.summary ?? null;
    if (this.paragraphs.length === 0) this.openParagraph(0);
  }

  /** 接上一條連線並送出完整快照；同一場會議只會有一條有效連線，後到的取代先前的 */
  attach(client: SendMessage, active: boolean): void {
    this.client = client;
    if (active) this.endedAt = null;
    this.send(this.snapshot());
  }

  /** 連線中斷。舊連線可能比新連線晚關閉，所以只處理目前這一條 */
  async detach(client: SendMessage): Promise<void> {
    if (this.client !== client) return;
    this.client = null;
    // 使用者可能不會再連回來，先記下結束時間；會議還在進行時 attach() 會清掉
    this.endedAt ??= new Date().toISOString();
    this.persist();
    await this.deps.store.flush();
  }

  private snapshot(): ServerMessage {
    const last = this.summaries.at(-1);
    return {
      type: "meeting.state",
      meetingId: this.meetingId,
      paragraphs: this.paragraphs,
      segments: this.segments,
      summary: this.summary,
      version: last?.version ?? 0,
      status: this.status,
      lastSummarizedAt: last?.at ?? null,
    };
  }

  addSegment(id: string, text: string, startSec: number, endSec: number): void {
    const trimmed = text.trim();
    if (!trimmed || this.segments.some((s) => s.id === id)) return;
    const current = this.currentParagraph();
    const segment: TranscriptSegment = {
      id,
      paragraphId: current.id,
      text: trimmed,
      startSec,
      endSec,
    };
    this.segments.push(segment);
    this.send({ type: "transcript.accepted", segment });
    this.persist();
  }

  /** 使用者按下「整理到目前為止」。飛行中就排隊（只保留最新一筆），否則立刻送。 */
  async requestSummary(glossary: string): Promise<void> {
    if (this.status !== "idle") {
      this.pendingGlossary = glossary;
      this.setStatus("queued");
      return;
    }
    await this.runSummary(glossary);
  }

  /** 標記會議結束；已有結束時間就保留。結束後仍可補逐字稿與整理 */
  async end(): Promise<void> {
    this.endedAt ??= new Date().toISOString();
    this.persist();
    await this.deps.store.flush();
  }

  private async runSummary(glossary: string): Promise<void> {
    const current = this.currentParagraph();
    const currentHasText = this.segments.some((s) => s.paragraphId === current.id);
    // 上次整理失敗的段落仍是未整理狀態，沒有新語音也要能重試
    const hasUnsummarizedClosed = this.paragraphs.some((p) => p.endSec !== null && !p.summarized);
    if (!currentHasText && !hasUnsummarizedClosed) {
      this.setStatus("idle", "上次整理後沒有新的逐字稿");
      return;
    }

    if (currentHasText) {
      // 封閉目前段落、開新段落：段落邊界就是快取 block 邊界
      const endSec = this.lastEndSec();
      current.endSec = endSec;
      this.send({ type: "paragraph.closed", paragraphId: current.id, endSec });
      this.openParagraph(this.paragraphs.length);
    }
    this.setStatus("running");

    try {
      const result = await this.deps.summaryProvider.summarize({
        cacheKey: this.meetingId,
        paragraphs: this.closedParagraphTexts(),
        previousSummary: this.summary,
        glossary,
      });
      this.summary = result.summary;
      const covered = this.paragraphs.filter((p) => p.endSec !== null && !p.summarized);
      for (const p of covered) p.summarized = true;
      const version: SummaryVersion = {
        version: this.summaries.length + 1,
        paragraphIds: covered.map((p) => p.id),
        at: new Date().toISOString(),
        model: result.model,
        usage: result.usage,
        summary: result.summary,
      };
      this.summaries.push(version);
      this.send({ type: "summary.updated", version });
      console.log(
        `[summary v${version.version}] model=${result.model} in=${result.usage.inputTokens} ` +
          `cacheRead=${result.usage.cacheReadTokens} cacheWrite=${result.usage.cacheWriteTokens} out=${result.usage.outputTokens}`,
      );
    } catch (error) {
      console.error("[summary] 失敗", error);
      this.send({ type: "error", message: `整理失敗：${describeError(error)}` });
    } finally {
      this.persist();
      this.setStatus("idle");
      await this.drainQueue();
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.pendingGlossary === null) return;
    const glossary = this.pendingGlossary;
    this.pendingGlossary = null;
    await this.runSummary(glossary);
  }

  private closedParagraphTexts(): ParagraphText[] {
    return this.paragraphs
      .filter((p): p is Paragraph & { endSec: number } => p.endSec !== null)
      .map((p) => ({
        index: p.index,
        startSec: p.startSec,
        endSec: p.endSec,
        lines: this.segments
          .filter((s) => s.paragraphId === p.id)
          .map((s) => ({ startSec: s.startSec, text: s.text })),
      }))
      .filter((p) => p.lines.length > 0);
  }

  private openParagraph(index: number): void {
    const paragraph: Paragraph = {
      id: randomUUID(),
      index,
      startSec: this.lastEndSec(),
      endSec: null,
      summarized: false,
    };
    this.paragraphs.push(paragraph);
    this.send({ type: "paragraph.opened", paragraph });
  }

  private currentParagraph(): Paragraph {
    const current = this.paragraphs.at(-1);
    if (!current) throw new Error("沒有進行中的段落");
    return current;
  }

  private lastEndSec(): number {
    return this.segments.at(-1)?.endSec ?? 0;
  }

  private setStatus(state: SummaryStatus, message?: string): void {
    this.status = state;
    this.send(message === undefined ? { type: "summary.status", state } : { type: "summary.status", state, message });
  }

  private send(message: ServerMessage): void {
    this.client?.(message);
  }

  private persist(): void {
    const record: MeetingRecord = {
      meetingId: this.meetingId,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      paragraphs: this.paragraphs,
      segments: this.segments,
      summaries: this.summaries,
    };
    this.deps.store.schedule(record);
  }
}
