import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, test, type TestContext } from "node:test";
import type { ServerMessage, Summary } from "@meeting-minutes/shared";
import { MeetingSession } from "./meetingSession";
import { MeetingStore } from "./meetingStore";
import type { SummarizeInput, SummarizeResult, SummaryProvider } from "./summaryProvider";

type State = Extract<ServerMessage, { type: "meeting.state" }>;

interface Call {
  input: SummarizeInput;
  succeed(): void;
  fail(): void;
}

/** 由測試決定何時完成或失敗的假供應商，並記錄輸入與同時進行的最大數量 */
class FakeProvider implements SummaryProvider {
  readonly calls: Call[] = [];
  maxActive = 0;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  summarize(input: SummarizeInput): Promise<SummarizeResult> {
    this.maxActive = Math.max(this.maxActive, ++this.active);
    return new Promise((resolve, reject) => {
      this.calls.push({
        input: structuredClone(input),
        succeed: () => {
          this.active--;
          resolve(fakeResult());
        },
        fail: () => {
          this.active--;
          reject(new Error("模型失敗"));
        },
      });
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  /** 等到第 count 次呼叫出現 */
  async call(count: number): Promise<Call> {
    while (this.calls.length < count) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    return this.calls[count - 1]!;
  }
}

function fakeResult(): SummarizeResult {
  const summary: Summary = {
    context: "測試摘要",
    topics: [],
    decisions: [],
    actionItems: [],
    openQuestions: [],
    lastProcessedSecond: 0,
  };
  return {
    summary,
    model: "fake",
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  };
}

/** 建立寫到暫存目錄的會議；存檔計時器改用假的，避免清理後又寫檔 */
async function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const dir = await mkdtemp(path.join(os.tmpdir(), "meeting-session-"));
  const provider = new FakeProvider();
  const store = new MeetingStore(dir);
  t.after(async () => {
    await store.flush();
    await rm(dir, { recursive: true, force: true });
  });
  const session = new MeetingSession({ summaryProvider: provider, store });
  return { session, provider, store };
}

/** 接上一條新連線，回傳當下的快照與之後收到的訊息 */
function connect(session: MeetingSession, active = true) {
  const messages: ServerMessage[] = [];
  const send = (message: ServerMessage): void => {
    messages.push(structuredClone(message));
  };
  session.attach(send, active);
  return { send, messages, state: messages[0] as State };
}

function inputTexts(input: SummarizeInput): string[] {
  return input.paragraphs.flatMap((p) => p.lines.map((l) => l.text));
}

beforeEach((t) => {
  // 預期中的失敗與用量紀錄不印到測試輸出
  const context = t as TestContext;
  context.mock.method(console, "log", () => {});
  context.mock.method(console, "error", () => {});
});

test("加入逐字稿、重連、結束會議都不會呼叫模型，只有 requestSummary 會", async (t) => {
  const { session, provider, store } = await setup(t);
  const first = connect(session);

  session.addSegment("a", "第一句", 0, 2);
  await session.detach(first.send);
  connect(session);
  session.addSegment("b", "第二句", 2, 4);
  await session.end();
  connect(session, false);

  const record = await store.load(session.meetingId);
  assert.ok(record);
  const restored = new MeetingSession({ summaryProvider: provider, store }, record);
  const resumed = connect(restored);
  restored.addSegment("c", "第三句", 4, 6);
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  await store.flush();

  assert.equal(resumed.state.segments.length, 2);
  assert.equal(provider.calls.length, 0);

  const running = restored.requestSummary("");
  assert.equal(provider.calls.length, 1);
  provider.calls[0]!.succeed();
  await running;
});

test("整理中再按多次只排一次，且使用最後一次的術語表", async (t) => {
  const { session, provider } = await setup(t);
  session.addSegment("a", "第一句", 0, 2);
  const running = session.requestSummary("術語一");

  session.addSegment("b", "第二句", 2, 4);
  // 排隊中的請求先不 await：排隊壞掉時要讓下面的斷言失敗，而不是卡住
  const queued = ["術語二", "術語三", "術語四"].map((g) => session.requestSummary(g));
  assert.equal(provider.calls.length, 1);

  provider.calls[0]!.succeed();
  const second = await provider.call(2);
  assert.equal(second.input.glossary, "術語四");
  assert.deepEqual(inputTexts(second.input), ["第一句", "第二句"]);
  // 即使第二次進行中又有新句子，沒再按就不會有第三次
  session.addSegment("c", "第三句", 4, 6);
  second.succeed();
  await Promise.all([running, ...queued]);

  assert.equal(provider.calls.length, 2);
  assert.equal(provider.maxActive, 1);
});

test("整理失敗後段落仍未整理，沒有新逐字稿也能重試", async (t) => {
  const { session, provider } = await setup(t);
  session.addSegment("a", "第一句", 0, 2);
  const failing = session.requestSummary("");
  provider.calls[0]!.fail();
  await failing;

  const { state } = connect(session);
  assert.equal(state.status, "idle");
  assert.equal(state.version, 0);
  assert.equal(state.paragraphs[0]!.summarized, false);

  const retry = session.requestSummary("");
  assert.equal(provider.calls.length, 2);
  assert.deepEqual(inputTexts(provider.calls[1]!.input), ["第一句"]);
  provider.calls[1]!.succeed();
  await retry;

  const after = connect(session).state;
  assert.equal(after.version, 1);
  assert.equal(after.paragraphs[0]!.summarized, true);
});

test("重複的逐字稿 id 只保留一筆，重連與讀回存檔後也一樣", async (t) => {
  const { session, provider, store } = await setup(t);
  const client = connect(session);
  session.addSegment("a", "第一句", 0, 2);
  session.addSegment("a", "第一句", 0, 2);
  assert.equal(client.messages.filter((m) => m.type === "transcript.accepted").length, 1);

  const running = session.requestSummary("");
  provider.calls[0]!.succeed();
  await running;
  await session.detach(client.send);
  connect(session);
  session.addSegment("a", "補送的句子", 0, 2);
  assert.deepEqual(connect(session).state.segments.map((s) => s.text), ["第一句"]);

  await store.flush();
  const record = await store.load(session.meetingId);
  assert.ok(record);
  const restored = new MeetingSession({ summaryProvider: provider, store }, record);
  restored.addSegment("a", "補送的句子", 0, 2);
  assert.deepEqual(connect(restored).state.segments.map((s) => s.text), ["第一句"]);
});
