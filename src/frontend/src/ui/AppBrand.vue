<script setup lang="ts">
import { appName } from '../core/brand'
import icon from '../assets/brand/app-icon.png'

defineProps<{ poster?: boolean }>()
</script>

<template>
  <span class="app-brand" :class="{ 'app-brand-poster': poster }">
    <img class="brand-mark" :src="icon" width="144" height="144" alt="" draggable="false" />
    <span class="brand-wordmark">{{ appName }}</span>
  </span>
</template>

<style scoped>
.app-brand {
  display: inline-flex;
  align-items: center;
  gap: var(--space-8);
  min-inline-size: 0;
  font-size: 1rem;
  font-weight: 780;
  line-height: 1.15;
}
.brand-mark {
  flex: none;
  inline-size: 1.875rem;
  block-size: 1.875rem;
  border-radius: .5rem;
}
.brand-wordmark { white-space: nowrap; }
.app-brand-poster {
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-16);
}
.app-brand-poster .brand-mark {
  inline-size: 2.5rem;
  block-size: 2.5rem;
}
.app-brand-poster .brand-wordmark {
  font-size: clamp(2.75rem, calc(1.8rem + 5vw), 6rem);
  font-weight: 900;
  letter-spacing: -.045em;
  line-height: 1.04;
}
</style>
