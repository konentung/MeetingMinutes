# Harness 運作規則

讓 Claude 依固定流程完成任務：實作、驗證、審查、開 PR，最後由使用者驗收並合併。
執行步驟見 `.claude/skills/run-task/SKILL.md`，產品規格見 `docs/spec.md`，任務清單見 `tasks.json`。

## 1. 基本原則

- **一個項目一個分支、一個 PR。** 沒有列在 `tasks.json` 的臨時修改也一樣：開分支、驗證、審查，再開 PR。
- 開 PR 前一定要先審查，未解的 P0/P1 必須是 0。
- 合併只能由使用者做。
- 一次只跑一個任務。

## 2. 角色

| 角色 | 負責 | 不可以 |
|---|---|---|
| 使用者 | 確認規格與任務、驗收畫面與摘要品質、合併 PR | |
| 總管（主對話） | 挑任務、建 worktree、派工、更新狀態與 WorkPanel、推分支、開 PR | 改產品程式碼 |
| `implementer` | 完成一個任務與對應測試 | 改任務範圍以外的檔案 |
| `fixer` | 依失敗 log 或 P0/P1 清單找出原因並修正 | 順手重構、處理 P2 |
| Codex（GPT 模型） | 讀 diff 與相關程式，輸出問題清單；在唯讀 sandbox 執行 | 改檔 |
| Claude `/code-review` | Codex 因額度或登入問題無法執行時代替審查 | 改檔 |

## 3. Git

- 遠端：`https://github.com/konentung/MeetingMinutes.git`，主分支 `main`。
- 每個任務從最新的 `origin/main` 建立分支與 worktree，位置是 `.claude/worktrees/<task-id>`。
- 分支名 `<type>/<簡短英文-kebab-case>`；commit 與 PR 標題用 Conventional Commits，不加 Claude 署名。
- 任務分支可以自動 commit 與 push，不必逐次詢問。
- worktree 不複製 `.env`。後端連接埠預設是 3001，同時只能有一個 worktree 啟動 App。
- PR 用 GitHub MCP 開，其他 Git 操作用 `git`，不用 `gh`。

## 4. 任務狀態

```text
TODO → IN_PROGRESS → VERIFYING → REVIEWING → PR_OPEN → READY_FOR_HUMAN → DONE
                      ↑    ↓        ↓           ↓
                      │ RETRYING  REVIEW_FIXING  CI_FIXING
                      └────┴────────┴───────────┘
任何階段超過上限或無法繼續 → NEEDS_HUMAN
```

狀態一律用 `node scripts/harness/state.mjs` 更新，不可手動改 `.harness/state.json`。跳步或超過上限時程式會拒絕。

| 上限 | 次數 | 超過時 |
|---|---|---|
| 本機驗證重試 | 3 | 停止，回報錯誤 |
| 審查輪數 | 3 | 開 Draft PR，列出未解問題 |
| CI 修復 | 2 | PR 改成 Draft，回報錯誤 |

- `DONE` 指 PR 已合併進 `main`。依賴的任務還沒 `DONE`，後面的任務就不能開工。
- 每次修改後都要從 `VERIFYING` 重新走，包括修 CI；審查後又有新 commit，就不能直接開 PR。
- 每次進入 `CI_FIXING`，驗證與審查次數重新計算。
- 狀態檔遺失時，依 GitHub 上已合併的 PR 補記 `DONE`。

## 5. 驗證

- 指令是 `pnpm verify`（typecheck、test、build），CI 跑同一個指令。
- MCP 讀不到 CI log。CI 失敗時先在本機重現；重現不了就轉 `NEEDS_HUMAN`，不要猜。
- 測試與 Agent 都不可呼叫真的 LLM，一律用假的 `SummaryProvider`。
- 畫面、語音辨識與摘要品質由使用者驗收。PR 只列驗收步驟，不可寫成已通過。

## 6. 審查

每一輪預設由 Codex CLI 用 GPT 模型審查；Codex 因額度或登入問題無法執行時，那一輪改用 Claude 的 `/code-review`。第二輪起要附上前一輪的問題，確認已修好，且修正沒有帶來新問題。

