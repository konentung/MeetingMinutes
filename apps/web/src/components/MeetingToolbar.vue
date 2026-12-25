<script setup lang="ts">
import type { SummaryStatus } from "@meeting-minutes/shared";

const props = defineProps<{
  active: boolean;
  connected: boolean;
  listening: boolean;
  status: SummaryStatus;
  canSummarize: boolean;
  minutesSince: number | null;
  overdue: boolean;
  hasTranscript: boolean;
}>();

const emit = defineEmits<{
  start: [];
  end: [];
  summarize: [];
  download: [];
}>();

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

      <span
        class="d-inline-flex align-items-center gap-2 small"
        :class="listening ? 'status-live rounded-pill px-3 py-1 text-primary fw-semibold' : 'text-secondary'"
        :title="listening ? '麥克風收音中' : '麥克風未收音'"
      >
        <span class="status-dot" :class="{ 'is-on': listening, 'is-breathing': active && listening }" aria-hidden="true"></span>
        {{ listening ? "收音中" : "麥克風未收音" }}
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

      <button v-if="!active" type="button" class="btn btn-outline-primary" :disabled="!connected" @click="emit('start')">
        開始會議
      </button>
      <button v-else type="button" class="btn btn-outline-danger" @click="emit('end')">結束會議</button>

      <button
        type="button"
        class="btn btn-primary fw-semibold px-4"
        :disabled="status !== 'idle' || !canSummarize"
        :title="`快捷鍵 ${shortcutLabel}`"
        @click="emit('summarize')"
      >
        <span v-if="status !== 'idle'" class="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>
        {{ summarizeLabel() }}
      </button>
    </div>
  </div>
</template>
