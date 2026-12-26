import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Paragraph, SummaryVersion, TranscriptSegment } from "@meeting-minutes/shared";

export interface MeetingRecord {
  meetingId: string;
  startedAt: string;
  endedAt: string | null;
  paragraphs: Paragraph[];
  segments: TranscriptSegment[];
  summaries: SummaryVersion[];
}

function isSegment(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const segment = value as Record<string, unknown>;
  return (
    typeof segment.id === "string" &&
    typeof segment.paragraphId === "string" &&
    typeof segment.text === "string" &&
    Number.isFinite(segment.startSec) &&
    Number.isFinite(segment.endSec)
  );
}

function isParagraph(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const paragraph = value as Record<string, unknown>;
  return (
    typeof paragraph.id === "string" &&
    Number.isFinite(paragraph.index) &&
    Number.isFinite(paragraph.startSec) &&
    (paragraph.endSec === null || Number.isFinite(paragraph.endSec)) &&
    typeof paragraph.summarized === "boolean"
  );
}

/** 匯入的紀錄一定有段落與逐字稿，且每句都屬於某個段落；缺欄位或對不到代表檔案已損壞，開啟後再寫回會蓋掉原檔 */
export function isCompleteRecord(record: MeetingRecord | null, meetingId: string): boolean {
  if (
    record?.meetingId !== meetingId ||
    !Array.isArray(record.paragraphs) ||
    record.paragraphs.length === 0 ||
    !record.paragraphs.every(isParagraph) ||
    !Array.isArray(record.summaries) ||
    !Array.isArray(record.segments) ||
    record.segments.length === 0 ||
    !record.segments.every(isSegment)
  ) {
    return false;
  }
  const paragraphIds = new Set(record.paragraphs.map((p) => p.id));
  return record.segments.every((s) => paragraphIds.has(s.paragraphId));
}

/** 格式要符合 MeetingRegistry 接回時的檢查 */
export function createMeetingId(isoTime: string): string {
  return `${isoTime.slice(0, 10)}-${randomUUID().slice(0, 8)}`;
}

/**
 * 每場會議一個 JSON 檔。逐字稿每收到一句就排程寫入，確保就算從未按整理也一定有文字稿。
 */
export class MeetingStore {
  private readonly dir: string;
  private timer: NodeJS.Timeout | null = null;
  private pendingRecord: MeetingRecord | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../data/meetings"),
  ) {
    this.dir = dataDir;
  }

  /** 讀回一場會議；檔案不存在時回傳 null */
  async load(meetingId: string): Promise<MeetingRecord | null> {
    try {
      const text = await readFile(path.join(this.dir, `${meetingId}.json`), "utf8");
      return JSON.parse(text) as MeetingRecord;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** 寫入一場完整的會議並回報結果；失敗時丟出錯誤 */
  async save(record: MeetingRecord): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const target = path.join(this.dir, `${record.meetingId}.json`);
    const tmp = `${target}.tmp`;
    try {
      // 先寫暫存檔再 rename，避免程式中途掛掉留下半截 JSON
      await writeFile(tmp, JSON.stringify(record, null, 2), "utf8");
      await rename(tmp, target);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  /** 節流寫入：500ms 內多次呼叫只寫最後一次 */
  schedule(record: MeetingRecord): void {
    this.pendingRecord = record;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, 500);
  }

  /** 立即寫入。依序執行，避免兩次寫入搶同一個暫存檔 */
  flush(): Promise<void> {
    this.writing = this.writing.then(() => this.writePending());
    return this.writing;
  }

  private async writePending(): Promise<void> {
    const record = this.pendingRecord;
    if (!record) return;
    this.pendingRecord = null;
    try {
      await this.save(record);
    } catch (error) {
      console.error("[MeetingStore] 寫檔失敗", error);
    }
  }
}
