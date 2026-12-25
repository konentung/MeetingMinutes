import { onBeforeUnmount, ref } from "vue";

export interface FinalSegment {
  text: string;
  startSec: number;
  endSec: number;
}

type FinalHandler = (segment: FinalSegment) => void;

/**
 * 包裝瀏覽器 Web Speech API，實作 TranscriptSource 的角色。
 * - 只把 isFinal 的結果交給 onFinal；interim 只用於畫面顯示。
 * - Chrome 靜音一段時間會自動 onend，這裡在 listening 期間會自動重啟。
 * - flush() 用 stop/start 強制吐出最後一句 final，給「整理到目前為止」按鈕用。
 */
export function useSpeechRecognition(onFinal: FinalHandler) {
  const supported = typeof window !== "undefined" && Boolean(window.SpeechRecognition ?? window.webkitSpeechRecognition);
  const listening = ref(false);
  const interim = ref("");
  const errorMessage = ref<string | null>(null);

  let recognition: SpeechRecognition | null = null;
  let meetingStartMs = 0;
  let interimStartMs: number | null = null;
  let flushResolve: (() => void) | null = null;

  const nowSec = (): number => (Date.now() - meetingStartMs) / 1000;

  function create(): SpeechRecognition | null {
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) return null;
    const instance = new Ctor();
    instance.lang = "zh-TW";
    instance.continuous = true;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    instance.onresult = (event) => {
      let interimText = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (!result) continue;
        const text = result[0]?.transcript.trim() ?? "";
        if (!text) continue;
        if (result.isFinal) {
          const endSec = nowSec();
          const startSec = interimStartMs === null ? endSec : (interimStartMs - meetingStartMs) / 1000;
          interimStartMs = null;
          onFinal({ text, startSec, endSec });
        } else {
          if (interimStartMs === null) interimStartMs = Date.now();
          interimText += text;
        }
      }
      interim.value = interimText;
    };

    instance.onerror = (event) => {
      // no-speech 與 aborted 是常態（靜音、我們自己 stop），不當成錯誤顯示
      if (event.error === "no-speech" || event.error === "aborted") return;
      errorMessage.value = `語音辨識錯誤：${event.error}`;
      if (event.error === "not-allowed") listening.value = false;
    };

    instance.onend = () => {
      interim.value = "";
      interimStartMs = null;
      const resolve = flushResolve;
      flushResolve = null;
      if (listening.value) {
        // 自動重啟只為了讓逐字稿不中斷，與送模型無關
        try {
          instance.start();
        } catch (error) {
          errorMessage.value = `語音辨識重啟失敗：${String(error)}`;
          listening.value = false;
        }
      }
      resolve?.();
    };
    return instance;
  }

  function start(startedAtMs: number): void {
    if (!supported) {
      errorMessage.value = "此瀏覽器不支援 Web Speech API，請改用 Chrome。";
      return;
    }
    meetingStartMs = startedAtMs;
    recognition = recognition ?? create();
    if (!recognition) return;
    listening.value = true;
    errorMessage.value = null;
    try {
      recognition.start();
    } catch (error) {
      errorMessage.value = `無法啟動語音辨識：${String(error)}`;
      listening.value = false;
    }
  }

  function stop(): void {
    listening.value = false;
    recognition?.stop();
  }

  /**
   * 強制讓辨識器把手上的 interim 變成 final。沒有 interim 時立即回傳。
   * 剛按結束會議時最後一句可能還沒回來，所以停止收音後也要等。
   * 最多等 1.5 秒，避免辨識器沒反應時按鈕卡死。
   */
  function flush(): Promise<void> {
    if (!recognition || !interim.value) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        flushResolve = null;
        resolve();
      }, 1500);
      flushResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      recognition?.stop();
    });
  }

  onBeforeUnmount(() => {
    listening.value = false;
    recognition?.abort();
  });

  return { supported, listening, interim, errorMessage, start, stop, flush };
}
