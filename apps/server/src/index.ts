import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express from "express";
import { WebSocketServer } from "ws";
import { MeetingController } from "./controllers/meetingController";
import { createRecordingHandler } from "./controllers/recordingController";
import { LocalTranscriber } from "./services/localTranscriber";
import { RecordingImporter } from "./services/recordingImporter";
import { PROVIDER_KEY_ENV, createSummaryProvider, readProviderName } from "./services/summaryProvider";

// .env 放在 repo 根目錄，不依賴啟動時的 cwd
const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, "../../../.env") });

const provider = readProviderName();
const requiredKey = PROVIDER_KEY_ENV[provider];
if (requiredKey && !process.env[requiredKey]) {
  console.warn(`[server] 尚未設定 ${requiredKey}，整理功能會失敗；請複製 .env.example 成 .env`);
}

const app = express();
app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/recordings", createRecordingHandler(new RecordingImporter({ transcriber: new LocalTranscriber() })));

const httpServer = createServer(app);
// 大檔案上傳可能超過預設的 5 分鐘
httpServer.requestTimeout = 60 * 60 * 1000;
const wss = new WebSocketServer({ server: httpServer, path: "/ws" });
const controller = new MeetingController(createSummaryProvider());
wss.on("connection", (socket) => controller.handleConnection(socket));

const port = Number(process.env.PORT ?? 3001);
httpServer.listen(port, () => {
  console.log(`[server] provider=${provider} http://localhost:${port}  ws://localhost:${port}/ws`);
});
