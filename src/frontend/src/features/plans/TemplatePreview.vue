<script setup lang="ts">
import { formatDuration } from '../records/localDate'
import type { PlanTemplate } from '../records/types'

defineProps<{ template: PlanTemplate }>()
</script>

<template>
  <div class="stack">
    <h3>{{ template.name }}</h3>
    <ol class="divider-list template-days">
      <li v-for="(day, index) in template.days" :key="index">
        <div class="section-head">
          <h4>第 {{ index + 1 }} 天 · {{ day.title }}</h4>
          <span class="badge">{{ day.type === 'train' ? '训练' : '休息' }}</span>
        </div>
        <ul v-if="day.exercises.length" class="exercise-preview">
          <li v-for="exercise in day.exercises" :key="exercise.id">
            <strong>{{ exercise.name }}</strong>
            <p>{{ exercise.sets }} 组 · {{ exercise.repsMin }}–{{ exercise.repsMax }} 次 · {{ exercise.weightKg }} kg · 间歇 {{ formatDuration(exercise.restSeconds) }}</p>
            <p v-if="exercise.progression">{{ exercise.progression }}</p>
          </li>
        </ul>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.exercise-preview { display: grid; gap: 7px; margin: 9px 0 0; padding: 0; list-style: none; }
.exercise-preview li { padding: 8px 9px; border-radius: 9px; background: #f2f5ed; font-size: .82rem; }
.exercise-preview p { color: var(--muted); }
</style>
