<script setup lang="ts">
import { formatClock, type Summary, type UsageRecord } from "@meeting-minutes/shared";

defineProps<{
  summary: Summary | null;
  version: number;
  lastSummarizedAt: string | null;
  lastUsage: UsageRecord | null;
  changedIds: Set<string>;
}>();

function timeLabel(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }) : "";
}
</script>

<template>
  <section>
    <p v-if="!summary" class="text-secondary mb-0">
      尚未整理。講到一個段落後，按「整理到目前為止」，脈絡與重點會出現在這裡。
    </p>

    <template v-else>
      <section class="summary-section">
        <div class="d-flex flex-wrap justify-content-between align-items-baseline column-gap-3">
          <h2 class="section-title">會議脈絡</h2>
          <small class="text-secondary">
            v{{ version }} · {{ timeLabel(lastSummarizedAt) }}
            <span v-if="lastUsage" :title="`cache read ${lastUsage.cacheReadTokens} / write ${lastUsage.cacheWriteTokens}`">
              · {{ lastUsage.inputTokens + lastUsage.cacheReadTokens }} in / {{ lastUsage.outputTokens }} out
            </span>
          </small>
        </div>
        <p class="fs-5 mb-0">{{ summary.context }}</p>
      </section>

      <section class="summary-section">
        <h2 class="section-title">主題 <span class="fw-normal text-secondary">{{ summary.topics.length }}</span></h2>
        <ul class="list-unstyled d-grid gap-2 mb-0">
          <li v-for="t in summary.topics" :key="t.id" class="summary-item" :class="{ 'is-changed': changedIds.has(t.id) }">
            <div class="d-flex justify-content-between align-items-baseline gap-3">
              <span class="fw-semibold">{{ t.title }}</span>
              <small class="text-secondary font-monospace">{{ formatClock(t.startSec) }}</small>
            </div>
            <div>{{ t.summary }}</div>
          </li>
        </ul>
      </section>

      <section class="summary-section">
        <h2 class="section-title">決議 <span class="fw-normal text-secondary">{{ summary.decisions.length }}</span></h2>
        <p v-if="summary.decisions.length === 0" class="text-secondary small mb-0">尚無</p>
        <ul v-else class="list-unstyled d-grid gap-2 mb-0">
          <li v-for="d in summary.decisions" :key="d.id" class="summary-item" :class="{ 'is-changed': changedIds.has(d.id) }">
            <div class="d-flex justify-content-between align-items-baseline gap-3">
              <span :class="{ 'text-decoration-line-through text-secondary': d.status === 'superseded' }">{{ d.text }}</span>
              <small class="text-secondary font-monospace">{{ formatClock(d.atSecond) }}</small>
            </div>
            <div v-if="d.note" class="small text-secondary">{{ d.note }}</div>
          </li>
        </ul>
      </section>

      <section class="summary-section">
        <h2 class="section-title">待辦 <span class="fw-normal text-secondary">{{ summary.actionItems.length }}</span></h2>
        <p v-if="summary.actionItems.length === 0" class="text-secondary small mb-0">尚無</p>
        <ul v-else class="list-unstyled d-grid gap-2 mb-0">
          <li v-for="a in summary.actionItems" :key="a.id" class="summary-item" :class="{ 'is-changed': changedIds.has(a.id) }">
            <div :class="{ 'text-decoration-line-through text-secondary': a.status !== 'open' }">{{ a.task }}</div>
            <div class="small text-secondary">
              <span :class="{ 'text-primary fw-semibold': a.owner && a.status === 'open' }">{{ a.owner ?? "待指派" }}</span>
              <span v-if="a.due"> · {{ a.due }}</span>
            </div>
          </li>
        </ul>
      </section>

      <section class="summary-section">
        <h2 class="section-title">未決問題 <span class="fw-normal text-secondary">{{ summary.openQuestions.length }}</span></h2>
        <p v-if="summary.openQuestions.length === 0" class="text-secondary small mb-0">尚無</p>
        <ul v-else class="list-unstyled d-grid gap-2 mb-0">
          <li v-for="q in summary.openQuestions" :key="q.id" class="summary-item" :class="{ 'is-changed': changedIds.has(q.id) }">
            {{ q.text }}
          </li>
        </ul>
      </section>
    </template>
  </section>
</template>
