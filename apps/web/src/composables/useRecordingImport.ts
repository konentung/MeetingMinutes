import { onBeforeUnmount, ref } from "vue";

export type ImportPhase = "idle" | "uploading" | "transcribing";

/** 與後端上限相同，太大的檔案不必傳完才知道 */
const MAX_BYTES = 8 * 1024 ** 3;

function parseResponse(text: string): { meetingId?: unknown; error?: unknown } {
  try {
    return (JSON.parse(text) as { meetingId?: unknown; error?: unknown } | null) ?? {};
  } catch {
    return {};
  }
}

/**
 * 上傳影片或錄音給後端辨識。用 XMLHttpRequest 是為了取得上傳進度。
 * 成功時把 meetingId 交給 onImported；失敗或取消不動畫面上的會議。
 */
export function useRecordingImport(onImported: (meetingId: string) => void) {
  const phase = ref<ImportPhase>("idle");
  const progress = ref(0);
  const errorMessage = ref<string | null>(null);
  let request: XMLHttpRequest | null = null;

  function finish(): void {
    request = null;
    phase.value = "idle";
  }

  function fail(message: string): void {
    finish();
    errorMessage.value = message;
  }

  function start(file: File): void {
    if (request) return;
    errorMessage.value = null;
    if (file.size === 0) return fail("檔案是空的");
    if (file.size > MAX_BYTES) return fail("檔案超過 8GB 上限");

    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress.value = Math.floor((event.loaded / event.total) * 100);
    };
    xhr.upload.onload = () => {
      if (request === xhr) phase.value = "transcribing";
    };
    xhr.onload = () => {
      const body = parseResponse(xhr.responseText);
      if (xhr.status === 201 && typeof body.meetingId === "string") {
        // 先交出 meetingId 再結束上傳狀態，匯入中的狀態才不會中斷
        onImported(body.meetingId);
        finish();
        return;
      }
      fail(typeof body.error === "string" ? body.error : `匯入失敗（${xhr.status}），請確認後端已啟動`);
    };
    xhr.onerror = () => fail("匯入時連線中斷，請確認後端已啟動後再試一次");
    xhr.onabort = finish;

    request = xhr;
    progress.value = 0;
    phase.value = "uploading";
    try {
      xhr.open("POST", "/api/recordings");
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.send(file);
    } catch (error) {
      fail(`無法上傳檔案：${String(error)}`);
    }
  }

  function cancel(): void {
    request?.abort();
  }

  onBeforeUnmount(cancel);

  return { phase, progress, errorMessage, start, cancel };
}
