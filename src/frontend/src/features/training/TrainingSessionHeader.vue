<script setup lang="ts">
import SportMusic from '../music/SportMusic.vue'
import AppIcon from '../../ui/AppIcon.vue'
import { displayDate } from '../records/localDate'

defineProps<{ title: string; date: string; music?: boolean; planName?: string; planRound?: number }>()
const emit = defineEmits<{ back: [] }>()
</script>

<template>
  <header class="session-heading">
    <div class="session-heading-top">
      <button type="button" class="button ghost session-back" @click="emit('back')">
        <AppIcon name="chevron-left" /> 今日训练
      </button>
      <SportMusic v-if="music" />
      <time v-else :datetime="date">{{ displayDate(date, true) }}</time>
    </div>
    <h1 tabindex="-1">{{ title }}<time v-if="music" class="session-date" :datetime="date">{{ displayDate(date, true) }}</time></h1>
    <p v-if="planName || planRound" class="section-subtitle">
      {{ planName }}<span v-if="planRound">{{ planName ? ' · ' : '' }}第 {{ planRound }} 轮</span>
    </p>
  </header>
</template>

<style scoped>
.session-heading { display: grid; gap: var(--space-4); min-inline-size: 0; overflow-wrap: anywhere; }
.session-heading-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0 var(--space-12);
  color: var(--muted);
  font-size: .875rem;
  font-variant-numeric: tabular-nums;
}
.session-heading-top .session-back { margin-inline-start: calc(-1 * var(--space-8)); padding-inline: var(--space-8); }
.session-back .app-icon { inline-size: 1rem; block-size: 1rem; }
.session-heading h1 { font-size: clamp(1.4rem, 6vw, 2rem); line-height: 1.18; }
.session-date { margin-inline-start:.625rem; font:500 .8125rem/1.4 var(--font-body); color:var(--muted); white-space:nowrap; }
.session-heading > p { line-height: 1.35; }

@media (min-width: 42rem) and (orientation: landscape) {
  .session-heading {
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas: 'back title date' '. metadata metadata';
    align-items: center;
    column-gap: var(--space-12);
  }
  .session-heading-top { display: contents; }
  .session-back { grid-area: back; }
  .session-heading-top time, .session-heading-top :deep(.listen) { grid-area: date; }
  .session-heading h1 { grid-area: title; }
  .session-date { margin-inline-start:.625rem; font:500 .8125rem/1.4 var(--font-body); color:var(--muted); white-space:nowrap; }
.session-heading > p { grid-area: metadata; }
}
</style>
