import { computed, onBeforeUnmount, ref } from "vue";

export interface MeetingAudio {
  /** 麥克風與電腦聲音混合後的音軌 */
  readonly track: MediaStreamTrack;
  /** 停止這次取得的所有軌道並關閉 AudioContext，可重複呼叫 */
  release(): void;
}

/** 訊息可直接顯示給使用者 */
export class AudioCaptureError extends Error {}

const DISPLAY_OPTIONS: DisplayMediaStreamOptions = {
  // 規格要求一定要有 video；影像不顯示也不送出
  video: true,
  audio: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    suppressLocalAudioPlayback: false,
  },
  systemAudio: "include",
  selfBrowserSurface: "exclude",
};

/** SpeechRecognition.start(audioTrack) 從 Chrome／Edge 135 開始支援（MDN browser-compat-data） */
const MIN_CHROMIUM_AUDIO_TRACK_VERSION = 135;

/**
 * 語音辨識能不能收指定的音軌。不支援的瀏覽器會忽略參數、默默只收麥克風，
 * 沒有錯誤可攔，無法用特徵偵測，只能看 Chromium 版本；判斷不出來視為不支援。
 */
function supportsRecognitionTrack(): boolean {
  const brandVersion = navigator.userAgentData?.brands.find((b) => b.brand === "Chromium")?.version;
  const version = brandVersion ?? /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1];
  return Number(version) >= MIN_CHROMIUM_AUDIO_TRACK_VERSION;
}

function isDenied(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotAllowedError";
}

function captureDisplay(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia(DISPLAY_OPTIONS).catch((error: unknown) => {
    throw new AudioCaptureError(
      isDenied(error)
        ? "已取消分享或沒有螢幕錄製權限，未開始會議。"
        : `無法取得電腦聲音，未開始會議：${String(error)}`,
    );
  });
}

function captureMicrophone(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } }).catch((error: unknown) => {
    throw new AudioCaptureError(
      isDenied(error)
        ? "麥克風權限被拒，未開始會議。請允許使用麥克風後再試一次。"
        : `無法取得麥克風，未開始會議：${String(error)}`,
    );
  });
}

/**
 * 取得電腦聲音與麥克風，用 Web Audio 混成一條音軌給語音辨識。
 * 混音只接到 MediaStreamDestination，不接喇叭、不錄音。
 */
export function useMeetingAudio() {
  const supported = typeof navigator.mediaDevices?.getDisplayMedia === "function" && supportsRecognitionTrack();
  /** 目前是否持有混音的音訊 */
  const mixing = ref(false);
  const microphoneOn = ref(false);
  const computerOn = ref(false);
  const warning = ref<string | null>(null);
  /** 混音的來源全部中斷；沒有混音時一律為 false */
  const interrupted = computed(() => mixing.value && !microphoneOn.value && !computerOn.value);

  /** 只有目前這一次取得的音訊可以改畫面狀態 */
  let current: MeetingAudio | null = null;
  let disposed = false;

  /** 必須在使用者點擊的當下呼叫，getDisplayMedia 之前不可有其他 await */
  async function acquire(): Promise<MeetingAudio> {
    const streams: MediaStream[] = [];
    let context: AudioContext | null = null;
    let released = false;

    function releaseResources(): void {
      if (released) return;
      released = true;
      for (const stream of streams) stream.getTracks().forEach((t) => t.stop());
      context?.close().catch((error: unknown) => console.warn("[audio] 關閉 AudioContext 失敗", error));
    }

    try {
      const display = await captureDisplay();
      streams.push(display);
      const computerTrack = display.getAudioTracks()[0];
      if (!computerTrack) {
        throw new AudioCaptureError("分享的內容沒有聲音，未開始會議。請重新分享，並打開「分享音訊」。");
      }

      const microphone = await captureMicrophone();
      streams.push(microphone);
      const microphoneTrack = microphone.getAudioTracks()[0];

      context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      context.createMediaStreamSource(new MediaStream([computerTrack])).connect(destination);
      context.createMediaStreamSource(microphone).connect(destination);
      await context.resume();

      const track = destination.stream.getAudioTracks()[0];
      if (!track || !microphoneTrack) throw new AudioCaptureError("無法混合音訊，未開始會議。");
      if (computerTrack.readyState === "ended" || microphoneTrack.readyState === "ended") {
        throw new AudioCaptureError("分享或麥克風在開始前就中斷了，未開始會議。");
      }
      if (disposed) throw new AudioCaptureError("畫面已關閉，未開始會議。");

      const session: MeetingAudio = {
        track,
        release() {
          releaseResources();
          track.stop();
          if (current !== session) return;
          current = null;
          mixing.value = false;
          microphoneOn.value = false;
          computerOn.value = false;
          warning.value = null;
        },
      };

      // 自己呼叫 stop() 不會觸發 ended，這裡只處理外部造成的中斷
      const onComputerEnded = (): void => {
        if (current !== session || !computerOn.value) return;
        computerOn.value = false;
        display.getTracks().forEach((t) => t.stop());
        warning.value = microphoneOn.value
          ? "電腦聲音的分享已停止，之後只會記錄麥克風收到的聲音。"
          : "電腦聲音與麥克風都已中斷，之後的內容不會被記錄。請結束會議後重新開始。";
      };
      display.getTracks().forEach((t) => t.addEventListener("ended", onComputerEnded));
      microphoneTrack.addEventListener("ended", () => {
        if (current !== session) return;
        microphoneOn.value = false;
        warning.value = computerOn.value
          ? "麥克風已中斷，你說的話不會被記錄。請結束會議後重新開始。"
          : "電腦聲音與麥克風都已中斷，之後的內容不會被記錄。請結束會議後重新開始。";
      });

      current = session;
      mixing.value = true;
      microphoneOn.value = true;
      computerOn.value = true;
      warning.value = null;
      return session;
    } catch (error) {
      releaseResources();
      if (error instanceof AudioCaptureError) throw error;
      throw new AudioCaptureError(`無法取得音訊，未開始會議：${String(error)}`);
    }
  }

  onBeforeUnmount(() => {
    disposed = true;
    current?.release();
  });

  return { supported, microphoneOn, computerOn, interrupted, warning, acquire };
}
