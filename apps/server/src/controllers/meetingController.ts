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

  constructor(summaryProvider: SummaryProvider) {
    this.registry = new MeetingRegistry(summaryProvider);
  }

  handleConnection(socket: WebSocket): void {
    let session: MeetingSession | null = null;
    const send = (message: ServerMessage): void => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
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
            // 先卸下這條連線上的舊會議，避免它還在跑的整理結果送進新會議
            void session?.detach(send);
            session = this.registry.start(send);
            console.log(`[meeting] start ${session.meetingId}`);
            break;
          case "meeting.resume":
            session = await this.registry.resume(message.meetingId, message.active, send);
            console.log(`[meeting] resume ${message.meetingId} -> ${session.meetingId}`);
            break;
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
        send({ type: "error", message: "伺服器處理失敗，請看後端 log" });
      }
    });

    socket.on("close", () => {
      void session?.detach(send);
    });
  }
}
