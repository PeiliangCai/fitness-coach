<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { courseActionCount, courseStepName, courseStepTarget } from '../plans/coursePlan'
import { displayDate, formatClock, formatDuration } from '../records/localDate'
import type { Workout } from '../records/types'
import CourseWorkoutProgram from './CourseWorkoutProgram.vue'
import { courseSteps, currentCourseStep } from './courseWorkout'
import SetPreparationCountdown from './SetPreparationCountdown.vue'
import TrainingSessionHeader from './TrainingSessionHeader.vue'
import { useSetPreparation } from './useSetPreparation'
import type { CourseCommand } from './useCourseTraining'
import WorkoutExerciseReference from './WorkoutExerciseReference.vue'

const props = defineProps<{
  workout: Workout
  today: string
  now: number
  visible: boolean
  busy: boolean
  error: string
}>()
const emit = defineEmits<{
  back: []
  resume: []
  review: []
  command: [action: CourseCommand, index: number, reps?: number]
}>()

const current = computed(() => currentCourseStep(props.workout, props.now))
const planName = computed(() => props.workout.planName === props.workout.title ? undefined : props.workout.planName)
const program = computed(() => props.workout.course ? courseSteps(props.workout.course) : [])
const results = computed(() => props.workout.exercises.flatMap(({ actualSets }) => actualSets))
const resultByIndex = computed(() => new Map(results.value.flatMap((set) => set.course ? [[set.course.stepIndex, set] as const] : [])))
const rests = computed(() => props.workout.course?.rests ?? [])
const restByIndex = computed(() => new Map(rests.value.map((rest) => [rest.stepIndex, rest])))
const precedingRest = computed(() => current.value && restByIndex.value.get(current.value.index - 1))
const exerciseCount = computed(() => props.workout.course ? courseActionCount(props.workout.course) : 0)
const activeSeconds = computed(() => Math.floor(results.value.reduce((total, set) =>
  total + (set.course?.spans.reduce((sum, { start, end }) => sum + end - start, 0) ?? 0), 0) / 1000))
const restSeconds = computed(() => rests.value.reduce((total, { durationSeconds }) => total + durationSeconds, 0))
const running = computed(() => current.value?.timer?.runningSince !== undefined)
const preparation = useSetPreparation(() => current.value?.step.kind === 'rest' ? undefined : current.value?.timer?.runningSince,
  () => props.now, () => props.visible)
