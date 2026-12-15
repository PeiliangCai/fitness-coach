<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { formatDuration } from '../records/localDate'
import type { PlanDay } from '../records/types'
import CoursePreview from './CoursePreview.vue'
import { isLongPlanDay } from './planPresentation'

const props = defineProps<{ day: PlanDay }>()
const listId = useId()
const expanded = ref(false)
const longList = computed(() => isLongPlanDay(props.day))
const exercises = computed(() => longList.value && !expanded.value ? props.day.exercises.slice(0, 3) : props.day.exercises)
</script>

<template>
  <CoursePreview v-if="day.course" :course="day.course" />
  <div v-else-if="day.exercises.length" class="day-exercises">
    <button v-if="longList" type="button" class="button ghost exercise-toggle" :aria-expanded="expanded" :aria-controls="listId"
      @click="expanded = !expanded">{{ expanded ? '收起动作' : `查看全部 ${day.exercises.length} 个动作` }}</button>
    <ul :id="listId" class="exercise-preview">
      <li v-for="exercise in exercises" :key="exercise.id">
        <strong>{{ exercise.name }}</strong>
        <div class="exercise-preview-targets">
          <span>{{ exercise.sets }} 组</span>
          <span>{{ exercise.repsMin }}–{{ exercise.repsMax }} 次</span>
          <span>{{ exercise.weightKg }} kg</span>
          <span>间歇 {{ formatDuration(exercise.restSeconds) }}</span>
        </div>
        <p v-if="exercise.progression">进阶 · {{ exercise.progression }}</p>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.day-exercises, .exercise-preview { display: grid; gap: var(--space-8); min-inline-size: 0; }
.exercise-toggle { justify-self: end; }
.exercise-preview { margin: 0; padding: 0; list-style: none; }
.exercise-preview li { display: grid; gap: var(--space-4); padding: var(--space-8) var(--space-12); border-radius: .45rem; background: var(--surface-tint); overflow-wrap: anywhere; }
.exercise-preview-targets { display: flex; flex-wrap: wrap; gap: var(--space-4) var(--space-12); font-variant-numeric: tabular-nums; }
.exercise-preview-targets, .exercise-preview p { color: var(--muted); font-size: .875rem; }
</style>
