<script setup lang="ts">
import { computed } from "vue";
import { formatClock, type Paragraph, type TranscriptSegment } from "@meeting-minutes/shared";

const props = defineProps<{
  paragraphs: Paragraph[];
  segments: TranscriptSegment[];
  interim: string;
}>();

/** 依段落分組；只有「整理到目前為止」才會產生新段落 */
const grouped = computed(() =>
  props.paragraphs.map((p) => ({
    paragraph: p,
    lines: props.segments.filter((s) => s.paragraphId === p.id),
  })),
);
</script>

<template>
  <section>
    <div class="d-flex justify-content-between align-items-baseline">
      <h2 class="section-title">逐字稿</h2>
      <small class="text-secondary">{{ segments.length }} 句</small>
    </div>

    <p v-if="segments.length === 0 && !interim" class="text-secondary mb-0">按「開始會議」後，說話內容會出現在這裡。</p>

    <template v-for="group in grouped" :key="group.paragraph.id">
      <section v-if="group.lines.length > 0 || group.paragraph.endSec === null" class="transcript-group">
        <div class="d-flex align-items-center gap-2 mb-2 small text-secondary">
          <span class="fw-semibold">段落 {{ group.paragraph.index + 1 }}</span>
          <span v-if="group.paragraph.summarized" class="text-primary">已整理</span>
          <span v-else-if="group.paragraph.endSec !== null">整理中</span>
          <span v-else>進行中</span>
        </div>
        <div class="transcript-lines">
          <template v-for="line in group.lines" :key="line.id">
            <span class="text-secondary font-monospace small">{{ formatClock(line.startSec) }}</span>
            <span>{{ line.text }}</span>
          </template>
        </div>
      </section>
    </template>

    <p v-if="interim" class="text-secondary mt-2 mb-0">{{ interim }}</p>
  </section>
</template>
