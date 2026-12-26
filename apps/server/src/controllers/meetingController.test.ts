import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeEach, test, type TestContext } from "node:test";
import type { ClientMessage, ServerMessage } from "@meeting-minutes/shared";
import type { WebSocket } from "ws";
import { RecordingImporter } from "../services/recordingImporter";
import type { SummarizeResult, SummaryProvider } from "../services/summaryProvider";
import { MeetingController } from "./meetingController";

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly received: ServerMessage[] = [];

  send(data: string): void {
    this.received.push(JSON.parse(data) as ServerMessage);
  }

  push(message: ClientMessage): void {
    this.emit("message", JSON.stringify(message));
  }

  states() {
    return this.received.filter((m) => m.type === "meeting.state");
  }
}

async function waitFor(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setTimeout(resolve, 10));
}

async function setup(t: TestContext) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "controller-test-"));
  // 等節流寫入做完再刪目錄
  t.after(async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await rm(dataDir, { recursive: true, force: true });
  });
  const pending: Array<(result: SummarizeResult) => void> = [];
  const provider: SummaryProvider = { summarize: () => new Promise((resolve) => pending.push(resolve)) };
  const controller = new MeetingController(provider, dataDir);
  const connect = (): FakeSocket => {
    const socket = new FakeSocket();
    controller.handleConnection(socket as unknown as WebSocket);
    return socket;
  };
  const importer = new RecordingImporter({
    dataDir,
    transcriber: { transcribe: async () => [{ startSec: 0, endSec: 1, text: "匯入的句子" }] },
  });
  const importOne = () =>
    importer.import(Readable.from([Buffer.from("x")], { objectMode: false }), 1, new AbortController().signal);
  return { connect, importOne, pending };
}

const fakeResult: SummarizeResult = {
  summary: { context: "舊會議", topics: [], decisions: [], actionItems: [], openQuestions: [], lastProcessedSecond: 1 },
  model: "fake",
  usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
};

beforeEach((t) => {
  (t as TestContext).mock.method(console, "log", () => {});
});

test("匯入與開啟匯入的會議不會呼叫模型", async (t) => {
  const { connect, importOne, pending } = await setup(t);
  const socket = connect();
  const { meetingId } = await importOne();
  socket.push({ type: "meeting.resume", meetingId, active: false });
  await waitFor(() => socket.states().length === 1);
  socket.push({ type: "meeting.end" });

  const state = socket.states()[0]!;
  assert.equal(state.meetingId, meetingId);
  assert.deepEqual(state.segments.map((s) => s.text), ["匯入的句子"]);
  assert.equal(pending.length, 0);
});

test("切換會議後，舊會議的整理結果不會送到這條連線", async (t) => {
  const { connect, importOne, pending } = await setup(t);
  const socket = connect();
  socket.push({ type: "meeting.start" });
  socket.push({ type: "transcript.segment", id: "a", text: "舊句子", startSec: 0, endSec: 1 });
  socket.push({ type: "summary.request", glossary: "" });
  const { meetingId } = await importOne();
  socket.push({ type: "meeting.resume", meetingId, active: false });
  await waitFor(() => socket.states().length === 2);

  const before = socket.received.length;
  pending[0]!(fakeResult);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(socket.received.length, before);
});

test("重連同一場會議時不會把自己卸下", async (t) => {
  const { connect, importOne } = await setup(t);
  const socket = connect();
  const { meetingId } = await importOne();
  socket.push({ type: "meeting.resume", meetingId, active: false });
  await waitFor(() => socket.states().length === 1);
  socket.push({ type: "meeting.resume", meetingId, active: false });
  await waitFor(() => socket.states().length === 2);
  socket.push({ type: "transcript.segment", id: "late", text: "補送", startSec: 1, endSec: 2 });
  await waitFor(() => socket.received.some((m) => m.type === "transcript.accepted"));
});

test("讀檔期間連線已關閉時，不可搶走新連線的會議", async (t) => {
  const { connect, importOne } = await setup(t);
  const { meetingId } = await importOne();
  const stale = connect();
  stale.push({ type: "meeting.resume", meetingId, active: false });
  stale.emit("close");
  const fresh = connect();
  fresh.push({ type: "meeting.resume", meetingId, active: false });
  await waitFor(() => fresh.states().length === 1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  fresh.push({ type: "transcript.segment", id: "b", text: "新句子", startSec: 1, endSec: 2 });
  await waitFor(() => fresh.received.some((m) => m.type === "transcript.accepted"));
  assert.equal(stale.states().length, 0);
});
