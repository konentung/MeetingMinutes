#!/usr/bin/env node
/**
 * Harness 狀態機：檢查任務能不能換到下一個狀態，並計算重試次數。
 * 次數上限由這支程式把關，不靠 Agent 自己記。狀態存在主要工作目錄的 .harness/state.json，不進版控。
 *
 * 用法：
 *   node scripts/harness/state.mjs show
 *   node scripts/harness/state.mjs next
 *   node scripts/harness/state.mjs to <task-id> <狀態> [--blockers N] [--reason 文字] [--pr N]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const LIMITS = { verifyRetries: 3, reviewRounds: 3, ciFixes: 2 };

const TRANSITIONS = {
  TODO: ["IN_PROGRESS", "DONE"],
  IN_PROGRESS: ["VERIFYING"],
  VERIFYING: ["RETRYING", "REVIEWING"],
  RETRYING: ["VERIFYING"],
  REVIEWING: ["REVIEW_FIXING", "PR_OPEN"],
  REVIEW_FIXING: ["VERIFYING"],
  PR_OPEN: ["CI_FIXING", "READY_FOR_HUMAN"],
  CI_FIXING: ["VERIFYING"],
  READY_FOR_HUMAN: ["IN_PROGRESS", "DONE"],
  NEEDS_HUMAN: ["IN_PROGRESS", "DONE"],
  DONE: [],
};

/** 不佔用執行名額的狀態；其他狀態同時只能有一個任務 */
const RESTING = new Set(["TODO", "READY_FOR_HUMAN", "NEEDS_HUMAN", "DONE"]);

const newCounters = () => ({ verifyRetries: 0, reviewRounds: 0, ciFixes: 0 });

export function entryOf(state, id) {
  return state[id] ?? { status: "TODO", ...newCounters(), history: [] };
}

function pendingDependencies(tasks, state, task) {
  return task.depends_on.filter((id) => entryOf(state, id).status !== "DONE");
}

/** 依 tasks.json 的順序，找出第一個依賴都已合併的待辦任務 */
export function nextTask(tasks, state) {
  return tasks.find((t) => entryOf(state, t.id).status === "TODO" && pendingDependencies(tasks, state, t).length === 0) ?? null;
}

/**
 * 回傳換狀態後的新 state，不合規則就丟出錯誤。
 * options.sha 是任務分支目前的 commit，用來確認開 PR 的內容就是審查過的內容。
 */
export function transition(tasks, state, id, to, options = {}) {
  const task = tasks.find((t) => t.id === id);
  if (!task) throw new Error(`tasks.json 沒有任務 ${id}`);
  const current = entryOf(state, id);
  const from = current.status;
  const stopping = to === "NEEDS_HUMAN" && from !== "DONE" && from !== "NEEDS_HUMAN";
  if (!stopping && !TRANSITIONS[from].includes(to)) throw new Error(`${id} 不能從 ${from} 換到 ${to}`);

  let next = { ...current, status: to };
  switch (to) {
    case "NEEDS_HUMAN":
      if (!options.reason) throw new Error("NEEDS_HUMAN 要用 --reason 說明原因");
      break;
    case "IN_PROGRESS": {
      const waiting = pendingDependencies(tasks, state, task);
      if (waiting.length > 0) throw new Error(`${id} 的依賴尚未合併：${waiting.join("、")}`);
      const busy = tasks.find((t) => t.id !== id && !RESTING.has(entryOf(state, t.id).status));
      if (busy) throw new Error(`${busy.id} 還在進行中，一次只能跑一個任務`);
      if (from !== "TODO" && !options.reason) throw new Error("重新開工要用 --reason 寫下使用者的指示");
      next = { ...next, ...newCounters() };
      break;
    }
    case "RETRYING":
      next.verifyRetries = increase(current, "verifyRetries");
      break;
    case "REVIEWING":
      if (!options.sha) throw new Error("找不到任務分支的 commit，不能開始審查");
      next.reviewRounds = increase(current, "reviewRounds");
      next.reviewedSha = options.sha;
      break;
    case "REVIEW_FIXING":
      if (current.reviewRounds >= LIMITS.reviewRounds) throw new Error(limitMessage("reviewRounds"));
      break;
    case "PR_OPEN":
      if (options.blockers !== 0) throw new Error("未解的 P0/P1 必須是 0，請用 --blockers 0 確認");
      if (options.sha !== current.reviewedSha) throw new Error("審查後又有新的 commit，必須重新驗證與審查");
      break;
    case "CI_FIXING":
      // CI 修復是新的一段修改，驗證與審查次數重新計算
      next = { ...next, verifyRetries: 0, reviewRounds: 0, ciFixes: increase(current, "ciFixes") };
      break;
    case "DONE":
      if (!options.pr) throw new Error("DONE 要用 --pr 附上已合併的 PR 編號");
      break;
  }
  if (options.pr) next.pr = options.pr;
  const record = { at: new Date().toISOString(), from, to };
  if (options.reason) record.reason = options.reason;
  next.history = [...current.history, record];
  return { ...state, [id]: next };
}

function limitMessage(key) {
  return `${key} 已達上限 ${LIMITS[key]}，請改為 NEEDS_HUMAN`;
}

function increase(entry, key) {
  if (entry[key] >= LIMITS[key]) throw new Error(limitMessage(key));
  return entry[key] + 1;
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function branchSha(task) {
  try {
    return git("rev-parse", "--verify", `refs/heads/${task.branch}`);
  } catch {
    return undefined;
  }
}

function readState(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

function toNumber(value, name) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`--${name} 要是非負整數`);
  return Number(value);
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { blockers: { type: "string" }, reason: { type: "string" }, pr: { type: "string" } },
  });
  // 在 worktree 裡執行時，也要讀寫主要工作目錄的同一份狀態
  const root = path.dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir"));
  const { tasks } = JSON.parse(readFileSync(path.join(root, "tasks.json"), "utf8"));
  const file = path.join(root, ".harness/state.json");
  const state = readState(file);
  const [command, id, to] = positionals;

  if (command === "show") {
    for (const t of tasks) {
      const e = entryOf(state, t.id);
      console.log(`${e.status.padEnd(16)} ${t.id}  驗證重試 ${e.verifyRetries}/${LIMITS.verifyRetries}  審查 ${e.reviewRounds}/${LIMITS.reviewRounds}  CI 修復 ${e.ciFixes}/${LIMITS.ciFixes}${e.pr ? `  PR #${e.pr}` : ""}`);
    }
  } else if (command === "next") {
    console.log(nextTask(tasks, state)?.id ?? "沒有可以開工的任務");
  } else if (command === "to" && id && to) {
    const task = tasks.find((t) => t.id === id);
    const updated = transition(tasks, state, id, to, {
      blockers: toNumber(values.blockers, "blockers"),
      pr: toNumber(values.pr, "pr"),
      reason: values.reason,
      sha: task && branchSha(task),
    });
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${JSON.stringify(updated, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
    console.log(`${id}：${entryOf(state, id).status} → ${to}`);
  } else {
    throw new Error("用法：state.mjs show | next | to <task-id> <狀態> [--blockers N] [--reason 文字] [--pr N]");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`[harness] ${error.message}`);
    process.exit(1);
  }
}
