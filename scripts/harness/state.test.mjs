/** 狀態機測試：跳步、次數上限、依賴與審查後改檔都要擋下 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS, nextTask, transition } from "./state.mjs";

const TASKS = [
  { id: "a", depends_on: [] },
  { id: "b", depends_on: ["a"] },
  { id: "c", depends_on: [] },
];
const SHA = "sha-1";

/** 依序換狀態；每一步可寫成 "狀態" 或 ["狀態", options] */
function run(steps, state = {}, id = "a") {
  return steps.reduce((current, step) => {
    const [to, options] = Array.isArray(step) ? step : [step, {}];
    return transition(TASKS, current, id, to, { sha: SHA, ...options });
  }, state);
}

const TO_REVIEW = ["IN_PROGRESS", "VERIFYING", "REVIEWING"];
const OPEN_PR = ["PR_OPEN", { blockers: 0 }];

test("正常流程可以走到 DONE", () => {
  const state = run([...TO_REVIEW, OPEN_PR, "READY_FOR_HUMAN", ["DONE", { pr: 1 }]]);
  assert.equal(state.a.status, "DONE");
  assert.equal(state.a.pr, 1);
});

test("不能跳步", () => {
  assert.throws(() => run(["VERIFYING"]), /不能從 TODO/);
  assert.throws(() => run(["IN_PROGRESS", OPEN_PR]), /不能從 IN_PROGRESS/);
});

test("依賴合併前不能開工", () => {
  assert.throws(() => run(["IN_PROGRESS"], {}, "b"), /尚未合併/);
  const ready = run([...TO_REVIEW, OPEN_PR, "READY_FOR_HUMAN"]);
  assert.throws(() => run(["IN_PROGRESS"], ready, "b"), /尚未合併/);
  assert.equal(nextTask(TASKS, ready).id, "c");
  assert.equal(nextTask(TASKS, run([["DONE", { pr: 1 }]], ready)).id, "b");
});

test("一次只能跑一個任務", () => {
  assert.throws(() => run(["IN_PROGRESS"], run(["IN_PROGRESS"]), "c"), /一次只能跑一個/);
});

test("驗證重試超過上限要停止", () => {
  let state = run(["IN_PROGRESS", "VERIFYING"]);
  for (let i = 0; i < LIMITS.verifyRetries; i += 1) state = run(["RETRYING", "VERIFYING"], state);
  assert.throws(() => run(["RETRYING"], state), /verifyRetries 已達上限/);
  assert.equal(run([["NEEDS_HUMAN", { reason: "測試一直失敗" }]], state).a.status, "NEEDS_HUMAN");
});

test("最後一輪審查仍有問題時不能再修", () => {
  let state = run(TO_REVIEW);
  for (let i = 1; i < LIMITS.reviewRounds; i += 1) state = run(["REVIEW_FIXING", "VERIFYING", "REVIEWING"], state);
  assert.throws(() => run(["REVIEW_FIXING"], state), /reviewRounds 已達上限/);
  assert.equal(run([OPEN_PR], state).a.status, "PR_OPEN");
});

test("有未解問題或審查後改過內容，不能開 PR", () => {
  const state = run(TO_REVIEW);
  assert.throws(() => run(["PR_OPEN"], state), /P0\/P1 必須是 0/);
  assert.throws(() => run([["PR_OPEN", { blockers: 1 }]], state), /P0\/P1 必須是 0/);
  assert.throws(() => run([["PR_OPEN", { blockers: 0, sha: "sha-2" }]], state), /重新驗證與審查/);
});

test("CI 修復要重新驗證與審查，且有次數上限", () => {
  let state = run([...TO_REVIEW, OPEN_PR]);
  for (let i = 0; i < LIMITS.ciFixes; i += 1) {
    state = run(["CI_FIXING"], state);
    assert.throws(() => run([OPEN_PR], state), /不能從 CI_FIXING/);
    state = run(["VERIFYING", "REVIEWING", OPEN_PR], state);
  }
  assert.throws(() => run(["CI_FIXING"], state), /ciFixes 已達上限/);
});

test("停止與重新開工都要寫原因", () => {
  const state = run(["IN_PROGRESS"]);
  assert.throws(() => run(["NEEDS_HUMAN"], state), /--reason/);
  const stopped = run([["NEEDS_HUMAN", { reason: "規格不清楚" }]], state);
  assert.throws(() => run(["IN_PROGRESS"], stopped), /--reason/);
  assert.equal(run([["IN_PROGRESS", { reason: "使用者補充規格" }]], stopped).a.verifyRetries, 0);
});
