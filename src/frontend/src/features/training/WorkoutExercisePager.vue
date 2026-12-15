<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import AppIcon from '../../ui/AppIcon.vue'
import { formatDuration } from '../records/localDate'
import type { ActualSet, WorkoutExercise } from '../records/types'
import type { SetTiming } from './trainingTiming'
import TrainingSetLog from './TrainingSetLog.vue'
import { exerciseResult, setGoal } from './workoutResults'

const props = defineProps<{
  exercises: readonly WorkoutExercise[]
  date: string
  finished: boolean
  setTimings: ReadonlyMap<ActualSet, SetTiming>
  activeExerciseId?: string
}>()
const selectedId = defineModel<string>()
const headingId = useId()
const contentId = useId()
const pageIndex = computed(() => {
  const selected = props.exercises.findIndex(({ id }) => id === selectedId.value)
  if (selected >= 0) return selected
  return props.finished ? Math.max(0, props.exercises.findIndex(({ actualSets }) => actualSets.length > 0)) : 0
})
const exercise = computed(() => props.exercises[pageIndex.value])
const previous = computed(() => props.exercises[pageIndex.value - 1])
const next = computed(() => props.exercises[pageIndex.value + 1])
const goal = computed(() => setGoal(exercise.value))
const result = computed(() => exerciseResult(exercise.value, props.finished, props.activeExerciseId))
const records = computed(() => exercise.value?.actualSets.map((set) => ({ set, timing: props.setTimings.get(set) })) ?? [])
const enterOffset = ref('.6rem')
let swipe: { pointerId: number; x: number; y: number } | undefined

watch(pageIndex, (index, previousIndex) => { enterOffset.value = index > previousIndex ? '.6rem' : '-.6rem' })
watch(() => exercise.value?.id, cancelSwipe)

function move(step: number) {
  const destination = props.exercises[pageIndex.value + step]
  if (destination) selectedId.value = destination.id
}

function handleKey(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || props.exercises.length < 2) return
  event.preventDefault()
  move(event.key === 'ArrowRight' ? 1 : -1)
}

function beginSwipe(event: PointerEvent) {
  if (!event.isPrimary) {
    cancelSwipe()
    return
  }
  if (event.pointerType === 'mouse' || props.exercises.length < 2) return
  if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea')) return
  swipe = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
}

function cancelSwipe() {
  swipe = undefined
}

function endSwipe(event: PointerEvent) {
  const start = swipe
  if (!start || start.pointerId !== event.pointerId) return
  cancelSwipe()
  const horizontal = event.clientX - start.x
  const vertical = event.clientY - start.y
  if (Math.abs(horizontal) >= 36 && Math.abs(horizontal) > 1.4 * Math.abs(vertical)) move(horizontal < 0 ? 1 : -1)
}
</script>

<template>
  <section v-if="exercise" class="card exercise-pager" :aria-labelledby="headingId" @keydown="handleKey"
    @pointerdown="beginSwipe" @pointerup="endSwipe" @pointercancel="cancelSwipe">
    <header class="section-head">
      <h2 :id="headingId">动作与实练</h2>
      <div class="exercise-pager-controls" :class="{ 'exercise-pager-single': exercises.length === 1 }">
        <button v-if="exercises.length > 1" type="button" class="button secondary exercise-pager-button"
          :aria-label="previous ? `上一项，${previous.name}` : '上一项'" :aria-controls="contentId"
          :aria-disabled="!previous" @click="move(-1)">
          <AppIcon name="arrow-right" class="exercise-pager-previous" />
        </button>
        <p class="exercise-pager-position" role="status" aria-atomic="true">
          <span aria-hidden="true">第 {{ pageIndex + 1 }} / {{ exercises.length }} 项</span>
          <span class="sr-only">第 {{ pageIndex + 1 }} 项，共 {{ exercises.length }} 项，{{ exercise.name }}</span>
        </p>
        <button v-if="exercises.length > 1" type="button" class="button secondary exercise-pager-button"
          :aria-label="next ? `下一项，${next.name}` : '下一项'" :aria-controls="contentId"
          :aria-disabled="!next" @click="move(1)">
          <AppIcon name="arrow-right" />
        </button>
      </div>
    </header>

    <div :id="contentId" class="exercise-pager-body">
      <article :key="exercise.id" class="exercise-page" :style="{ '--exercise-enter-offset': enterOffset }">
        <div class="section-head">
          <h3>{{ exercise.name }}</h3>
          <div class="exercise-meta">
            <span class="exercise-set-count">
              {{ exercise.actualSets.length }}{{ goal === undefined ? '' : ' / ' + goal }} 组
            </span>
            <span class="badge" :class="{ accent: result === '进行中', 'exercise-reached': result === '已完成' }">{{ result }}</span>
          </div>
        </div>
        <template v-if="exercise.planned">
          <p class="section-subtitle">
            原计划 {{ exercise.planned.weightKg }} kg · {{ exercise.planned.repsMin }}–{{ exercise.planned.repsMax }} 次
            · 间歇 {{ formatDuration(exercise.planned.restSeconds) }}
          </p>
          <p v-if="exercise.planned.progression" class="section-subtitle">进阶 · {{ exercise.planned.progression }}</p>
        </template>
        <TrainingSetLog v-if="records.length" :records="records" :date="date" />
        <p v-else class="section-subtitle">尚未记录</p>
      </article>
      <slot name="actions" :exercise="exercise" />
    </div>
  </section>
</template>

<style scoped>
.exercise-pager { touch-action: pan-y pinch-zoom; }
.exercise-pager-controls {
  display: grid;
  grid-template-columns: max(48px, 2rem) minmax(0, max-content) max(48px, 2rem);
  align-items: center;
  gap: var(--space-8);
  max-inline-size: 100%;
}
.exercise-pager-single { grid-template-columns: minmax(0, max-content); }
.exercise-pager-button { min-inline-size: 0; padding: var(--space-4); }
.exercise-pager-button[aria-disabled="true"] { cursor: default; filter: none; opacity: .55; }
.exercise-pager-previous { transform: rotate(180deg); }
.exercise-pager-position, .exercise-set-count {
  color: var(--muted);
  font-size: .875rem;
  font-variant-numeric: tabular-nums;
}
.exercise-pager-position { text-align: center; }
.exercise-pager-body {
  display: grid;
  gap: var(--space-8);
  min-inline-size: 0;
}
.exercise-page { display: grid; gap: var(--space-8); min-inline-size: 0; }
.exercise-page h3 { font-size: clamp(1.0625rem, calc(.95rem + .5vw), 1.375rem); }
.exercise-meta { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-8); }
.exercise-reached { color: var(--success); background: var(--success-soft); }
@media (prefers-reduced-motion: no-preference) {
  .exercise-page { animation: exercise-enter 160ms ease-out; }
}
@keyframes exercise-enter {
  from { opacity: .72; transform: translateX(var(--exercise-enter-offset)); }
  to { opacity: 1; transform: translateX(0); }
}
</style>