const cancelPreparationButton = ref<HTMLButtonElement>()
watch([cancelPreparationButton, () => props.visible], ([button, visible]) => {
  if (visible) button?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
const timeUp = computed(() => running.value && current.value?.remainingSeconds === 0)
const clock = computed(() => current.value ? formatClock(current.value.remainingSeconds ?? current.value.elapsedSeconds) : '')
const restStage = computed(() => {
  const active = current.value
  if (!active) return
  if (active.step.kind === 'rest') return { ...active, step: active.step }
  const prior = program.value[active.index - 1]
  if (prior?.step.kind === 'rest' && restByIndex.value.has(prior.index) && !active.timer) {
    return { ...prior, step: prior.step }
  }
})
const followingAction = computed(() => {
  if (!restStage.value) return
  const step = program.value.slice(restStage.value.index + 1).find(({ step }) => step.kind !== 'rest')?.step
  if (step?.kind !== 'rest') return step
})
const restFinished = computed(() => Boolean(restStage.value && (restStage.value.index !== current.value?.index || timeUp.value)))
const restStatus = computed(() => {
  if (restFinished.value) return '休息结束'
  if (running.value) return '休息中'
  return current.value?.timer ? '休息已暂停' : '待开始休息'
})
const restTime = computed(() => {
  const result = restStage.value && restByIndex.value.get(restStage.value.index)
  if (result) return { label: '休息用时', value: formatClock(result.durationSeconds) }
  return { label: '剩余时间', value: clock.value }
})
const restPrimaryLabel = computed(() => {
  if (timeUp.value) return props.error ? '重试记录' : '继续课程'
  if (restFinished.value) return '开始下一步'
  return current.value?.timer ? '继续这一步' : '开始这一步'
})
const phase = computed(() => {
  const step = current.value?.step
  if (!step) return ''
  return step.kind === 'duration' ? '动作倒计时' : step.kind === 'open' ? '动作正计时' : '实做次数'
})
const reps = ref<number | string>('')
const validReps = computed(() => typeof reps.value === 'number' && Number.isSafeInteger(reps.value) && reps.value > 0)
watch(() => current.value?.index, () => {
  const step = current.value?.step
  reps.value = step?.kind === 'reps' ? step.reps : ''
}, { immediate: true })

function resultText(index: number) {
  const rest = restByIndex.value.get(index)
  if (rest) return formatDuration(rest.durationSeconds)
  const set = resultByIndex.value.get(index)
  if (!set?.course) return ''
  return [
    set.reps === undefined ? undefined : `${set.reps} 次`,
    formatDuration(set.course.durationSeconds),
    set.weightKg === null ? undefined : `${set.weightKg} kg`,
  ].filter(Boolean).join(' · ')
}
</script>

<template>
  <div class="page course-session" :data-feedback-activity="restStage ? 'training_rest' : 'training_session'">
    <TrainingSessionHeader :music="workout.status === 'inProgress' && !workout.pausedUntil" :title="workout.title" :date="workout.date" :plan-name="planName" :plan-round="workout.planRound"
      @back="emit('back')" />

    <section v-if="workout.pausedUntil" class="card" aria-label="跟练已顺延">
      <h2>已顺延</h2>
      <p class="section-subtitle"><time :datetime="workout.pausedUntil">{{ displayDate(workout.pausedUntil, true) }}</time>继续训练。</p>
      <button v-if="workout.pausedUntil <= today" type="button" class="button primary" :disabled="busy" @click="emit('resume')">继续跟练</button>
    </section>

    <section v-else-if="workout.status === 'complete'" class="hero course-results" aria-label="跟练结果">
      <h2>跟练完成</h2>
      <dl class="course-totals">
        <div><dt>已练动作</dt><dd>{{ results.length }} / {{ exerciseCount }}</dd></div>
        <div><dt>动作时长</dt><dd>{{ formatDuration(activeSeconds) }}</dd></div>
        <div v-if="rests.length"><dt>休息时长</dt><dd>{{ formatDuration(restSeconds) }}</dd></div>
      </dl>
      <button type="button" class="button secondary" @click="emit('review')">请教练复盘</button>
    </section>

    <section v-else-if="current && restStage" class="hero course-stage course-rest" aria-label="跟练休息">
      <div class="course-rest-heading" role="status" aria-atomic="true">
        <p class="course-section-name">{{ restStage.section.title }} · 第 {{ restStage.index + 1 }} / {{ program.length }} 步</p>
        <p class="course-rest-status">{{ restStatus }}</p>
      </div>
      <div class="course-rest-clock">
        <div class="course-rest-face">
          <p class="course-clock-label" aria-hidden="true">{{ restTime.label }}</p>
          <p class="course-clock-value" role="timer" aria-live="off" :aria-label="restTime.label">{{ restTime.value }}</p>
        </div>
        <p class="course-rest-target">计划休息 <strong>{{ formatDuration(restStage.step.seconds) }}</strong></p>
      </div>
      <div v-if="followingAction" class="course-next">
        <p class="course-clock-label">下一步</p>
        <h2>{{ courseStepName(followingAction) }}</h2>
        <p class="muted">{{ courseStepTarget(followingAction) }}<template v-if="followingAction.weightKg != null"> · {{ followingAction.weightKg }} kg</template></p>
      </div>
      <div class="course-rest-controls">
        <button v-if="!running || timeUp" type="button" class="button primary" :disabled="busy"
          @click="emit('command', timeUp ? 'deadline' : 'start', current.index)">{{ restPrimaryLabel }}</button>
        <button v-else type="button" class="button primary" :disabled="busy"
          @click="emit('command', 'complete', current.index)">提前结束休息</button>
      </div>
      <div class="course-rest-tools">
        <WorkoutExerciseReference v-if="followingAction" :key="followingAction.id" :name="followingAction.name"
          :catalog-id="followingAction.catalogId" :side="followingAction.side" :visible="visible" />
        <button v-if="running && !restFinished" type="button" class="button secondary" :disabled="busy"
          @click="emit('command', 'pause', current.index)">暂停</button>
      </div>
    </section>

    <section v-else-if="current && current.step.kind !== 'rest'" class="hero course-stage" aria-label="当前跟练步骤">
      <div v-if="preparation" class="course-preparation">
        <SetPreparationCountdown :seconds="preparation" />
        <button ref="cancelPreparationButton" type="button" class="button secondary" :disabled="busy"
          @click="emit('command', 'cancelPreparation', current.index)">取消倒计时</button>
      </div>
      <div class="course-stage-heading" role="status" aria-atomic="true">
        <p class="course-section-name">{{ current.section.title }} <span>· 第 {{ current.index + 1 }} / {{ program.length }} 步</span></p>
        <h2>{{ courseStepName(current.step) }}</h2>
        <div v-if="preparation" class="course-preparation-summary muted">
          <p>目标 {{ courseStepTarget(current.step) }}</p>
          <p v-if="precedingRest">已休息 {{ formatDuration(precedingRest.durationSeconds) }}</p>
        </div>
        <p v-else-if="!running" class="muted">{{ current.timer ? '已暂停' : '准备好后，开始这一步。' }}</p>
      </div>
      <div v-if="!preparation && current.step.kind === 'reps'" class="course-reps">
        <label>
          <span>{{ phase }}</span>
          <input v-model.number="reps" type="number" inputmode="numeric" min="1" step="1" :disabled="!running || busy">
        </label>
        <div>
          <p class="muted">目标 {{ courseStepTarget(current.step) }}</p>
          <p class="muted" role="timer" aria-live="off">动作已用时 {{ clock }}</p>
        </div>
      </div>
      <div v-else-if="!preparation" class="course-clock">
        <p class="course-clock-label">{{ phase }}</p>
        <p class="course-clock-value" role="timer" aria-live="off" :aria-label="phase">{{ clock }}</p>
        <p v-if="current.step.kind !== 'open'" class="muted">目标 {{ courseStepTarget(current.step) }}</p>
      </div>
      <p v-if="current.step.weightKg != null" class="muted">目标重量 {{ current.step.weightKg }} kg</p>
      <div v-if="!preparation" class="course-controls">
        <button v-if="!running" type="button" class="button primary" :disabled="busy" @click="emit('command', 'start', current.index)">
          {{ current.timer ? '继续这一步' : '开始这一步' }}
        </button>
        <button v-else-if="timeUp" type="button" class="button primary" :disabled="busy" @click="emit('command', 'deadline', current.index)">
          {{ error ? '重试记录' : '继续课程' }}
        </button>
        <template v-else>
          <button type="button" class="button primary"
            :disabled="busy || (current.step.kind === 'reps' && !validReps)"
            @click="emit('command', 'complete', current.index, current.step.kind === 'reps' ? Number(reps) : undefined)">
            {{ current.step.kind === 'duration' ? '提前完成' : '完成这一步' }}
          </button>
          <button type="button" class="button secondary" :disabled="busy" @click="emit('command', 'pause', current.index)">暂停</button>
        </template>
      </div>
      <WorkoutExerciseReference :key="current.step.id" :name="current.step.name"
        :catalog-id="current.step.catalogId" :side="current.step.side" :visible="visible" />
    </section>

    <p v-if="error" class="error-text" role="alert">{{ error }}</p>

    <CourseWorkoutProgram v-if="current || workout.status === 'complete'" :program="program" :current-index="current?.index" :visible="visible"
      :complete="workout.status === 'complete'" :result-text="resultText" />
  </div>
</template>

<style scoped>
.course-session { gap: var(--space-12); }
.course-session, .course-stage { min-inline-size: 0; }
.course-stage-heading, .course-clock, .course-next {
  display: grid;
  gap: var(--space-4);
  overflow-wrap: anywhere;
}
.course-stage, .course-results { gap: var(--space-12); border: 1px solid var(--dark-line); }
.course-stage { padding: clamp(.75rem, 4vw, 1.4rem); }
.course-section-name, .course-clock-label { color: var(--on-dark-muted); font-size: .875rem; }
.course-clock-value {
  color: var(--on-dark);
  font-family: var(--font-numeric, system-ui);
  font-size: clamp(2.75rem, 13vw, 4.25rem);
  font-weight: 600;
  line-height: 1.1;
  font-variant-numeric: tabular-nums lining-nums;
}
.course-rest-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 var(--space-8); }
.course-rest-status { color: var(--accent-on-dark); font-size: .875rem; font-weight: 700; }
.course-rest-clock {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, .75fr);
  align-items: end;
  gap: var(--space-12);
  padding-block-end: var(--space-12);
  border-block-end: 1px solid var(--dark-line);
}
.course-rest-face { min-inline-size: 0; container-type: inline-size; }
.course-rest-face .course-clock-value {
  --course-rest-font-size: clamp(2rem, 13vw, 4.25rem);
  min-block-size: calc(1.1 * var(--course-rest-font-size));
  font-size: min(var(--course-rest-font-size), 26cqi);
}
.course-rest-target { color: var(--on-dark-muted); font-size: .875rem; }
.course-rest-target strong { display: block; color: var(--on-dark); }
.course-next h2 { line-height: 1.25; }
.course-next .muted { font-size: .875rem; }
.course-rest-controls { display: grid; }
.course-rest-controls .button { padding-inline: var(--space-8); }
.course-rest-tools { display: flex; flex-wrap: wrap; gap: var(--space-8); }
.course-reps {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-12);
  align-items: end;
}
.course-reps label {
  display: grid;
  gap: var(--space-4);
  color: var(--on-dark-muted);
  font-size: .875rem;
}
.course-reps input {
  inline-size: min(8rem, 100%);
  min-block-size: var(--touch-target);
  padding-inline: var(--space-12);
  border: 1px solid #ffffff70;
  border-radius: .55rem;
  background: #ffffff14;
  color: var(--on-dark);
  font: inherit;
  font-size: 1rem;
  font-variant-numeric: tabular-nums;
}
.course-reps input:disabled { color: var(--on-dark-muted); }
.course-reps input:focus-visible { outline-color: var(--accent-on-dark); }
.course-preparation { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-8) var(--space-16); }
.course-preparation-summary { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--space-4) var(--space-12); }
.course-controls, .course-totals {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-8) var(--space-16);
}
.course-controls > .primary { flex: 1 1 9rem; }
.course-controls > button { max-inline-size: 100%; }
.course-totals dt { color: var(--on-dark-muted); font-size: .875rem; }
.course-totals dd { color: var(--on-dark); font-size: 1.125rem; font-weight: 700; }
.course-results > button { justify-self: start; }

@media (min-width: 42rem) {
  .course-rest { grid-template-columns: minmax(0, .72fr) minmax(0, 1fr); align-items: start; }
  .course-rest-heading { grid-column: 1 / -1; }
  .course-rest-clock { grid-column: 1; grid-row: 2 / span 3; grid-template-columns: minmax(0, 1fr); border: 0; }
  .course-next, .course-rest-controls, .course-rest-tools { grid-column: 2; }
}
</style>
