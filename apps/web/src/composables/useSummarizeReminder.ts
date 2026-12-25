import { computed, onBeforeUnmount, ref, type Ref } from "vue";

/**
 * 只負責算「距上次整理幾分鐘」並判斷是否超過門檻。
 * 這裡不會、也不可以觸發任何送出動作。
 */
export function useSummarizeReminder(lastSummarizedAt: Ref<string | null>, meetingStartedAt: Ref<string | null>, thresholdMinutes: Ref<number>) {
  const now = ref(Date.now());
  const timer = setInterval(() => {
    now.value = Date.now();
  }, 15_000);
  onBeforeUnmount(() => clearInterval(timer));

  const minutesSince = computed<number | null>(() => {
    const base = lastSummarizedAt.value ?? meetingStartedAt.value;
    if (!base) return null;
    return Math.floor((now.value - new Date(base).getTime()) / 60_000);
  });

  const overdue = computed(() => minutesSince.value !== null && minutesSince.value >= thresholdMinutes.value);

  return { minutesSince, overdue };
}
