<script setup lang="ts">
import { computed } from "vue";
import { formatClock, type Paragraph, type SummaryStatus, type TranscriptSegment } from "@meeting-minutes/shared";

const props = defineProps<{
  active: boolean;
  paragraphs: Paragraph[];
  segments: TranscriptSegment[];
  interim: string;
  status: SummaryStatus;
}>();

/** 空狀態文字：會議中、已結束（有段落代表開過會）、還沒開始 */
const emptyState = computed(() => {
  if (props.active) return { title: "還沒有逐字稿", hint: "等待說話中，內容會出現在這裡。" };
  if (props.paragraphs.length > 0) return { title: "沒有逐字稿", hint: "這場會議沒有記錄到任何逐字稿。" };
  return { title: "還沒有逐字稿", hint: "按「開始會議」後，說話內容會出現在這裡。" };
});

/** 依段落分組；只有「整理到目前為止」才會產生新段落 */
const grouped = computed(() =>
  props.paragraphs.map((p) => ({
    paragraph: p,
    lines: props.segments.filter((s) => s.paragraphId === p.id),
  })),
);
</script>

<template>
  <section class="d-flex flex-column">
    <div class="d-flex justify-content-between align-items-baseline">
      <h2 class="section-title">逐字稿</h2>
      <small class="text-secondary">{{ segments.length }} 句</small>
    </div>

    <template v-for="group in grouped" :key="group.paragraph.id">
      <section v-if="group.lines.length > 0 || (active && group.paragraph.endSec === null)" class="transcript-group">
        <div class="d-flex align-items-center gap-2 mb-2 small text-secondary">
          <span class="fw-semibold">段落 {{ group.paragraph.index + 1 }}</span>
          <span v-if="group.paragraph.summarized" class="badge tag-done text-primary">已整理</span>
          <span v-else-if="group.paragraph.endSec !== null" class="badge border text-secondary">{{ status === "idle" ? "尚未整理" : "整理中" }}</span>
          <span v-else class="badge border text-secondary">{{ active ? "進行中" : "未整理" }}</span>
        </div>
        <div class="transcript-lines">
          <template v-for="line in group.lines" :key="line.id">
            <span class="transcript-time text-secondary font-monospace small text-end">{{ formatClock(line.startSec) }}</span>
            <span>{{ line.text }}</span>
          </template>
        </div>
      </section>
    </template>

    <div v-if="segments.length === 0 && !interim" class="flex-grow-1 d-flex flex-column justify-content-center text-center py-5">
      <p class="mb-1">{{ emptyState.title }}</p>
      <p class="small text-secondary mb-0">{{ emptyState.hint }}</p>
    </div>

    <p v-if="interim" class="interim text-secondary mt-3 mb-0 ps-3">
      <span class="badge border text-secondary me-2">辨識中</span>{{ interim }}
    </p>
  </section>
</template>
