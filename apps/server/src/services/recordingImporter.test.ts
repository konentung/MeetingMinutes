import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeEach, test, type TestContext } from "node:test";
import express from "express";
import { createRecordingHandler, isLocalRequest } from "../controllers/recordingController";
import { ffmpegArgs, runProcess, type TranscribedLine, type Transcriber } from "./localTranscriber";
import type { MeetingRecord } from "./meetingStore";
import { RecordingImporter, tidySpacing } from "./recordingImporter";

const LINES: TranscribedLine[] = [{ startSec: 1.5, endSec: 3.25, text: "大家好 ，我們開始" }];
const ORIGIN = "http://localhost:5173";

/** 由測試決定行為的假辨識器 */
class FakeTranscriber implements Transcriber {
  calls = 0;
  run: (signal: AbortSignal) => Promise<TranscribedLine[]> = async () => LINES;

  transcribe(_input: string, _workDir: string, signal: AbortSignal): Promise<TranscribedLine[]> {
    this.calls++;
    return this.run(signal);
  }
}

/** 暫存目錄與資料目錄都在測試專用的資料夾裡 */
async function setup(t: TestContext, maxBytes?: number) {
  const root = await mkdtemp(path.join(os.tmpdir(), "recording-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tmpRoot = path.join(root, "tmp");
  const dataDir = path.join(root, "data");
  await mkdir(tmpRoot);
  const transcriber = new FakeTranscriber();
  const importer = new RecordingImporter({ transcriber, tmpRoot, dataDir, ...(maxBytes && { maxBytes }) });
  return { root, tmpRoot, dataDir, transcriber, importer };
}

function source(text = "media"): Readable {
  return Readable.from([Buffer.from(text)], { objectMode: false });
}

const signal = (): AbortSignal => new AbortController().signal;

async function serve(t: TestContext, importer: RecordingImporter): Promise<number> {
  const app = express();
  app.post("/api/recordings", createRecordingHandler(importer));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

function post(port: number, body: Buffer, origin?: string, chunked = false) {
  return new Promise<{ status: number; body: { meetingId?: string; error?: string } }>((resolve, reject) => {
    const headers: Record<string, string | number> = origin ? { origin } : {};
    if (!chunked) headers["content-length"] = body.length;
    const req = request({ port, host: "127.0.0.1", method: "POST", path: "/api/recordings", headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function waitFor(check: () => Promise<boolean> | boolean): Promise<void> {
  while (!(await check())) await new Promise((resolve) => setTimeout(resolve, 10));
}

beforeEach((t) => {
  (t as TestContext).mock.method(console, "error", () => {});
});

test("只接受 loopback 連線與本機網頁的 Origin", () => {
  assert.equal(isLocalRequest("127.0.0.1", ORIGIN), true);
  assert.equal(isLocalRequest("::1", "http://127.0.0.1:5173"), true);
  assert.equal(isLocalRequest("::ffff:127.0.0.1", ORIGIN), true);
  assert.equal(isLocalRequest("192.168.1.5", ORIGIN), false);
  assert.equal(isLocalRequest(undefined, ORIGIN), false);
  assert.equal(isLocalRequest("127.0.0.1", undefined), false);
  assert.equal(isLocalRequest("127.0.0.1", "null"), false);
  assert.equal(isLocalRequest("127.0.0.1", "http://localhost.example.com"), false);
});

test("Origin 不符或沒有 Origin 回 403，不寫任何檔案", async (t) => {
  const { importer, transcriber, tmpRoot } = await setup(t);
  const port = await serve(t, importer);
  const body = Buffer.alloc(4 * 1024 * 1024);
  assert.equal((await post(port, Buffer.from("x"))).status, 403);
  assert.equal((await post(port, Buffer.from("x"), "https://example.com")).status, 403);
  // 大檔案提早拒絕也要收得到回應或直接斷線，不可卡住
  await post(port, body, "https://example.com").then(
    (result) => assert.equal(result.status, 403),
    (error: NodeJS.ErrnoException) => assert.match(error.code ?? "", /EPIPE|ECONNRESET/),
  );
  assert.equal(transcriber.calls, 0);
  assert.deepEqual(await readdir(tmpRoot), []);
});

test("超過上限回 413，空檔回 400，之後仍可匯入", async (t) => {
  const { importer, transcriber, tmpRoot } = await setup(t, 1024);
  const port = await serve(t, importer);
  const big = Buffer.alloc(4 * 1024 * 1024);
  assert.equal((await post(port, big, ORIGIN)).status, 413);
  assert.equal((await post(port, big, ORIGIN, true)).status, 413);
  assert.equal((await post(port, Buffer.alloc(0), ORIGIN)).status, 400);
  assert.equal((await post(port, Buffer.alloc(0), ORIGIN, true)).status, 400);
  assert.equal(transcriber.calls, 0);
  assert.deepEqual(await readdir(tmpRoot), []);
  assert.equal((await post(port, Buffer.alloc(1024), ORIGIN)).status, 201);
});

test("成功後存成已結束的會議，確定寫入才回傳 meetingId，並清掉暫存", async (t) => {
  const { importer, dataDir, tmpRoot } = await setup(t);
  const port = await serve(t, importer);
  const result = await post(port, Buffer.from("media"), ORIGIN);
  assert.equal(result.status, 201);
  assert.match(result.body.meetingId!, /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/);
  const record = JSON.parse(await readFile(path.join(dataDir, `${result.body.meetingId}.json`), "utf8")) as MeetingRecord;
  assert.ok(record.endedAt);
  assert.equal(record.summaries.length, 0);
  assert.deepEqual(
    record.segments.map(({ text, startSec, endSec, paragraphId }) => ({ text, startSec, endSec, paragraphId })),
    [{ text: "大家好，我們開始", startSec: 1.5, endSec: 3.25, paragraphId: record.paragraphs[0]!.id }],
  );
  assert.deepEqual(await readdir(tmpRoot), []);
});

test("會議開始時間與日期 id 取匯入開始的當下", async (t) => {
  const { importer, transcriber, dataDir } = await setup(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T23:50:00.000Z") });
  transcriber.run = async () => {
    t.mock.timers.setTime(Date.parse("2026-01-02T00:40:00.000Z"));
    return LINES;
  };
  const { meetingId } = await importer.import(source(), Number.NaN, signal());
  const record = JSON.parse(await readFile(path.join(dataDir, `${meetingId}.json`), "utf8")) as MeetingRecord;
  assert.equal(record.startedAt, "2026-01-01T23:50:00.000Z");
  assert.equal(record.endedAt, "2026-01-02T00:40:00.000Z");
  assert.ok(meetingId.startsWith("2026-01-01-"));
});

test("寫入失敗要回報錯誤", async (t) => {
  const { importer, dataDir, tmpRoot } = await setup(t);
  await writeFile(dataDir, "這是檔案，不能當資料夾");
  await assert.rejects(importer.import(source(), Number.NaN, signal()), { status: 500, message: /寫入失敗/ });
  assert.deepEqual(await readdir(tmpRoot), []);
});

test("辨識失敗或沒有文字時不建立會議，清掉暫存", async (t) => {
  const { importer, transcriber, dataDir, tmpRoot } = await setup(t);
  transcriber.run = async () => {
    throw new Error("壞掉");
  };
  await assert.rejects(importer.import(source(), Number.NaN, signal()), /壞掉/);
  transcriber.run = async () => [{ startSec: 0, endSec: 1, text: "  " }];
  await assert.rejects(importer.import(source(), Number.NaN, signal()), { status: 422 });
  assert.deepEqual(await readdir(tmpRoot), []);
  await assert.rejects(readdir(dataDir), { code: "ENOENT" });
});

test("同時只處理一個匯入；連線中斷時停止辨識並清掉暫存", async (t) => {
  const { importer, transcriber, dataDir, tmpRoot } = await setup(t);
  let stopped = false;
  transcriber.run = (abortSignal) =>
    new Promise((_, reject) => {
      abortSignal.addEventListener("abort", () => {
        stopped = true;
        reject(abortSignal.reason);
      });
    });
  const port = await serve(t, importer);
  const first = request({ port, host: "127.0.0.1", method: "POST", path: "/api/recordings", headers: { origin: ORIGIN } });
  first.on("error", () => {});
  first.end("media");
  await waitFor(() => transcriber.calls === 1);

  assert.equal((await post(port, Buffer.from("media"), ORIGIN)).status, 409);
  first.destroy();
  await waitFor(async () => stopped && (await readdir(tmpRoot)).length === 0);
  await assert.rejects(readdir(dataDir), { code: "ENOENT" });

  transcriber.run = async () => LINES;
  assert.equal((await post(port, Buffer.from("media"), ORIGIN)).status, 201);
});

test("上傳到一半中斷也會清掉暫存", async (t) => {
  const { importer, transcriber, tmpRoot } = await setup(t);
  const port = await serve(t, importer);
  const req = request({
    port,
    host: "127.0.0.1",
    method: "POST",
    path: "/api/recordings",
    headers: { origin: ORIGIN, "content-length": 1000 },
  });
  req.on("error", () => {});
  req.write("部分內容");
  await waitFor(async () => (await readdir(tmpRoot)).length === 1);
  req.destroy();
  await waitFor(async () => (await readdir(tmpRoot)).length === 0);
  assert.equal(transcriber.calls, 0);
});

test("整理中文空格，保留英文單字間的空格", () => {
  assert.equal(tidySpacing("大家好 ，我們開始今天 的會議 。"), "大家好，我們開始今天的會議。");
  assert.equal(tidySpacing("由小明負責部署 API的文件"), "由小明負責部署 API的文件");
  assert.equal(tidySpacing(" use the new API ， 「 好 」 "), "use the new API，「好」");
});

test("ffmpeg 只讀本機檔案與指定格式", () => {
  const args = ffmpegArgs("/tmp/x/input", "/tmp/x/audio.wav");
  assert.equal(args[args.indexOf("-protocol_whitelist") + 1], "file");
  const formats = args[args.indexOf("-format_whitelist") + 1]!.split(",");
  for (const playlist of ["hls", "concat", "dash"]) assert.ok(!formats.includes(playlist));
  assert.ok(args.indexOf("-protocol_whitelist") < args.indexOf("-i"));
});

test("取消時停止子程序", async () => {
  const abort = new AbortController();
  const running = runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], abort.signal);
  setTimeout(() => abort.abort(), 50);
  await assert.rejects(running, { name: "AbortError" });
});
