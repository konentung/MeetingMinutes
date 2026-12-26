import type { WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "@meeting-minutes/shared";
import { MeetingRegistry } from "../services/meetingRegistry";
import type { MeetingSession } from "../services/meetingSession";
import type { SummaryProvider } from "../services/summaryProvider";

/**
 * 一條 WebSocket 連線同時只操作一場會議。Controller 只做訊息解析與分派，
 * 狀態都在 MeetingSession，斷線後由 MeetingRegistry 保管。
 */
export class MeetingController {
  private readonly registry: MeetingRegistry;

  constructor(summaryProvider: SummaryProvider, dataDir?: string) {
    this.registry = new MeetingRegistry(summaryProvider, dataDir);
  }

  handleConnection(socket: WebSocket): void {
    let session: MeetingSession | null = null;
    /** 每次開始、接回或關閉都加一，讓還在讀檔的舊接回作廢 */
    let generation = 0;
    const send = (message: ServerMessage): void => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
    };

    const sendResumeFailed = (meetingId: string): void => {
      send({ type: "meeting.resume_failed", meetingId, message: "無法開啟匯入的會議，請看後端 log" });
    };

    socket.on("message", async (raw) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        send({ type: "error", message: "無法解析的訊息" });
        return;
      }

      try {
        switch (message.type) {
          case "meeting.start":
            generation += 1;
            // 先卸下這條連線上的舊會議，避免它還在跑的整理結果送進新會議
            void session?.detach(send);
            session = this.registry.start(send);
            console.log(`[meeting] start ${session.meetingId}`);
            break;
          case "meeting.resume": {
            const current = ++generation;
            const resumed = await this.registry.resume(message.meetingId, message.active, send, (target) => {
              if (current !== generation) return false;
              // 目標載入後才卸下舊會議；同一場重連時不可把自己卸下
              if (session !== target) void session?.detach(send);
              session = target;
              return true;
            }, message.mustExist);
            if (resumed) console.log(`[meeting] resume ${message.meetingId} -> ${resumed.meetingId}`);
            else if (message.mustExist && current === generation) sendResumeFailed(message.meetingId);
            break;
          }
          case "transcript.segment":
            session?.addSegment(message.id, message.text, message.startSec, message.endSec);
            break;
          case "summary.request":
            if (!session) {
              send({ type: "error", message: "請先開始會議" });
              break;
            }
            await session.requestSummary(message.glossary ?? "");
            break;
          case "meeting.end":
            await session?.end();
            console.log(`[meeting] end ${session?.meetingId ?? "-"}`);
            break;
        }
      } catch (error) {
        console.error("[controller] 處理訊息失敗", error);
        if (message.type === "meeting.resume" && message.mustExist) {
          sendResumeFailed(message.meetingId);
          return;
        }
        send({ type: "error", message: "伺服器處理失敗，請看後端 log" });
      }
    });

    socket.on("close", () => {
      generation += 1;
      void session?.detach(send);
    });
  }
}
