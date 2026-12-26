---
name: run-task
description: 執行 tasks.json 的一個任務：實作、驗證、審查、開 PR，做到等使用者驗收為止。
argument-hint: "[task-id]"
disable-model-invocation: true
---

# 執行一個任務

任務：`$ARGUMENTS`；沒有指定時用 `node scripts/harness/state.mjs next` 挑選。

你是總管，不直接改產品程式碼。先讀 `docs/HARNESS_RULES.md`。以下 `state` 代表 `node scripts/harness/state.mjs`，在主要工作目錄執行；它拒絕換狀態時，不可繞過。

「WorkPanel 移到某欄」依規則第 10 節執行。任何步驟轉成 `NEEDS_HUMAN` 時，都要把卡片移到「進行中」並寫明原因。

## 1. 開工

1. 執行 `git fetch origin`，並確認主要工作目錄在 `main`、沒有未提交的修改，再執行 `git pull --ff-only origin main`。不符合就停下來告訴使用者。
2. 執行 `state show`。對 `READY_FOR_HUMAN` 或 `NEEDS_HUMAN` 且有 PR 的任務，用 GitHub MCP 查詢；已合併的執行 `state to <id> DONE --pr <編號>`。
   再依 `state show` 核對 WorkPanel，補上先前沒同步成功的：`tasks.json` 的每個任務都要有卡片，欄位與 PR 連結要符合規則第 10 節。臨時修改從 GitHub 的 PR 清單（開著的與已合併的）找出分支不在 `tasks.json` 的，沒有卡片就補建；Draft 放「進行中」，其他開著的放「審核中」，已合併的放「完成」。WorkPanel 啟用前就合併的 PR #1～#4 不補。
3. 用一兩句告訴使用者要做哪個任務、會改哪裡。
4. 執行 `state to <id> IN_PROGRESS`。重新開工要加 `--reason "<使用者的指示>"`；上次中斷在其他狀態的任務，先執行 `state to <id> NEEDS_HUMAN --reason "執行中斷"`，問過使用者再重新開工。成功後 WorkPanel 移到「進行中」。
5. 執行 `git worktree add .claude/worktrees/<id> -b <branch> origin/main`，再到該目錄執行 `pnpm install --frozen-lockfile`。重新開工時沿用原本的 worktree 與分支。

## 2. 實作與驗證

1. 派工前先告訴使用者這次審查規劃用的模型、推理強度與理由（依規則第 6 節）。說完就繼續，不必等回覆；使用者要求調整時照使用者的。接著派 `implementer`，附上 worktree 絕對路徑與該任務的完整 JSON。
2. 執行 `state to <id> VERIFYING`，由你在 worktree 執行 `pnpm verify`，並確認 `git status --short` 沒有輸出。不要只相信子 Agent 的回報。
3. 失敗時執行 `state to <id> RETRYING`，把錯誤 log 交給 `fixer`，再回到上一步。

## 3. 審查

1. 執行 `state to <id> REVIEWING`。
2. 在主要工作目錄執行 `mkdir -p .harness/review`，寫入 `.harness/review/<id>-<輪數>-input.md`：該任務的完整 JSON；第二輪起再加上前一輪的審查結果與處理方式。
3. 在主要工作目錄用背景執行跑 Codex，等它結束：

   ```bash
   set -o pipefail
   rm -f .harness/review/<id>-<輪數>.md
   cat .claude/skills/run-task/review-prompt.md .harness/review/<id>-<輪數>-input.md \
     | codex exec -s read-only --ephemeral -m gpt-6.3-astra -c model_reasoning_effort='"<推理強度>"' \
         -C .claude/worktrees/<id> -o "$PWD/.harness/review/<id>-<輪數>.md" - \
     > .harness/review/<id>-<輪數>.log 2>&1
   ```

   結果必須有「P0/P1 數量」並逐項列出驗收條件才算完整。指令失敗，且 log 結尾 Codex CLI 自己的 `ERROR` 訊息指出額度用完（例如 `You’ve hit your usage limit`）或未登入時，直接改用 Claude 審查；log 裡引用的檔案內容不算。其他失敗、沒有結果或結果不完整時再跑一次；仍失敗就執行 `state to <id> NEEDS_HUMAN --reason "無法審查：..."`。沒有結果不可當成通過。

   改用 Claude 審查時，執行 `/code-review <推理強度> origin/main...<branch>`，不加 `--fix` 或 `--comment`，並在參數後面註明「不可讀取 `.env` 與 `data/`」。`/code-review` 拿不到任務資料，所以總管要再照 `review-prompt.md` 的檢查清單對 diff 逐項補查（驗收條件、不可違反的規則、測試作弊、`scope` 越界、`any` 與 `@ts-ignore`、資安與資料遺失），依規則第 6 節分級，把結果用同樣格式寫進 `.harness/review/<id>-<輪數>.md`，開頭寫「審查者：Claude」。第二輪起另外確認前一輪的問題已修好。Claude 也無法審查時，同樣轉成 `NEEDS_HUMAN`。
4. 讀 `.harness/review/<id>-<輪數>.md`，依規則核對分級，去掉沒有依據的項目。
5. 還有 P0/P1 時：
   - 執行 `state to <id> REVIEW_FIXING`，交給 `fixer`，再回到第 2 節第 2 步。
   - 輪數已達上限時，推分支並開 Draft PR，再執行 `state to <id> NEEDS_HUMAN --reason "..." --pr <編號>`，然後結束。

## 4. 開 PR 與 CI

1. 執行 `state to <id> PR_OPEN --blockers 0`。
2. 在 worktree 執行 `git push -u origin <branch>`。
3. 依 `.github/pull_request_template.md` 填寫內容，用 `mcp__github__create_pull_request` 開到 `main`。已經有 PR 時改用 `mcp__github__update_pull_request`。
   PR 開好後，WorkPanel 立刻移到「審核中」並附上 PR 連結，不必等 CI。
4. 用 `mcp__github__pull_request_read` 的 `get_check_runs` 確認 CI。剛推上去時可能還沒有結果；沒有結果不等於通過。
5. CI 失敗時執行 `state to <id> CI_FIXING`，在本機重現後交給 `fixer`，再回到第 2 節第 2 步。
   無法重現或超過上限時，把 PR 改成 Draft，再執行 `state to <id> NEEDS_HUMAN --reason "..." --pr <編號>`。

## 5. 交付

1. CI 通過後執行 `state to <id> READY_FOR_HUMAN --pr <編號>`。
2. 回報 PR 連結、驗證結果、審查輪數、P2 建議，使用者要驗收的步驟，以及 WorkPanel 卡片連結；沒有同步成功的要寫明。
3. 停下來，不合併，也不自動開始下一個任務。
4. 保留 worktree 到 PR 合併；合併後用 `git worktree remove` 移除，不加 `--force`。
