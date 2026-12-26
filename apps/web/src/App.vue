<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import MeetingToolbar from "./components/MeetingToolbar.vue";
import SettingsPanel from "./components/SettingsPanel.vue";
import SummaryPanel from "./components/SummaryPanel.vue";
import TranscriptPanel from "./components/TranscriptPanel.vue";
import { useMeeting } from "./composables/useMeeting";
import { useSummarizeReminder } from "./composables/useSummarizeReminder";

const meeting = useMeeting();
const reminderMinutes = ref(10);
const glossary = ref("");
const reminder = useSummarizeReminder(meeting.lastSummarizedAt, meeting.startedAt, reminderMinutes);


function onSummarize(): void {
  if (!meeting.hasUnsummarized.value || meeting.status.value !== "idle") return;
  void meeting.summarize(glossary.value);
}

/** Cmd/Ctrl + Enter = 整理到目前為止 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    onSummarize();
  }
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <div class="app-shell">
    <header class="app-header bg-white border-bottom px-3 px-lg-4 py-2">
      <MeetingToolbar
        :active="meeting.active.value"
        :connected="meeting.connected.value"
        :listening="meeting.listening.value"
        :starting="meeting.starting.value"
        :audio-source-label="meeting.audioSourceLabel.value"
        :audio-interrupted="meeting.audioInterrupted.value"
        :computer-audio-supported="meeting.computerAudioSupported"
        :status="meeting.status.value"
        :can-summarize="meeting.hasUnsummarized.value"
        :minutes-since="meeting.active.value ? reminder.minutesSince.value : null"
        :overdue="reminder.overdue.value"
        :has-transcript="meeting.segments.value.length > 0"
        :can-import="meeting.canImport.value"
        :can-start="meeting.canStart.value"
        :blocked-reason="meeting.blockedReason.value"
        :importing="meeting.importing.value"
        :import-phase="meeting.importPhase.value"
        :import-open-failed="meeting.importOpenFailed.value"
        :import-progress="meeting.importProgress.value"
        @import="meeting.importRecording"
        @cancel-import="meeting.cancelImport"
        @retry-import="meeting.retryImport"
        @start="meeting.startMeeting"
        @end="meeting.endMeeting"
        @summarize="onSummarize"
        @download="meeting.downloadTranscript"
      />
    </header>

    <SettingsPanel v-model:reminder-minutes="reminderMinutes" v-model:glossary="glossary" />

    <div>
      <div v-if="!meeting.speechSupported" class="alert alert-warning rounded-3 mx-3 mx-lg-4 mt-3 mb-0 py-2">此瀏覽器不支援語音辨識，即時收音請改用 Chrome；匯入影片／錄音仍可使用。</div>
      <div v-if="meeting.importError.value" class="alert alert-danger rounded-3 mx-3 mx-lg-4 mt-3 mb-0 py-2">{{ meeting.importError.value }}</div>
      <div v-if="meeting.speechError.value" class="alert alert-danger rounded-3 mx-3 mx-lg-4 mt-3 mb-0 py-2">{{ meeting.speechError.value }}</div>
      <div v-if="meeting.finishStuck.value" class="alert alert-warning d-flex flex-wrap align-items-center gap-2 rounded-3 mx-3 mx-lg-4 mt-3 mb-0 py-2">
        <span>一直等不到最後一句的辨識結果。按「不等最後一句」後，還沒定稿的那一句不會保留，也不會存進逐字稿或送去整理。</span>
        <button type="button" class="btn btn-quiet ms-auto" @click="meeting.abandonFinal">不等最後一句</button>
      </div>
      <div v-if="meeting.audioWarning.value" class="alert alert-warning rounded-3 mx-3 mx-lg-4 mt-3 mb-0 py-2">{{ meeting.audioWarning.value }}</div>
      <div v-if="meeting.connectionNotice.value" class="alert alert-warning rounded-3 mx-3 mx-lg-4 mt-3 mb-0 py-2">{{ meeting.connectionNotice.value }}</div>
      <div v-if="meeting.errorMessage.value" class="alert alert-danger rounded-3 mx-3 mx-lg-4 mt-3 mb-0 py-2">{{ meeting.errorMessage.value }}</div>
      <div v-if="meeting.statusMessage.value" class="alert alert-info rounded-3 mx-3 mx-lg-4 mt-3 mb-0 py-2">{{ meeting.statusMessage.value }}</div>
    </div>

    <main class="app-main gap-3 p-3 p-lg-4">
      <TranscriptPanel
        class="app-panel bg-white border rounded-3 p-3 p-lg-4"
        :active="meeting.active.value"
        :paragraphs="meeting.paragraphs.value"
        :segments="meeting.segments.value"
        :interim="meeting.interim.value"
        :status="meeting.status.value"
      />
      <SummaryPanel
        class="app-panel bg-white border rounded-3 p-3 p-lg-4"
        :summary="meeting.summary.value"
        :version="meeting.version.value"
        :last-summarized-at="meeting.lastSummarizedAt.value"
        :last-usage="meeting.lastUsage.value"
        :changed-ids="meeting.changedIds.value"
      />
    </main>
  </div>
</template>
