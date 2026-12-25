<script setup lang="ts">
const reminderMinutes = defineModel<number>("reminderMinutes", { required: true });
const glossary = defineModel<string>("glossary", { required: true });
</script>

<template>
  <div id="settings-collapse" class="collapse">
    <div class="px-3 px-lg-4 pt-3">
      <div class="row g-3 bg-white border rounded-3 m-0 px-2 pt-0 pb-3">
        <div class="col-12 col-md-4">
          <label for="reminder-minutes" class="form-label small">幾分鐘沒整理就提醒</label>
          <input id="reminder-minutes" v-model.number="reminderMinutes" type="number" class="form-control" min="1" max="120" />
          <div class="form-text">只提醒，不會自動送出。</div>
        </div>
        <div class="col-12 col-md-8">
          <label for="glossary" class="form-label small">術語表（每行一個，幫助修正同音錯字）</label>
          <textarea id="glossary" v-model="glossary" class="form-control" rows="3" placeholder="例如：Kubernetes&#10;OKR&#10;張經理"></textarea>
        </div>
      </div>
    </div>
  </div>
</template>
