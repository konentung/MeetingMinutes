# MeetingMinutes 專案規範

會議進行中把語音即時轉成逐字稿（也可以匯入錄好的影片或錄音），使用者按「整理到目前為止」時，由 LLM 產生繁體中文的會議脈絡與重點。
單人、本機執行。通用協作規範見 `~/.claude/CLAUDE.md`，這裡只寫本專案特有的。

## 最重要的目標

1. **摘要品質優先**：要能從對話整理出脈絡、主題、決議、待辦、未決問題，不是逐句改寫。
2. **一律輸出繁體中文（台灣用語）**，英文術語保留原文。
3. **以本地模型為主**，避免消耗雲端額度。雲端廠商保留為選項。

## 指令

```bash
pnpm install
pnpm dev          # 後端 :3001 + 前端 :5173，用 Chrome 開
pnpm verify       # 改完必跑：typecheck、test、build，CI 也跑這個
```

`pnpm test` 測 Harness 腳本與後端（整理流程、匯入、切換會議）；前端沒有自動化測試。測試不需要 swiftc 或 ffmpeg。畫面與摘要品質由使用者驗收。

## 修改流程（Harness）

完整規則見 `docs/HARNESS_RULES.md`。使用者輸入 `/run-task [task-id]` 會執行 `tasks.json` 的一個任務。

- **一個項目一個分支、一個 PR**，不直接改 `main`；臨時修改也一樣。
- 開 PR 前先跑 `pnpm verify` 與 code review，P0/P1 全部修完才開。code review 預設由 Codex（GPT 模型）執行；Codex 因額度或登入問題無法執行時，改用 Claude 的 `/code-review`，做法見 `docs/HARNESS_RULES.md` 第 6 節。
- 在本專案的任務分支可以自動 commit、push、開 PR，審查出的 P0/P1 可以直接修，不必逐次詢問；這幾點優先於全域規範。
- 合併只由使用者做。
- 任務與臨時修改都要同步到 WorkPanel 的「臨時語音會議記錄自動化流程」專案，PR 開好就移到「審核中」，規則見 `docs/HARNESS_RULES.md` 第 10 節。

## 架構

| 位置 | 內容 |
|---|---|
| `apps/web` | Vue 3 + Bootstrap 5，語音辨識用瀏覽器 Web Speech API |
| `apps/server` | Express + WebSocket；Controller 只分派訊息，邏輯在 `services/` |
| `apps/server/native/transcribe.swift` | 匯入用的本機語音辨識，第一次使用時用 `swiftc` 編譯到 `dist/native/` |
| `apps/server/src/services/providers/` | 各家 LLM，都實作 `SummaryProvider` |
| `apps/server/src/prompts/summary.ts` | system prompt 與每次變動的指令 |
| `packages/shared` | 共用的 `SummarySchema`（zod）與 WebSocket 訊息型別 |
| `scripts/harness`、`.claude/` | Harness 的狀態機、指令防護、Agent 與流程 |
| `data/meetings` | 每場會議一個 JSON，不進版控 |
| `handoff/` | 2026-10-27 的規劃紀錄，部分內容已過時，以程式為準 |

新增廠商：在 `providers/` 實作介面，再登記到 `services/summaryProvider.ts`。

## 不可違反的規則

- **只有使用者按按鈕才能呼叫模型。** 不做任何自動送出，也不留這種設定選項；提醒可以，代送不行。
- 同時只能有一個整理請求，最多再排一個，不可並發，否則新舊摘要會互相覆蓋。
- 按下整理時先 `flush()` 拿到最後一句 final，再送出。interim 文字不進摘要。
- 送模型的順序固定：system prompt → 逐字稿段落（只增不改）→ 上一版摘要、術語表、指令。變動內容放前面會讓快取失效。
- 逐字稿的 id 由前端產生，後端確認前要留在前端；重連時用 `meeting.resume` 接回並補送缺的句子。重連只補逐字稿，不可代送整理。
- 摘要沿用上一版的 id；決議被推翻時改成 `superseded`，不刪除。
- `inputTokens` 一律指未命中快取的部分，`cacheReadTokens` 指命中的部分。
- API key 只放根目錄 `.env`，只有 `apps/server` 讀取。

