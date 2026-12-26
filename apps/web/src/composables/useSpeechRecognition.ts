import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { MeetingAudio } from "./useMeetingAudio";

export interface FinalSegment {
  text: string;
  startSec: number;
  endSec: number;
}

type FinalHandler = (segment: FinalSegment) => void;

/** 停止後等不到 onend 時，最久多久一定釋放音軌 */
const RELEASE_TIMEOUT_MS = 3000;
/** 停止後超過這個時間還沒 onend，讓使用者決定要不要放棄最後一句 */
const STUCK_TIMEOUT_MS = 10_000;

/**
 * 包裝瀏覽器 Web Speech API，實作 TranscriptSource 的角色。
 * - 只把 isFinal 的結果交給 onFinal；interim 只用於畫面顯示。
 * - Chrome 靜音一段時間會自動 onend，這裡在 listening 期間會自動重啟。
 * - 有傳入 MeetingAudio 時辨識它的音軌，停止後負責釋放。
 * - finishing 期間（已停止收音、還沒 onend）不可啟動下一場，避免最後一句遺失或混入。
 * - 一直等不到 onend 時只由使用者呼叫 abandonFinal() 放棄，不自動丟棄。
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
  const running = ref(false);
  /** 已停止收音，還在等最後一句定稿 */
  const finishing = computed(() => running.value && !listening.value);
  const finishStuck = ref(false);
  let stuckTimer: ReturnType<typeof setTimeout> | undefined;

  watch(finishing, (value) => {
    clearTimeout(stuckTimer);
    finishStuck.value = false;
    if (!value) return;
    stuckTimer = setTimeout(() => {
      finishStuck.value = true;
    }, STUCK_TIMEOUT_MS);
  });

  const nowSec = (): number => (Date.now() - meetingStartMs) / 1000;

  /** 啟動與自動重啟都走這裡，確保用同一條音軌 */
  function startRecognition(instance: SpeechRecognition): void {
    if (audio) instance.start(audio.track);
    else instance.start();
    running.value = true;
  }

  function releaseAudio(): void {
    clearTimeout(releaseTimer);
    audio?.release();
    audio = null;
  }

  /** 使用者決定不等最後一句：丟掉辨識器與未定稿文字，晚到的結果不再收 */
  function abandonFinal(): void {
    if (!finishing.value) return;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.abort();
      recognition = null;
    }
    interim.value = "";
    interimStartMs = null;
    running.value = false;
    flushResolve?.();
    flushResolve = null;
    releaseAudio();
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
      interim.value = "";
      interimStartMs = null;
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
        running.value = false;
        releaseAudio();
      }
      resolve?.();
    };
    return instance;
  }

  function start(startedAtMs: number, meetingAudio: MeetingAudio | null = null): void {
    if (running.value) {
      meetingAudio?.release();
      errorMessage.value = "上一場的語音辨識還沒結束，這次沒有開始收音。";
      return;
    }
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

  onBeforeUnmount(() => {
    clearTimeout(stuckTimer);
    listening.value = false;
    recognition?.abort();
    releaseAudio();
  });

  return { supported, listening, finishing, finishStuck, interim, errorMessage, start, stop, flush, abandonFinal };
}
