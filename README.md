# 會議重點整理（MeetingMinutes）

會議進行中即時把語音轉成逐字稿，**由你決定何時**按「整理到目前為止」，讓 LLM 統整會議脈絡與重點，可以用雲端模型，也可以用本機的 Ollama。
系統不會自動送模型，只會在太久沒整理時提醒。

## 需求

- Node.js 20+、pnpm 10+
- Chrome（即時語音辨識用 Web Speech API，其他瀏覽器支援不完整）
- 要匯入影片或錄音時另需：macOS 26 以上、Xcode Command Line Tools（`xcode-select --install`）、ffmpeg（`brew install ffmpeg`），以及中文（台灣）語音辨識語言檔（系統設定 > 鍵盤 > 聽寫）
- 二選一，用 `LLM_PROVIDER` 切換：
  - 本機 [Ollama](https://ollama.com)，不需要 API key，見「使用本機模型」
  - 任一家的 API key：OpenAI（預設）、Anthropic、Google Gemini，或任何 OpenAI 相容端點

## 啟動

```bash
cp .env.example .env        # 填入 OPENAI_API_KEY
pnpm install
pnpm dev                    # 一個指令同時啟動後端 :3001 與前端 :5173
```

終端機會分別印出 `apps/server dev: [server] provider=... http://localhost:3001` 與 `apps/web dev: ➜ Local: http://localhost:5173/`。
要換後端埠號就改 `.env` 的 `PORT`，重新啟動 `pnpm dev`（分開啟動時兩個都要重啟），前端會自動跟著連，上面的 3001 會換成你設定的值。5173～5199 保留給前端，`PORT` 不可設在這段。
若 5173 被占用，Vite 會自動改用下一個埠，以終端機印出的網址為準。打開該網址，允許麥克風，按「開始會議」。

要分開啟動也可以（各開一個終端機）：

```bash
pnpm --filter @meeting-minutes/server dev   # 後端
pnpm --filter @meeting-minutes/web dev      # 前端
```

## 使用本機模型

```bash
ollama serve                          # 另開一個終端機
ollama pull gemma4:12b-it-q4_K_M      # 約 8GB，只需下載一次
```

`.env` 改成 `LLM_PROVIDER=ollama`，重新執行 `pnpm dev`。要換模型就設定 `OLLAMA_MODEL`。
Homebrew 版 Ollama 請選 `q4_K_M` 的 tag，否則可能回 `501 structured output is unavailable`。
不用的模型可以用 `ollama rm <模型>` 刪除。

## 使用流程

1. 開始會議後，說話內容會即時出現在左欄逐字稿，並寫入 `data/meetings/<id>.json`。
2. 講到一個段落，按「整理到目前為止」（或 Cmd/Ctrl + Enter）。這是唯一會呼叫模型的動作。會議結束後還有沒整理的內容，也可以再按；開始新會議後就不能回頭整理上一場。
3. 右欄更新：會議脈絡、主題、決議、待辦、未決問題；新增或變更的項目會短暫高亮。
4. 「設定」可調整提醒分鐘數與術語表（幫助修正同音錯字）。
5. 「下載逐字稿」隨時可用，不需要整理過。

## 匯入影片或錄音

按工具列的「匯入影片／錄音」選檔（上限 8GB）。上傳與辨識完成後會開啟一場已結束的新會議，可以按「整理到目前為止」與下載逐字稿。時間軸是影片的秒數，會議時間是匯入當下。
會議進行中、整理中、未連線、上一場最後一句還沒收完或還有未送達的句子時不能匯入；失敗或取消時畫面保留原本的會議。
第一次匯入會先用 `swiftc` 編譯辨識程式，需要多等一下。

## 架構

```
apps/web      Vue 3 + Bootstrap 5，逐字稿與摘要畫面，Web Speech API
apps/server   Express + WebSocket，段落與整理佇列，呼叫 LLM（services/providers/ 可換廠商）
packages/shared  共用 zod schema 與 WebSocket 訊息型別
data/meetings    每場會議一個 JSON（逐字稿、每版摘要、token usage）
handoff/         規劃與交接文件
```

每次整理送出的內容：固定 system prompt + 目前為止所有段落的逐字稿（每段一個 block，只增不改）+ 上一版摘要 + 術語表。
後端 log 會印出每次的 `cacheRead` token 數，第二次之後應該明顯大於 0。

| LLM_PROVIDER | SDK | 結構化輸出 | 快取 |
|---|---|---|---|
| `openai`（預設） | `openai` Responses API | `responses.parse` + `zodTextFormat` | 自動前綴 + `prompt_cache_key` |
| `anthropic` | `@anthropic-ai/sdk` | `output_config.format` + `zodOutputFormat` | `cache_control` 斷點 |
| `gemini` | `@google/genai` | `responseJsonSchema` | implicit caching |
| `ollama` | 無，直接呼叫原生 `/api/chat` | `format` 帶 JSON Schema | 本機前綴快取 |
| `openai-compatible` | `openai`（自訂 `baseURL`）Chat Completions | `response_format` json_schema | 看各家 |

新增廠商：在 `apps/server/src/services/providers/` 實作 `SummaryProvider` 介面，再到 `summaryProvider.ts` 的工廠登記。

## 隱私

- 匯入的影片與錄音：用 macOS 內建辨識在本機處理，不會送到雲端；暫存檔處理完就刪除。
- 即時收音的語音辨識：Chrome 的 Web Speech API 預設會把音訊送到 Google 伺服器，與選哪個模型無關。勾選「同時收電腦聲音」時，電腦播放的聲音（含會議對方與影片）也會送到 Google。
- 摘要：用雲端模型時，逐字稿文字會送到該廠商的 API；用 `ollama` 時只在本機處理。
- API key 只存在根目錄的 `.env`，只有 `apps/server` 使用；前端開發伺服器只從中取 `PORT`。