- 審查指示在 `.claude/skills/run-task/review-prompt.md`，執行指令在 `SKILL.md` 第 3 節。沒有列在 `tasks.json` 的臨時修改也用同一套指令與輪數上限：`-C` 指向該分支的 worktree，檔名的 `<id>` 用分支名並把 `/` 換成 `-`，任務 JSON 改成寫明目的、範圍與驗收條件。`state.mjs` 不接受臨時修改，所以不換狀態；輪數由總管記錄並寫進 PR，兩種審查都無法執行時直接停下來找使用者。
- 模型固定用 `gpt-6.3-astra`，不跟著 `~/.codex/config.toml` 的預設值變動。除了改用 Claude 審查的情況，模型無法使用時停下來找使用者，不可自行換模型。
- 推理強度預設 `medium`；牽涉資安、連線或輸入驗證、會議資料存取的高風險任務用 `high`，在 `tasks.json` 寫 `"review_effort": "high"`。同一個任務的每一輪用同樣的強度。
- 每次開始實作前，包括臨時修改，都要先告訴使用者這次審查規劃用的模型、推理強度與理由。實作中發現風險比預期高時可以改用 `high`，並告訴使用者；要調低必須由使用者決定。
- Codex 要先用 `codex login` 登入。
- 改用 Claude 審查時，強度與輪數上限不變，P0/P1 一樣要歸零，也同樣不可讀 `.env` 與 `data/`；總管要照 `review-prompt.md` 的清單補查；要告訴使用者，並在 PR 寫明每一輪是誰審的。Claude 也無法審查時停下來找使用者，不可跳過審查。
- 用 Codex 時，程式碼與任務內容會送到 OpenAI。不可把 `.env` 或 `data/` 的內容放進審查輸入；唯讀 sandbox 只擋寫入，不擋讀取，所以審查指示也禁止 Codex 讀這些檔案。

| 等級 | 內容 | 處理 |
|---|---|---|
| P0 | 資安漏洞、資料遺失、核心邏輯錯誤、測試作弊、違反 `CLAUDE.md`「不可違反的規則」 | 必修 |
| P1 | 明顯的 bug、漏掉邊界情況、漏做驗收條件、破壞相容性、越界修改、沒有理由的 `any` 或 `@ts-ignore` | 必修 |
| P2 | 命名、風格、不影響功能的建議 | 不修，寫進 PR |

- P0/P1 要附 `檔案:行號`、會出什麼問題、如何重現或判斷依據。沒有依據的不算。
- 不可要求整包改寫架構，除非能證明現況會造成資安、正確性或嚴重效能問題。
- 總管認為某項 P0/P1 不成立時，要把理由寫進 PR，不可默默略過。

## 7. 禁止事項

由 `.claude/hooks/guard-bash.mjs` 與 `.claude/settings.json` 擋下：

- force push、直接 commit 或 push 到 `main`。
- 用 GitHub MCP 合併 PR、直接寫入遠端檔案、刪除 repo。
- 讀取 `.env`，或把 `.env`、`data/` 加入版控。
- `ollama pull` 與 `ollama run`，兩者都會下載模型。

hook 只認常見寫法，不是資安邊界，`main` 仍需開啟 GitHub 的 branch protection。以下沒有程式把關，但同樣禁止：

- 為了讓測試通過而刪除斷言、跳過測試、寫死回傳值。
- 刪除 `data/` 的會議紀錄。
- 安裝系統套件。新增 npm 套件要在任務中寫明，否則先問使用者。

## 8. 停下來找使用者

遇到以下情況轉成 `NEEDS_HUMAN` 並寫明原因：超過次數上限、規格不清楚或互相矛盾、需要修改任務範圍以外的檔案、需要做第 7 節禁止的事。

子 Agent 的回合數由 `maxTurns` 限制。要限制費用時，用 `claude -p --max-budget-usd <金額>` 執行。

## 9. PR 內容

使用 `.github/pull_request_template.md`，固定四段：對應任務、驗證與審查紀錄、審查結論、驗收步驟。

## 10. WorkPanel 同步

任務同步到 WorkPanel 的專案「臨時語音會議記錄自動化流程」（id 20），由總管用 WorkPanel MCP 更新。沒有列在 `tasks.json` 的臨時修改也要建卡。

| 時機 | 欄位 |
|---|---|
| 任務加入 `tasks.json` | 待辦 |
| 開工或重新開工 | 進行中 |
| PR 開好 | 審核中，說明加上 PR 連結 |
| 修 CI、等使用者驗收 | 留在審核中 |
| 轉成 `NEEDS_HUMAN`，包括 Draft PR | 進行中，說明寫原因；有 PR 就附連結 |
| PR 已合併 | 完成 |

- 標題是 `[<id>] <任務名稱>`；臨時修改沒有 task id，改用完整分支名，例如 `[fix/some-bug]`，避免和其他任務撞名。一個 id 只有一張卡。
- 建卡前先用 `get_project`（`include_done: true`）以 `[<id>]` 開頭查標題，有卡就更新，沒有才建。欄位、標籤與成員的 id 也從這裡查，不寫死。
- 負責人設為使用者。分支是 `feat` 加「功能」標籤，`fix` 加「錯誤」，`docs` 加「文件」，其他不加。
- 更新說明時先用 `get_task` 讀出原文再補上，不可蓋掉使用者寫的內容。
- 任務狀態以 `state.mjs` 為準，WorkPanel 只供查看；卡片被移動不代表狀態改變。
- WorkPanel 失敗時重試一次，仍失敗就繼續做，並在回報中寫明哪張卡未同步。
