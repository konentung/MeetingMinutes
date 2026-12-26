import { randomUUID } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import type { Paragraph, TranscriptSegment } from "@meeting-minutes/shared";
import { ImportError } from "./importError";
import type { TranscribedLine, Transcriber } from "./localTranscriber";
import { MeetingStore, createMeetingId, type MeetingRecord } from "./meetingStore";

export const MAX_RECORDING_BYTES = 8 * 1024 ** 3;

/** 全形標點，前後的空格一律多餘 */
const CJK_PUNCTUATION = "\\u3001-\\u303F\\uFF01\\uFF08\\uFF09\\uFF0C\\uFF0E\\uFF1A\\uFF1B\\uFF1F";
const EXTRA_SPACE = new RegExp(
  `(?<=[${CJK_PUNCTUATION}])\\s+|\\s+(?=[${CJK_PUNCTUATION}])|(?<=\\p{Script=Han})\\s+(?=\\p{Script=Han})`,
  "gu",
);

/** 去掉辨識結果裡中文字與中文標點之間多餘的空格；英文單字之間保留 */
export function tidySpacing(text: string): string {
  return text.trim().replace(EXTRA_SPACE, "");
}

interface ImporterDeps {
  transcriber: Transcriber;
  /** 以下三項省略時用正式設定 */
  dataDir?: string;
  tmpRoot?: string;
  maxBytes?: number;
}

/**
 * 匯入流程：收檔到暫存目錄、辨識、存成一場已結束的會議。
 * 同時只處理一個；這裡不接觸 SummaryProvider。
 */
export class RecordingImporter {
  private busy = false;

  constructor(private readonly deps: ImporterDeps) {}

  /** declaredBytes 是請求宣告的大小，未宣告時傳 NaN */
  async import(source: Readable, declaredBytes: number, signal: AbortSignal): Promise<{ meetingId: string }> {
    if (this.busy) throw new ImportError(409, "另一個檔案正在匯入，請等它完成");
    this.checkSize(declaredBytes);
    this.busy = true;
    const startedAt = new Date().toISOString();
    let workDir: string | null = null;
    try {
      workDir = await mkdtemp(path.join(this.deps.tmpRoot ?? os.tmpdir(), "meeting-import-"));
      const input = path.join(workDir, "input");
      await this.receive(source, input, signal);
      const lines = await this.deps.transcriber.transcribe(input, workDir, signal);
      signal.throwIfAborted();
      return { meetingId: await this.save(lines, startedAt) };
    } finally {
      try {
        if (workDir) await rm(workDir, { recursive: true, force: true });
      } finally {
        this.busy = false;
      }
    }
  }

  private checkSize(bytes: number): void {
    if (bytes > (this.deps.maxBytes ?? MAX_RECORDING_BYTES)) throw new ImportError(413, "檔案超過 8GB 上限");
  }

  /** 邊收邊寫。失敗時不 destroy source，呼叫端才能把錯誤回給對方 */
  private async receive(source: Readable, target: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const stop = (): void => {
      source.destroy(new Error("匯入已取消"));
    };
    signal.addEventListener("abort", stop, { once: true });
    const file = await open(target, "w", 0o600);
    try {
      let received = 0;
      for await (const chunk of source.iterator({ destroyOnReturn: false })) {
        const buffer = chunk as Buffer;
        received += buffer.length;
        this.checkSize(received);
        await file.writeFile(buffer);
      }
      signal.throwIfAborted();
      if (received === 0) throw new ImportError(400, "檔案是空的");
    } finally {
      signal.removeEventListener("abort", stop);
      await file.close();
    }
  }

  private async save(lines: TranscribedLine[], startedAt: string): Promise<string> {
    const paragraph: Paragraph = { id: randomUUID(), index: 0, startSec: 0, endSec: null, summarized: false };
    const segments: TranscriptSegment[] = lines
      .map(({ startSec, endSec, text }) => ({
        id: randomUUID(),
        paragraphId: paragraph.id,
        text: tidySpacing(text),
        startSec,
        endSec,
      }))
      .filter((segment) => segment.text);
    if (segments.length === 0) throw new ImportError(422, "辨識不到任何文字，請確認檔案裡有清楚的中文語音");

    const record: MeetingRecord = {
      meetingId: createMeetingId(startedAt),
      startedAt,
      endedAt: new Date().toISOString(),
      paragraphs: [paragraph],
      segments,
      summaries: [],
    };
    try {
      await new MeetingStore(this.deps.dataDir).save(record);
    } catch (error) {
      console.error("[import] 寫檔失敗", error);
      throw new ImportError(500, "逐字稿寫入失敗，請確認磁碟空間與資料夾權限");
    }
    return record.meetingId;
  }
}
