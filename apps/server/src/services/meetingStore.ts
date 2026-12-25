import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
      await mkdir(this.dir, { recursive: true });
      const target = path.join(this.dir, `${record.meetingId}.json`);
      const tmp = `${target}.tmp`;
      // 先寫暫存檔再 rename，避免程式中途掛掉留下半截 JSON
      await writeFile(tmp, JSON.stringify(record, null, 2), "utf8");
      await rename(tmp, target);
    } catch (error) {
      console.error("[MeetingStore] 寫檔失敗", error);
    }
  }
}
