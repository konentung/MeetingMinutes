/**
 * Web Speech API 的最小型別宣告。TypeScript 內建 DOM lib 沒有這組型別。
 */
interface SpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence: number;
}

interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  item(index: number): SpeechRecognitionAlternative;
  [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionResultList {
  readonly length: number;
  item(index: number): SpeechRecognitionResult;
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionEvent extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent extends Event {
  readonly error: string;
  readonly message: string;
}

interface SpeechRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  /** 不帶參數時收預設麥克風 */
  start(audioTrack?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognition;

interface Window {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

/** User-Agent Client Hints，只有 Chromium 系瀏覽器提供，TypeScript 內建 DOM lib 尚未收錄 */
interface NavigatorUABrandVersion {
  readonly brand: string;
  readonly version: string;
}

interface Navigator {
  readonly userAgentData?: { readonly brands: readonly NavigatorUABrandVersion[] };
}

/** 螢幕分享的選項，TypeScript 內建 DOM lib 尚未收錄 */
interface DisplayMediaStreamOptions {
  systemAudio?: "include" | "exclude";
  selfBrowserSurface?: "include" | "exclude";
}

interface MediaTrackConstraintSet {
  suppressLocalAudioPlayback?: ConstrainBoolean;
}
