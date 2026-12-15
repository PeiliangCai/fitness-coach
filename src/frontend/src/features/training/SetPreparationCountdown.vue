<script setup lang="ts">
defineProps<{ seconds: number }>()
</script>

<template>
  <p class="set-preparation-number" role="timer" aria-live="off" :aria-label="`准备倒计时，${seconds} 秒`">{{ seconds }}</p>
</template>

<style scoped>
.set-preparation-number {
  color: var(--on-dark);
  font-size: clamp(2.75rem, 10vw, 4.5rem);
  font-variant-numeric: tabular-nums;
  font-weight: 750;
  line-height: 1;
  text-align: center;
}
</style>
