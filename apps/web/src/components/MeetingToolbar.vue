<script setup lang="ts">
import type { SummaryStatus } from "@meeting-minutes/shared";
import { ref } from "vue";
import type { ImportPhase } from "../composables/useRecordingImport";

const props = defineProps<{
  active: boolean;
  connected: boolean;
  listening: boolean;
  starting: boolean;
  audioSourceLabel: string;
  audioInterrupted: boolean;
  computerAudioSupported: boolean;
  status: SummaryStatus;
  canSummarize: boolean;
  minutesSince: number | null;
  overdue: boolean;
  hasTranscript: boolean;
  canImport: boolean;
  canStart: boolean;
  blockedReason: string | null;
  importing: boolean;
  importPhase: ImportPhase;
  importOpenFailed: boolean;
  importProgress: number;
}>();

const emit = defineEmits<{
  start: [shareComputerAudio: boolean];
  end: [];
  summarize: [];
  download: [];
  import: [file: File];
  cancelImport: [];
  retryImport: [];
}>();

const shareComputerAudio = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

function onFileSelected(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // 清掉選取值，同一個檔案才能再選一次
  input.value = "";
  if (file) emit("import", file);
}

function importLabel(): string {
  if (props.importPhase === "uploading") return `上傳中 ${props.importProgress}%`;
  if (props.importPhase === "transcribing") return "辨識中…";
  return props.importOpenFailed ? "開啟失敗" : "等待開啟…";
}

const isMac = navigator.platform.toUpperCase().includes("MAC");
const shortcutLabel = isMac ? "⌘ + Enter" : "Ctrl + Enter";

function summarizeLabel(): string {
  if (props.status === "running") return "整理中…";
  if (props.status === "queued") return "排隊中…";
  return "整理到目前為止";
}
</script>

<template>
  <div class="d-flex flex-wrap align-items-center column-gap-4 row-gap-2">
    <div class="d-flex flex-wrap align-items-center column-gap-3 row-gap-1">
      <h1 class="h5 fw-semibold mb-0">會議重點整理</h1>

      <span v-if="audioInterrupted" class="d-inline-flex align-items-center gap-2 small badge text-bg-warning py-2" title="收音已中斷">
        <span class="status-dot" aria-hidden="true"></span>
        收音已中斷
      </span>
      <span
        v-else
        class="d-inline-flex align-items-center gap-2 small"
        :class="listening ? 'status-live rounded-pill px-3 py-1 text-primary fw-semibold' : 'text-secondary'"
        :title="listening ? `${audioSourceLabel}收音中` : '麥克風未收音'"
      >
        <span class="status-dot" :class="{ 'is-on': listening, 'is-breathing': active && listening }" aria-hidden="true"></span>
        {{ listening ? `收音中：${audioSourceLabel}` : "麥克風未收音" }}
      </span>
      <span
        class="d-inline-flex align-items-center gap-2 small"
        :class="connected ? 'text-secondary' : 'badge text-bg-warning py-2'"
        :title="connected ? '伺服器已連線' : '伺服器未連線'"
      >
        <span class="status-dot" :class="{ 'is-on': connected }" aria-hidden="true"></span>
        <span v-if="connected">伺服器<span class="visually-hidden">已連線</span></span>
        <span v-else>伺服器未連線</span>
      </span>
    </div>

    <div class="d-flex flex-wrap align-items-center gap-2 ms-lg-auto">
      <span v-if="active && minutesSince !== null" class="small" :class="overdue ? 'badge text-bg-warning py-2' : 'text-secondary'">
        距上次整理 {{ minutesSince }} 分鐘
      </span>

      <button
        type="button"
        class="btn btn-quiet"
        data-bs-toggle="collapse"
        data-bs-target="#settings-collapse"
        aria-expanded="false"
        aria-controls="settings-collapse"
      >
        設定
      </button>
      <button type="button" class="btn btn-quiet" :disabled="!hasTranscript" @click="emit('download')">下載逐字稿</button>

      <span v-if="blockedReason" class="small text-secondary" role="status">{{ blockedReason }}</span>

      <input ref="fileInput" type="file" class="d-none" accept="video/*,audio/*,.mkv,.webm" @change="onFileSelected" />
      <template v-if="importing">
        <span class="d-inline-flex align-items-center gap-2 small text-secondary" role="status">
          <span v-if="!importOpenFailed" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
          {{ importLabel() }}
        </span>
        <button v-if="importOpenFailed" type="button" class="btn btn-quiet" @click="emit('retryImport')">重試開啟</button>
        <button type="button" class="btn btn-quiet" @click="emit('cancelImport')">
          {{ importPhase === "idle" ? "放棄開啟" : "取消匯入" }}
        </button>
      </template>
      <button v-else type="button" class="btn btn-quiet" :disabled="!canImport" @click="fileInput?.click()">匯入影片／錄音</button>

      <div v-if="computerAudioSupported" class="form-check mb-0">
        <input
          id="share-computer-audio"
          v-model="shareComputerAudio"
          type="checkbox"
          class="form-check-input"
          :disabled="active || starting"
        />
        <label class="form-check-label small" for="share-computer-audio">同時收電腦聲音</label>
      </div>
      <button
        v-if="!active"
        type="button"
        class="btn btn-outline-primary"
        :disabled="!connected || starting || importing || !canStart"
        @click="emit('start', shareComputerAudio)"
      >
        開始會議
      </button>
      <button v-else type="button" class="btn btn-outline-danger" @click="emit('end')">結束會議</button>

      <button
        type="button"
        class="btn btn-primary fw-semibold px-4"
        :disabled="status !== 'idle' || !canSummarize || importing"
        :title="`快捷鍵 ${shortcutLabel}`"
        @click="emit('summarize')"
      >
        <span v-if="status !== 'idle'" class="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>
        {{ summarizeLabel() }}
      </button>
    </div>
  </div>
</template>
