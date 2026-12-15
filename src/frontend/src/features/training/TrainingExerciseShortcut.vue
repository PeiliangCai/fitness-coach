<script setup lang="ts">
import type { PlanExercise } from '../../core/types'
import AppIcon from '../../ui/AppIcon.vue'
import { formatDuration } from '../records/localDate'

defineProps<{
  exercise: PlanExercise & { remaining: number }
  active?: boolean
  selected?: boolean
  disabled?: boolean
  detailed?: boolean
}>()
defineEmits<{ open: [] }>()
</script>

<template>
  <button class="exercise-shortcut" type="button" :aria-current="active || selected ? 'true' : undefined"
    :disabled="disabled" @click="$emit('open')">
    <span class="exercise-copy">
      <strong>{{ exercise.name }}</strong>
      <span class="exercise-targets">
        <span>{{ exercise.remaining }} {{ exercise.remaining === exercise.sets ? '组' : '组待练' }}</span>
        <span>{{ exercise.repsMin }}–{{ exercise.repsMax }} 次</span>
        <span>{{ exercise.weightKg }} kg</span>
      </span>
      <span v-if="active" class="section-subtitle">本组进行中</span>
      <span v-else-if="selected" class="section-subtitle">下一组 · 第 {{ exercise.sets - exercise.remaining + 1 }} / {{ exercise.sets }} 组</span>
      <span v-else-if="detailed" class="section-subtitle">组间休息 {{ formatDuration(exercise.restSeconds) }}</span>
    </span>
    <AppIcon name="arrow-right" />
  </button>
</template>

<style scoped>
.exercise-shortcut {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-8);
  inline-size: 100%;
  min-block-size: var(--touch-target);
  padding: var(--space-8) var(--space-12);
  border: 1px solid var(--line);
  border-radius: .65rem;
  background: var(--white);
  color: var(--ink);
  text-align: start;
  overflow-wrap: anywhere;
}
.exercise-shortcut[aria-current='true'] { border-color: var(--teal); background: var(--teal-soft); }
.exercise-shortcut:enabled:active { background: var(--teal-pressed); }
.exercise-shortcut:disabled .app-icon { visibility: hidden; }
.exercise-shortcut .app-icon { color: var(--teal); }
.exercise-copy { display: grid; gap: var(--space-4); line-height: 1.3; }
.exercise-targets { display: flex; flex-wrap: wrap; gap: var(--space-4) var(--space-12); color: var(--muted); font-size: .85rem; }

@media (hover: hover) {
  .exercise-shortcut:enabled:hover { border-color: var(--teal); }
}
@media (prefers-reduced-motion: no-preference) {
  .exercise-shortcut { transition: background-color var(--press-duration) ease-out; }
}
</style>
