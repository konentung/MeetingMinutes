import { computed, ref } from "vue";
import type { Paragraph, ServerMessage, Summary, SummaryStatus, TranscriptSegment, UsageRecord } from "@meeting-minutes/shared";
import { formatClock } from "@meeting-minutes/shared";
import { AudioCaptureError, useMeetingAudio, type MeetingAudio } from "./useMeetingAudio";
import { useMeetingSocket } from "./useMeetingSocket";
import { useRecordingImport } from "./useRecordingImport";
import { useSpeechRecognition } from "./useSpeechRecognition";

const HIGHLIGHT_MS = 6000;

/** 還沒收到伺服器確認的句子，不知道會被歸到哪個段落 */
type PendingSegment = Omit<TranscriptSegment, "paragraphId">;

/** idle：這條連線沒有會議；syncing：已送出 start/resume，等 meeting.state；synced：可以送逐字稿 */
type LinkState = "idle" | "syncing" | "synced";

/**
 * 整場會議的前端狀態。伺服器是唯一事實來源，這裡只是把伺服器訊息映射成畫面狀態；
 * 例外是逐字稿：伺服器確認前先留在 pending，重連後補送，避免斷線時遺失。
 */
export function useMeeting() {
  const meetingId = ref<string | null>(null);
  const startedAt = ref<string | null>(null);
  const active = ref(false);
  const paragraphs = ref<Paragraph[]>([]);
  const segments = ref<TranscriptSegment[]>([]);
  const summary = ref<Summary | null>(null);
  const version = ref(0);
  const status = ref<SummaryStatus>("idle");
  const statusMessage = ref<string | null>(null);
  const lastSummarizedAt = ref<string | null>(null);
  const lastUsage = ref<UsageRecord | null>(null);
  const errorMessage = ref<string | null>(null);
  const changedIds = ref<Set<string>>(new Set());

  const pending = ref<PendingSegment[]>([]);
  const endPending = ref(false);
  const link = ref<LinkState>("idle");
  /** 正在等使用者選擇分享內容與麥克風權限 */
  const starting = ref(false);
  /** 正在等最後一句定稿，還沒送出整理 */
  const summarizing = ref(false);
  /** 已匯入、還沒確認開啟成功的會議 */
  const importedId = ref<string | null>(null);
  const importOpenFailed = ref(false);
  /** 已送出開啟請求、等伺服器回覆的匯入會議 */
  let openingId: string | null = null;
  /** 放棄開啟的會議，晚到的快照要忽略 */
  let abandonedId: string | null = null;
  /** summary.request 已送出、還沒收到伺服器狀態 */
  const awaitingSummary = ref(false);
  const summaryStatus = computed<SummaryStatus>(() =>
    awaitingSummary.value && status.value === "idle" ? "running" : status.value,
  );
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;

  const socket = useMeetingSocket(handleMessage, handleOpen);
  const speech = useSpeechRecognition((final) => {
    const segment: PendingSegment = { id: crypto.randomUUID(), ...final };
    pending.value.push(segment);
    if (link.value === "synced") sendSegment(segment);
  });
  const meetingAudio = useMeetingAudio();
  const recording = useRecordingImport((id) => {
    importedId.value = id;
    openImported();
  });

  /** 上傳、辨識、等待開啟都算匯入中，期間不能開始會議或整理 */
  const importing = computed(() => recording.phase.value !== "idle" || importedId.value !== null);

  /** 沒有混音時收的是預設麥克風 */
  const audioSourceLabel = computed(() => {
    const { microphoneOn, computerOn } = meetingAudio;
    if (microphoneOn.value && computerOn.value) return "麥克風＋電腦聲音";
    if (computerOn.value) return "電腦聲音";
    return "麥克風";
  });

  /** 會議還開著，但混音的來源全部中斷 */
  const audioInterrupted = computed(() => active.value && meetingAudio.interrupted.value);

  /** 畫面與下載用的逐字稿：已確認的，加上還在等伺服器確認的 */
  const allSegments = computed<TranscriptSegment[]>(() => {
    const paragraphId = paragraphs.value.at(-1)?.id ?? "";
    return [...segments.value, ...pending.value.map((s) => ({ ...s, paragraphId }))];
  });

  const connectionNotice = computed(() => {
    if (socket.connected.value || !(active.value || endPending.value)) return null;
    return `與伺服器斷線，逐字稿暫存在這個分頁（${pending.value.length} 句待補送），連上後會自動補送。請不要關閉或重新整理分頁。`;
  });

  /** 有沒有尚未整理的逐字稿：目前段落有新句子，或先前整理失敗的段落還在 */
  const hasUnsummarized = computed(() => {
    const current = paragraphs.value.at(-1);
    const currentHasText = current !== undefined && segments.value.some((s) => s.paragraphId === current.id);
    const failedBefore = paragraphs.value.some((p) => p.endSec !== null && !p.summarized);
    return currentHasText || failedBefore;
  });

  /** 開始新會議與匯入的共同前提：上一場的逐字稿都已定稿、送達並確認 */
  const switchBlocker = computed<string | null>(() => {
    if (speech.finishing.value) return "正在收上一場的最後一句…";
    if (pending.value.length > 0) return `還有 ${pending.value.length} 句尚未送達伺服器…`;
    if (endPending.value) return "正在結束上一場會議…";
    if (link.value === "syncing") return "上一場會議還在同步…";
    return null;
  });

  const summaryBusy = computed(() => summaryStatus.value !== "idle" || summarizing.value);

  const canImport = computed(
    () =>
      !importing.value && !active.value && !starting.value && socket.connected.value &&
      switchBlocker.value === null && !summaryBusy.value,
  );

  /** 工具列上顯示的停用原因 */
  const blockedReason = computed(() => {
    if (active.value || importing.value) return null;
    return switchBlocker.value ?? (summaryBusy.value ? "整理完成後才能匯入" : null);
  });

  /** 清掉畫面上這場會議的內容，避免帶到下一場 */
  function resetMeeting(): void {
    clearTimeout(highlightTimer);
    meetingId.value = null;
    startedAt.value = null;
    paragraphs.value = [];
    segments.value = [];
    pending.value = [];
    summary.value = null;
    version.value = 0;
    status.value = "idle";
    awaitingSummary.value = false;
    statusMessage.value = null;
    lastSummarizedAt.value = null;
    lastUsage.value = null;
    errorMessage.value = null;
    changedIds.value = new Set();
  }

  /**
   * 目前會議的逐字稿都送達並確認，且沒有整理中，才要求開啟匯入的會議。
   * 原畫面等收到該會議的快照才清掉；斷線時等重連後再試。
   */
  function openImported(): void {
    const id = importedId.value;
    if (!id || openingId || importOpenFailed.value) return;
    // 匯入的前提保證期間沒有辨識器在跑；pending 仍要查，斷線重連時可能還在補送
    if (link.value === "syncing" || pending.value.length > 0 || endPending.value || summaryBusy.value) return;
    if (socket.send({ type: "meeting.resume", meetingId: id, active: false, mustExist: true })) openingId = id;
  }

  function retryImport(): void {
    importOpenFailed.value = false;
    errorMessage.value = null;
    openImported();
  }

  /** 上傳中就中止；已匯入則放棄開啟，留在原會議 */
  function cancelImport(): void {
    const id = importedId.value;
    if (!id) return recording.cancel();
    importedId.value = null;
    importOpenFailed.value = false;
    errorMessage.value = null;
    statusMessage.value = `已放棄開啟。匯入紀錄的預期位置是 data/meetings/${id}.json。`;
    if (!openingId) return;
    abandonedId = openingId;
    openingId = null;
    // 伺服器可能已切過去，重新接回原會議
    if (meetingId.value && socket.send({ type: "meeting.resume", meetingId: meetingId.value, active: false })) {
      link.value = "syncing";
    }
  }

  function importRecording(file: File): void {
    if (!canImport.value) return;
    errorMessage.value = null;
    recording.start(file);
  }

  function sendSegment(segment: PendingSegment): void {
    socket.send({ type: "transcript.segment", ...segment });
  }

  /** 每次連上時接回畫面上的會議；已結束的也要接回，才能補送逐字稿與再整理 */
  function handleOpen(): void {
    link.value = "idle";
    // 舊連線上的開啟請求不會有回覆了，接回原會議後再送
    openingId = null;
    if (!meetingId.value && !active.value && !endPending.value) {
      openImported();
      return;
    }
    link.value = "syncing";
    socket.send(
      meetingId.value
        ? { type: "meeting.resume", meetingId: meetingId.value, active: active.value }
        : { type: "meeting.start" },
    );
  }

  /** 補送伺服器沒有的句子。已確認過的也要比對：後端可能在寫檔前就中斷 */
  function resendMissing(serverSegments: TranscriptSegment[]): void {
    const serverIds = new Set(serverSegments.map((s) => s.id));
    pending.value = allSegments.value
      .filter((s) => !serverIds.has(s.id))
      .map(({ id, text, startSec, endSec }) => ({ id, text, startSec, endSec }));
    pending.value.forEach(sendSegment);
  }

  function handleMessage(message: ServerMessage): void {
    // 等快照期間收到的是上一場會議的訊息
    if (link.value === "syncing" && !["meeting.state", "meeting.resume_failed", "error"].includes(message.type)) return;
    switch (message.type) {
      case "meeting.state":
        if (message.meetingId === abandonedId) return;
        if (message.meetingId === openingId) {
          resetMeeting();
          meetingId.value = openingId;
          openingId = null;
          importedId.value = null;
        }
        awaitingSummary.value = false;
        link.value = "synced";
        if (meetingId.value && meetingId.value !== message.meetingId) {
          statusMessage.value = "伺服器找不到原本的會議紀錄，已把逐字稿存成新的一場，請再按一次整理。";
        }
        resendMissing(message.segments);
        if (!active.value) {
          socket.send({ type: "meeting.end" });
          endPending.value = false;
        }
        meetingId.value = message.meetingId;
        paragraphs.value = message.paragraphs;
        segments.value = message.segments;
        summary.value = message.summary;
        version.value = message.version;
        status.value = message.status;
        lastSummarizedAt.value = message.lastSummarizedAt;
        break;
      case "meeting.resume_failed":
        if (message.meetingId !== openingId) break;
        openingId = null;
        importOpenFailed.value = true;
        errorMessage.value = `${message.message}。紀錄的預期位置是 data/meetings/${message.meetingId}.json，可重試或放棄。`;
        break;
      case "transcript.accepted":
        pending.value = pending.value.filter((s) => s.id !== message.segment.id);
        segments.value.push(message.segment);
        break;
      case "paragraph.opened":
        paragraphs.value.push(message.paragraph);
        break;
      case "paragraph.closed": {
        const target = paragraphs.value.find((p) => p.id === message.paragraphId);
        if (target) target.endSec = message.endSec;
        break;
      }
      case "summary.updated":
        markChanges(summary.value, message.version.summary);
        summary.value = message.version.summary;
        version.value = message.version.version;
        lastSummarizedAt.value = message.version.at;
        lastUsage.value = message.version.usage;
        for (const p of paragraphs.value) if (message.version.paragraphIds.includes(p.id)) p.summarized = true;
        errorMessage.value = null;
        break;
      case "summary.status":
        awaitingSummary.value = false;
        status.value = message.state;
        statusMessage.value = message.message ?? null;
        break;
      case "error":
        awaitingSummary.value = false;
        errorMessage.value = message.message;
        break;
    }
    openImported();
  }

  /** 比對新舊摘要，找出新增或內容變更的項目 id，給卡片高亮用 */
  function markChanges(previous: Summary | null, next: Summary): void {
    const prevMap = new Map<string, string>();
    if (previous) {
      for (const list of [previous.topics, previous.decisions, previous.actionItems, previous.openQuestions]) {
        for (const item of list) prevMap.set(item.id, JSON.stringify(item));
      }
    }
    const changed = new Set<string>();
    for (const list of [next.topics, next.decisions, next.actionItems, next.openQuestions]) {
      for (const item of list) {
        if (prevMap.get(item.id) !== JSON.stringify(item)) changed.add(item.id);
      }
    }
    changedIds.value = changed;
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      changedIds.value = new Set();
    }, HIGHLIGHT_MS);
  }

  /** 要收電腦聲音時，先取得音訊成功才開始會議；失敗時保留原本的內容 */
  async function startMeeting(shareComputerAudio = false): Promise<void> {
    if (starting.value || importing.value || switchBlocker.value) return;
    let audio: MeetingAudio | null = null;
    if (shareComputerAudio) {
      starting.value = true;
      errorMessage.value = null;
      try {
        audio = await meetingAudio.acquire();
      } catch (error) {
        errorMessage.value = error instanceof AudioCaptureError ? error.message : `無法取得音訊：${String(error)}`;
        return;
      } finally {
        starting.value = false;
      }
    }
    // 等待音訊期間可能斷線重連或出現未送達的句子，此時保留原會議
    if (switchBlocker.value) {
      audio?.release();
      errorMessage.value = `未開始新會議，請稍後再試：${switchBlocker.value}`;
      return;
    }
    if (!socket.send({ type: "meeting.start" })) {
      audio?.release();
      errorMessage.value = "尚未連上伺服器，請確認後端已啟動";
      return;
    }
    link.value = "syncing";
    recording.errorMessage.value = null;
    resetMeeting();
    const now = Date.now();
    startedAt.value = new Date(now).toISOString();
    active.value = true;
    speech.start(now, audio);
  }

  function endMeeting(): void {
    speech.stop();
    active.value = false;
    // 斷線中就先記著，重連補送完逐字稿後再結束
    endPending.value = link.value !== "synced" || !socket.send({ type: "meeting.end" });
  }

  /** 唯一會呼叫模型的入口，會議結束後也能用：先逼出最後一句 final，再送 summary.request */
  async function summarize(glossary: string): Promise<void> {
    if (importing.value || summarizing.value) return;
    summarizing.value = true;
    try {
      await speech.flush();
    } catch (error) {
      console.warn("[meeting] flush 失敗，直接送出", error);
    } finally {
      summarizing.value = false;
    }
    // 斷線時不代為排隊，重連後由使用者自己再按
    if (link.value !== "synced" || !socket.send({ type: "summary.request", glossary })) {
      errorMessage.value = "與伺服器斷線，無法整理，連上後請再按一次";
      return;
    }
    awaitingSummary.value = true;
    errorMessage.value = null;
  }

  function downloadTranscript(): void {
    const lines = allSegments.value.map((s) => `[${formatClock(s.startSec)}] ${s.text}`);
    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${meetingId.value ?? "meeting"}-逐字稿.txt`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  socket.connect();

  return {
    meetingId, startedAt, active, paragraphs, segments: allSegments, summary, version, status: summaryStatus, statusMessage,
    lastSummarizedAt, lastUsage, errorMessage, connectionNotice, changedIds, hasUnsummarized,
    connected: socket.connected, listening: speech.listening, interim: speech.interim,
    speechSupported: speech.supported, speechError: speech.errorMessage,
    starting, audioSourceLabel, audioInterrupted, computerAudioSupported: meetingAudio.supported, audioWarning: meetingAudio.warning,
    startMeeting, endMeeting, summarize, downloadTranscript,
    blockedReason, canStart: computed(() => switchBlocker.value === null),
    finishStuck: speech.finishStuck, abandonFinal: speech.abandonFinal,
    importing, canImport, importRecording, cancelImport, retryImport, importOpenFailed,
    importPhase: recording.phase, importProgress: recording.progress, importError: recording.errorMessage,
  };
}
