import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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
  return { connect, importOne, pending, dataDir };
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

test("mustExist 讀不到匯入的會議時回報失敗，不建立會議也不卸下原會議", async (t) => {
  const { connect, dataDir } = await setup(t);
  t.mock.method(console, "error", () => {});
  const socket = connect();
  socket.push({ type: "meeting.start" });
  const broken = "2026-01-01-0000000b";
  const empty = "2026-01-01-0000000c";
  await writeFile(path.join(dataDir, `${broken}.json`), "{");
  await writeFile(path.join(dataDir, `${empty}.json`), "{}");

  for (const meetingId of ["2026-01-01-0000000a", broken, empty]) {
    const before = socket.received.length;
    socket.push({ type: "meeting.resume", meetingId, active: false, mustExist: true });
    await waitFor(() => socket.received.length > before);
    const reply = socket.received.at(-1)!;
    assert.equal(reply.type, "meeting.resume_failed");
    assert.equal(reply.type === "meeting.resume_failed" && reply.meetingId, meetingId);
  }

  assert.equal(socket.states().length, 1);
  socket.push({ type: "transcript.segment", id: "still", text: "原會議", startSec: 0, endSec: 1 });
  await waitFor(() => socket.received.some((m) => m.type === "transcript.accepted"));
  assert.ok(!(await readdir(dataDir)).includes("2026-01-01-0000000a.json"));
});

test("mustExist 紀錄不完整時回報失敗，原檔內容不變", async (t) => {
  const { connect, dataDir } = await setup(t);
  const socket = connect();
  const meetingId = "2026-01-01-0000000d";
  const file = path.join(dataDir, `${meetingId}.json`);
  const segment = { id: "a", paragraphId: "p", text: "句子", startSec: 0, endSec: 1 };
  const paragraph = { id: "p", index: 0, startSec: 0, endSec: null, summarized: false };
  const complete = { meetingId, paragraphs: [paragraph], segments: [segment], summaries: [] };
  const badParagraphs = [
    null,
    { ...paragraph, id: 1 },
    { ...paragraph, index: "0" },
    { ...paragraph, startSec: "0" },
    { ...paragraph, endSec: "1" },
    { ...paragraph, endSec: undefined },
    { ...paragraph, summarized: "false" },
  ];
  const incomplete = [
    { meetingId },
    { ...complete, segments: undefined },
    { ...complete, segments: [] },
    { ...complete, segments: [{ ...segment, startSec: "0" }] },
    { ...complete, segments: [null] },
    { ...complete, paragraphs: undefined },
    { ...complete, summaries: {} },
    { ...complete, paragraphs: [] },
    ...badParagraphs.map((bad) => ({ ...complete, paragraphs: [bad] })),
    { ...complete, segments: [{ ...segment, paragraphId: "missing" }] },
    { ...complete, segments: [segment, { ...segment, id: "b", paragraphId: "missing" }] },
  ];

  for (const record of incomplete) {
    const content = JSON.stringify(record);
    await writeFile(file, content);
    const before = socket.received.length;
    socket.push({ type: "meeting.resume", meetingId, active: false, mustExist: true });
    await waitFor(() => socket.received.length > before);
    assert.equal(socket.received.at(-1)!.type, "meeting.resume_failed", content);
    socket.push({ type: "meeting.end" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(await readFile(file, "utf8"), content);
  }
  assert.equal(socket.states().length, 0);

  // 同一份樣本在沒有損壞時要能開啟，確認上面的失敗來自損壞的欄位
  await writeFile(file, JSON.stringify(complete));
  socket.push({ type: "meeting.resume", meetingId, active: false, mustExist: true });
  await waitFor(() => socket.states().length === 1);
  assert.deepEqual(socket.states()[0]!.segments, [segment]);
});

test("一般重連找不到會議時仍開新的一場", async (t) => {
  const { connect } = await setup(t);
  const socket = connect();
  socket.push({ type: "meeting.resume", meetingId: "2026-01-01-0000000a", active: true });
  await waitFor(() => socket.states().length === 1);
  assert.notEqual(socket.states()[0]!.meetingId, "2026-01-01-0000000a");
});

test("切換會議後才完成的整理結果仍存回舊會議", async (t) => {
  const { connect, importOne, pending, dataDir } = await setup(t);
  const socket = connect();
  socket.push({ type: "meeting.start" });
  const oldId = socket.states()[0]!.meetingId;
  socket.push({ type: "transcript.segment", id: "a", text: "舊句子", startSec: 0, endSec: 1 });
  socket.push({ type: "summary.request", glossary: "" });
  const { meetingId } = await importOne();
  socket.push({ type: "meeting.resume", meetingId, active: false, mustExist: true });
  await waitFor(() => socket.states().length === 2);
  pending[0]!(fakeResult);

  const contextOf = async (id: string): Promise<string | undefined> => {
    const text = await readFile(path.join(dataDir, `${id}.json`), "utf8").catch(() => "{}");
    return (JSON.parse(text) as { summaries?: { summary: { context: string } }[] }).summaries?.[0]?.summary.context;
  };
  while ((await contextOf(oldId)) !== "舊會議") await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(await contextOf(meetingId), undefined);
});
