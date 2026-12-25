import { MeetingSession, type SendMessage } from "./meetingSession";
import { MeetingStore, type MeetingRecord } from "./meetingStore";
import type { SummaryProvider } from "./summaryProvider";

/** meetingId 會拿來組檔案路徑，格式不符就不讀檔 */
const MEETING_ID_PATTERN = /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/;

/**
 * 依 meetingId 保管會議，讓斷線重連的前端接回同一場。
 * 單人本機使用，會議數量很少，所以留在記憶體直到程式結束。
 */
export class MeetingRegistry {
  private readonly sessions = new Map<string, MeetingSession>();

  constructor(private readonly summaryProvider: SummaryProvider) {}

  start(client: SendMessage): MeetingSession {
    return this.open(client, true, new MeetingStore());
  }

  /** 依序找記憶體、存檔；都找不到就開新的一場，由前端把手上的逐字稿補送過來 */
  async resume(meetingId: string, active: boolean, client: SendMessage): Promise<MeetingSession> {
    const store = new MeetingStore();
    const record = this.sessions.has(meetingId) ? null : await this.loadRecord(store, meetingId);
    // 讀檔期間可能已有另一條連線接回同一場，所以讀完再查一次記憶體
    const existing = this.sessions.get(meetingId);
    if (existing) {
      existing.attach(client, active);
      return existing;
    }
    return this.open(client, active, store, record ?? undefined);
  }

  private open(client: SendMessage, active: boolean, store: MeetingStore, record?: MeetingRecord): MeetingSession {
    const session = new MeetingSession({ summaryProvider: this.summaryProvider, store }, record);
    this.sessions.set(session.meetingId, session);
    session.attach(client, active);
    return session;
  }

  private async loadRecord(store: MeetingStore, meetingId: string): Promise<MeetingRecord | null> {
    if (!MEETING_ID_PATTERN.test(meetingId)) return null;
    try {
      return await store.load(meetingId);
    } catch (error) {
      // 檔案讀不出來時改開新的一場，不覆蓋原檔
      console.error(`[meeting] 讀取 ${meetingId} 失敗`, error);
      return null;
    }
  }
}
