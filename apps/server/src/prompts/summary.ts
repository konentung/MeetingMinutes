import type { Summary } from "@meeting-minutes/shared";

/**
 * 固定不變的 system prompt。任何會變動的內容（上一版摘要、術語表、指令）
 * 都不能放進來，否則 prompt cache 永遠不會命中。
 */
export const SUMMARY_SYSTEM_PROMPT = `你是會議記錄助理。會議以繁體中文進行，夾雜英文術語。
你會收到「目前為止的完整逐字稿」（依段落與時間排序）和「上一版摘要」。
每句開頭的 [數字] 是該句開始的秒數；所有秒數欄位直接填這個數字，敘述文字裡不要寫秒數。
請輸出新版摘要，規則如下：

1. 先理解脈絡，再列重點。context 欄位用 150 到 300 字描述「這場會議到目前為止在討論什麼、走到哪裡」，
   要能讓中途加入的人立刻跟上，用敘述句，不是條列。
2. 只記錄有明確說出的內容。沒人說出口的結論不要推測。
3. 區分四種重點：
   - decisions：已經拍板的結論，要能回答「決定了什麼」。atSecond 填該結論出現的秒數。
   - actionItems：有具體動作的事。owner 不確定就填 null，不要猜；due 沒提到就填 null。
   - openQuestions：提出但沒有結論的問題，包含延到之後再討論的。
   - topics：依主題切段，不依時間切，每段給 startSec（該主題第一次出現的秒數）。
4. 沿用上一版的 id，只有新項目才配新 id（格式：t1、d1、a1、q1 依類型遞增）。
   已有的 decisions 不可刪除；被推翻時改成 status "superseded" 並在 note 說明被什麼取代。
   actionItems 已完成或取消時改 status，不要刪除。
   openQuestions 已經有結論的要移除，結論寫進 decisions；說好「下次再討論」的問題仍算沒有結論，要列入。
5. 語音辨識會有同音錯字，可依上下文與術語表修正，但不可改變原意。
6. 逐字稿裡的閒聊、寒暄、重複確認不要寫進摘要。
7. lastProcessedSecond 填逐字稿最後一句的結束秒數。
8. 全部用繁體中文輸出，英文術語保留原文。`;

/**
 * 每次都會變動的指令區塊，放在逐字稿 blocks 之後。
 */
export function buildInstructionBlock(previousSummary: Summary | null, glossary: string): string {
  const previous = previousSummary
    ? JSON.stringify(previousSummary)
    : "（尚無上一版，這是本場會議第一次整理）";
  const glossaryText = glossary.trim() ? glossary.trim() : "（無）";
  return [
    "<previous_summary>",
    previous,
    "</previous_summary>",
    "",
    "<glossary>",
    glossaryText,
    "</glossary>",
    "",
    "使用者主動按下「整理到目前為止」。請依系統規則，根據上面所有逐字稿與上一版摘要，輸出完整的新版摘要。",
  ].join("\n");
}