## 匯入影片或錄音

- `POST /api/recordings` 串流收檔，只接受本機連線與 localhost 網頁，上限 8GB，同時只處理一個。
- 需要 macOS 26 以上、Xcode Command Line Tools、ffmpeg，以及系統已安裝的中文（台灣）語言檔。程式不可自行下載語言檔。
- 匯入只產生逐字稿並存成已結束的會議，不呼叫模型。
- ffmpeg 的 `-protocol_whitelist` 與 `-format_whitelist` 不可拿掉，否則播放清單可以讀到其他檔案或網址。

## 本地模型（Ollama）

`.env` 設定：

```bash
LLM_PROVIDER=ollama
OLLAMA_MODEL=gemma4:12b-it-q4_K_M
```

- **Claude 不可自行下載模型**（`ollama pull` 或其他方式），每次都要先問過使用者。
- 這台是 M4 Pro 24GB，GPU 實際可用約 17.8GB，模型檔要明顯小於這個數字。

| 候選模型 | 硬碟空間 | 說明 |
|---|---|---|
| `gemma4:12b-it-q4_K_M` | 8.0GB | 程式預設，已下載並測過 |
| `qwen3.5:9b-q4_K_M` | 6.6GB | 備選，較省空間，未測 |
| 27B 等級 | 約 18GB | 這台放不下，不要用 |

- **選 `q4_K_M` 的 tag。** Homebrew 版 Ollama 0.40.8 缺 xgrammar，MLX 版模型會回 `501 structured output is unavailable`。
- 走原生 `/api/chat`，不走 OpenAI 相容端點：後者不能指定 context 長度，這台預設只有 4096，逐字稿會被無聲截斷。
- `num_ctx` 預設 32768，並設 `truncate: false`，過長時要報錯，不可默默截斷。
- `think: false`，否則思考過程會把輸出長度用完。
- 用 `node:http` 連線，不用 `fetch`：`fetch` 等 300 秒沒回應會斷線，長會議可能更久。
- 逐字稿的時間以秒數給模型，不用 mm:ss，否則模型會把 03:02 填成 302 秒。

2026-12-24 用 `gemma4:12b-it-q4_K_M` 實測（模擬逐字稿，還沒用真實會議驗證）：

| 情境 | 時間 |
|---|---|
| 短會議（約 1,000 tokens） | 35～50 秒 |
| 長會議再次整理，有吃到快取 | 約 30 秒 |
| 兩小時長度（約 17,000 tokens）第一次整理 | 約 170 秒 |

長會議要每隔一段時間就整理一次，不要等到最後才按。

換模型或改 prompt 後，用同一段逐字稿檢查：
  1. 全部是繁體中文，沒有簡體字。
  2. 明確說出的決議都有抓到，沒有自己編的。
  3. 待辦的負責人與期限正確，沒提到就是 `null`。
  4. 第二次整理時 id 有沿用，被推翻的決議變成 `superseded`。
  5. 已有結論的問題從未決問題移除，「下次再討論」的有保留。

## 隱私

- 用 `ollama` 時，逐字稿不會送到雲端模型；用其他廠商則會送出逐字稿文字。
- 匯入的影片與錄音在本機辨識，不會送到雲端；暫存檔處理完就刪除。
- 即時收音的語音辨識是另一回事：Chrome 的 Web Speech API 預設會把**音訊送到 Google 伺服器**，與選哪個模型無關。
- 勾選「同時收電腦聲音」時，電腦播放的聲音（含會議對方與影片）也會送到 Google。

## 已知問題

列在 `tasks.json`，進度用 `node scripts/harness/state.mjs show` 查。產品行為的決定寫在 `docs/spec.md`。
