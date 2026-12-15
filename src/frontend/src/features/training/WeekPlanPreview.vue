<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type { CourseStep, PlanDay, PlanExercise } from '../../core/types'
import { courseStepName, courseStepTarget, isCourseAction } from '../plans/coursePlan'
import { formatDuration } from '../records/localDate'
import { groupWeekPlanCourse, groupWeekPlanExercises, weekCourseActionName } from './weekPlanPreview'

const props = defineProps<{
  day: PlanDay
  exercises: readonly { key: string; area?: string }[]
}>()

interface PreviewAction {
  id: string
  name: string
  target: string
  progression?: string
  rest?: boolean
}

interface PreviewSection {
  id: string
  title?: string
  rows: { actions: PreviewAction[]; sets?: number }[]
}

const expanded = ref(false)
const listId = useId()
const areas = computed(() => new Map(props.exercises.map(({ key, area }) => [key, area])))
const course = computed(() => props.day.course && groupWeekPlanCourse(props.day.course))
const strength = computed(() => groupWeekPlanExercises(props.day.exercises))
const hasDetails = computed(() => course.value
  ? course.value.some(({ section, groups }) => section.steps.some((step) => !isCourseAction(step)) || groups.some(({ sets }) => sets > 1))
  : strength.value.length < props.day.exercises.length || props.day.exercises.some(({ restSeconds, progression }) => restSeconds > 0 || progression))

function previewCourseStep(step: CourseStep, actionTitle?: string): PreviewAction {
  const target = courseStepTarget(step)
  if (!isCourseAction(step)) return { id: step.id, name: courseStepName(step), target, rest: true }
  return {
    id: step.id, name: weekCourseActionName(step, actionTitle),
    target: [areas.value.get(step.id), target, step.weightKg == null ? undefined : `${step.weightKg} kg`].filter(Boolean).join(' · '),
  }
}

function previewExercise(exercise: PlanExercise): PreviewAction {
  const { id, name, repsMin, repsMax, weightKg, restSeconds, progression } = exercise
  const reps = repsMin === repsMax ? `${repsMin} 次` : `${repsMin}–${repsMax} 次`
  const rest = expanded.value && restSeconds > 0 ? `间歇 ${formatDuration(restSeconds)}` : undefined
  return {
    id, name, target: [areas.value.get(id), reps, `${weightKg} kg`, rest].filter(Boolean).join(' · '),
    progression: expanded.value ? progression : undefined,
  }
}

const sections = computed<PreviewSection[]>(() => {
  const program = course.value
  if (program) return program.map(({ section, groups, actionTitle }) => ({
    id: section.id,
    title: (program.length === 1 && section.title === props.day.title) || (!expanded.value && actionTitle) ? undefined : section.title,
    rows: expanded.value
      ? section.steps.map((step) => ({ actions: [previewCourseStep(step)] }))
      : groups.map(({ steps, sets }) => ({ actions: steps.map((step) => previewCourseStep(step, actionTitle)), sets: sets > 1 ? sets : undefined })),
  }))
  const groups = expanded.value ? props.day.exercises.map((exercise) => ({ exercise, sets: exercise.sets })) : strength.value
  return [{ id: 'strength', rows: groups.map(({ exercise, sets }) => ({ actions: [previewExercise(exercise)], sets })) }]
})
</script>

<template>
  <div class="week-plan-preview">
    <button v-if="hasDetails" type="button" class="button ghost preview-toggle" :aria-expanded="expanded" :aria-controls="listId"
      @click="expanded = !expanded">{{ expanded ? '收起明细' : '查看完整步骤' }}</button>
    <div :id="listId" class="preview-sections">
      <div v-for="section in sections" :key="section.id" class="preview-section">
        <h4 v-if="section.title">{{ section.title }}</h4>
        <ol v-if="section.rows.length" class="preview-rows" role="list" :aria-label="section.title || '计划动作'">
          <li v-for="row in section.rows" :key="row.actions[0].id" class="preview-row">
            <div class="preview-actions" :class="{ 'preview-combination': row.actions.length > 1 }">
              <div v-for="action in row.actions" :key="action.id" class="preview-action">
                <span v-if="action.rest" class="section-subtitle">{{ action.name }} · {{ action.target }}</span>
                <template v-else>
                  <strong>{{ action.name }}</strong>
                  <span class="section-subtitle">{{ action.target }}</span>
                  <p v-if="action.progression" class="section-subtitle">进阶 · {{ action.progression }}</p>
                </template>
              </div>
            </div>
            <span v-if="row.sets" class="preview-count">×{{ row.sets }} 组</span>
          </li>
        </ol>
      </div>
    </div>
  </div>
</template>

<style scoped>
.week-plan-preview, .preview-sections, .preview-section { display: grid; min-inline-size: 0; }
.preview-sections { gap: var(--space-12); }
.preview-section { overflow-wrap: anywhere; }
.preview-section h4 { color: var(--teal); padding-block-start: var(--space-4); }
.preview-toggle { justify-self: end; padding-inline: var(--space-8); font-size: .875rem; }
.preview-rows { margin: 0; padding: 0; list-style: none; }
.preview-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--space-8);
  padding-block: var(--space-8);
  border-block-end: 1px solid var(--line);
}
.preview-actions, .preview-action { display: grid; gap: var(--space-4); min-inline-size: 0; }
.preview-combination { border-inline-start: 2px solid var(--line-strong); padding-inline-start: var(--space-8); }
.preview-count { color: var(--teal); font-size: .875rem; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
