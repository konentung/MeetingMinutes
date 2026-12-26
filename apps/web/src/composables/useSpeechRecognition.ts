import { onBeforeUnmount, ref } from "vue";
import type { MeetingAudio } from "./useMeetingAudio";

export interface FinalSegment {
  text: string;
  startSec: number;
  endSec: number;
}

type FinalHandler = (segment: FinalSegment) => void;

/** 停止後等不到 onend 時，最久多久一定釋放音軌 */
const RELEASE_TIMEOUT_MS = 3000;
/** 停止後最久等多久最後一句定稿 */
const SETTLE_TIMEOUT_MS = 3000;

/**
 * 包裝瀏覽器 Web Speech API，實作 TranscriptSource 的角色。
 * - 只把 isFinal 的結果交給 onFinal；interim 只用於畫面顯示。
 * - Chrome 靜音一段時間會自動 onend，這裡在 listening 期間會自動重啟。
 * - 有傳入 MeetingAudio 時辨識它的音軌，停止後負責釋放。
 * - settle() 等停止中的辨識器交出最後一句，換會議前要先等它。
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
  let audio: MeetingAudio | null = null;
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  /** 辨識器已啟動、還沒 onend */
  let running = false;
  let settling: Promise<void> | null = null;
  let settleResolve: (() => void) | null = null;

  const nowSec = (): number => (Date.now() - meetingStartMs) / 1000;

  /** 啟動與自動重啟都走這裡，確保用同一條音軌 */
  function startRecognition(instance: SpeechRecognition): void {
    if (audio) instance.start(audio.track);
    else instance.start();
    running = true;
  }

  /** 辨識器不會再給定稿時，把畫面上的未定稿文字當作最後一句 */
  function commitInterim(): void {
    const text = interim.value.trim();
    const endSec = nowSec();
    const startSec = interimStartMs === null ? endSec : (interimStartMs - meetingStartMs) / 1000;
    interim.value = "";
    interimStartMs = null;
    if (text) onFinal({ text, startSec, endSec });
  }

  function markStopped(): void {
    running = false;
    settleResolve?.();
  }

  function releaseAudio(): void {
    clearTimeout(releaseTimer);
    audio?.release();
    audio = null;
  }

  /** 丟掉舊辨識器，避免它晚到的結果或 onend 影響下一場；未定稿文字先留下 */
  function discard(): void {
    commitInterim();
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.abort();
      recognition = null;
    }
    flushResolve?.();
    flushResolve = null;
    releaseAudio();
    markStopped();
  }

  /** 停止收音後等辨識真正結束；逾時就保留未定稿文字並丟掉辨識器 */
  function settle(): Promise<void> {
    if (!running || listening.value) return Promise.resolve();
    settling ??= new Promise((resolve) => {
      const timer = setTimeout(discard, SETTLE_TIMEOUT_MS);
      settleResolve = () => {
        clearTimeout(timer);
        settleResolve = null;
        settling = null;
        resolve();
      };
    });
    return settling;
  }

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
      // 停止後仍沒定稿的文字要保留；收音中的自動重啟照舊
      if (!listening.value) commitInterim();
      interim.value = "";
      interimStartMs = null;
      running = false;
      const resolve = flushResolve;
      flushResolve = null;
      if (listening.value) {
        // 自動重啟只為了讓逐字稿不中斷，與送模型無關
        try {
          startRecognition(instance);
        } catch (error) {
          errorMessage.value = `語音辨識重啟失敗：${String(error)}`;
          listening.value = false;
        }
      }
      // 走到這裡時最後一句 final 已經交出，可以釋放音軌
      if (!listening.value) {
        releaseAudio();
        markStopped();
      }
      resolve?.();
    };
    return instance;
  }

  function start(startedAtMs: number, meetingAudio: MeetingAudio | null = null): void {
    if (running) discard();
    releaseAudio();
    if (!supported) {
      meetingAudio?.release();
      errorMessage.value = "此瀏覽器不支援 Web Speech API，請改用 Chrome。";
      return;
    }
    meetingStartMs = startedAtMs;
    recognition = recognition ?? create();
    if (!recognition) {
      meetingAudio?.release();
      return;
    }
    audio = meetingAudio;
    listening.value = true;
    errorMessage.value = null;
    try {
      startRecognition(recognition);
    } catch (error) {
      errorMessage.value = `無法啟動語音辨識：${String(error)}`;
      listening.value = false;
      releaseAudio();
    }
  }

  function stop(): void {
    listening.value = false;
    recognition?.stop();
    if (audio) {
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(releaseAudio, RELEASE_TIMEOUT_MS);
    }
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

  /** 辨識器是否還沒 onend */
  const isRunning = (): boolean => running;

  onBeforeUnmount(() => {
    listening.value = false;
    recognition?.abort();
    releaseAudio();
  });

  return { supported, listening, interim, errorMessage, start, stop, flush, settle, running: isRunning };
}
