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
  <section class="d-flex flex-column">
    <div v-if="!summary" class="flex-grow-1 d-flex flex-column justify-content-center text-center py-5">
      <p class="mb-1">尚未整理</p>
      <p class="small text-secondary mb-0">講到一個段落後，按「整理到目前為止」，脈絡與重點會出現在這裡。</p>
    </div>

    <template v-else>
      <section class="summary-section">
        <div class="d-flex flex-wrap justify-content-between align-items-baseline column-gap-3">
          <h2 class="section-title">會議脈絡</h2>
          <small class="summary-meta text-secondary">
            v{{ version }} · {{ timeLabel(lastSummarizedAt) }}
            <span v-if="lastUsage" :title="`cache read ${lastUsage.cacheReadTokens} / write ${lastUsage.cacheWriteTokens}`">
              · {{ lastUsage.inputTokens + lastUsage.cacheReadTokens }} in / {{ lastUsage.outputTokens }} out
            </span>
          </small>
        </div>
        <p class="summary-context fs-5 mb-0">{{ summary.context }}</p>
      </section>

      <section class="summary-section">
        <h2 class="section-title">主題 <span class="fw-normal text-secondary">{{ summary.topics.length }}</span></h2>
        <ul class="list-unstyled d-grid gap-3 mb-0">
          <li v-for="t in summary.topics" :key="t.id" class="summary-item" :class="{ 'is-changed': changedIds.has(t.id) }">
            <div class="d-flex justify-content-between align-items-baseline gap-3">
              <span class="fw-semibold">{{ t.title }}</span>
              <small class="text-secondary font-monospace text-nowrap flex-shrink-0">{{ formatClock(t.startSec) }}</small>
            </div>
            <div>{{ t.summary }}</div>
          </li>
        </ul>
      </section>

      <section class="summary-section">
        <h2 class="section-title">決議 <span class="fw-normal text-secondary">{{ summary.decisions.length }}</span></h2>
        <p v-if="summary.decisions.length === 0" class="text-secondary small mb-0">尚無</p>
        <ul v-else class="list-unstyled d-grid gap-3 mb-0">
          <li v-for="d in summary.decisions" :key="d.id" class="summary-item" :class="{ 'is-changed': changedIds.has(d.id) }">
            <div class="d-flex justify-content-between align-items-baseline gap-3">
              <span :class="{ 'text-decoration-line-through text-secondary': d.status === 'superseded' }">{{ d.text }}</span>
              <small class="text-secondary font-monospace text-nowrap flex-shrink-0">{{ formatClock(d.atSecond) }}</small>
            </div>
            <div v-if="d.note" class="small text-secondary">{{ d.note }}</div>
          </li>
        </ul>
      </section>

      <section class="summary-section">
        <h2 class="section-title">待辦 <span class="fw-normal text-secondary">{{ summary.actionItems.length }}</span></h2>
        <p v-if="summary.actionItems.length === 0" class="text-secondary small mb-0">尚無</p>
        <ul v-else class="list-unstyled d-grid gap-3 mb-0">
          <li v-for="a in summary.actionItems" :key="a.id" class="summary-item" :class="{ 'is-changed': changedIds.has(a.id) }">
            <div :class="{ 'text-decoration-line-through text-secondary': a.status !== 'open' }">{{ a.task }}</div>
            <div class="d-flex flex-wrap column-gap-4 small text-secondary">
              <span>
                負責人
                <span class="ms-1" :class="{ 'text-primary fw-semibold': a.owner && a.status === 'open' }">{{ a.owner ?? "待指派" }}</span>
              </span>
              <span v-if="a.due">期限 <span class="ms-1" :class="{ 'text-body fw-semibold': a.status === 'open' }">{{ a.due }}</span></span>
            </div>
          </li>
        </ul>
      </section>

      <section class="summary-section">
        <h2 class="section-title">未決問題 <span class="fw-normal text-secondary">{{ summary.openQuestions.length }}</span></h2>
        <p v-if="summary.openQuestions.length === 0" class="text-secondary small mb-0">尚無</p>
        <ul v-else class="list-unstyled d-grid gap-3 mb-0">
          <li v-for="q in summary.openQuestions" :key="q.id" class="summary-item" :class="{ 'is-changed': changedIds.has(q.id) }">
            {{ q.text }}
          </li>
        </ul>
      </section>
    </template>
  </section>
</template>
