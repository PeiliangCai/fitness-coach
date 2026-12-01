<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { newId } from '../../core/client'
import { displayDate, formatClock, formatDuration } from '../records/localDate'
import type { ActualSet, Workout, WorkoutExercise } from '../records/types'
import { asNumber, errorMessage } from '../records/validation'
import ManualSetForm from './ManualSetForm.vue'
import { appendSet, completeSet, expectedSets, nextExercise, performedSets, restTimer, startSet } from './workout'

const props = defineProps<{
  workout: Workout
  today: string
  now: number
  save: (value: Workout) => Promise<void>
  finish: () => Promise<void>
}>()
const emit = defineEmits<{ back: []; review: [] }>()

const busy = ref(false)
const error = ref('')
const weight = ref<number | string>(0)
const reps = ref<number | string>(0)
const addExercise = ref(false)
const exerciseName = ref('')
const freeSets = ref<number | string>(3)
const freeRest = ref<number | string>(90)
const manualExercise = ref<string>()
const finishEarly = ref(false)

const active = computed(() => {
  const current = props.workout.activeSet
  return current ? props.workout.exercises.find(({ id }) => id === current.exerciseId) : undefined
})
const next = computed(() => nextExercise(props.workout))
const performed = computed(() => performedSets(props.workout))
const timer = computed(() => restTimer(props.workout, new Date(props.now)))
const paused = computed(() => !!props.workout.pausedUntil && props.workout.pausedUntil > props.today)

watch(() => props.workout.activeSet?.startedAt, () => {
  weight.value = props.workout.activeSet?.weightKg ?? 0
  reps.value = props.workout.activeSet?.reps ?? 0
}, { immediate: true })

async function change(action: () => Promise<void>) {
  if (busy.value) return false
  busy.value = true
  error.value = ''
  try {
    await action()
    return true
  } catch (failure) {
    error.value = errorMessage(failure)
    return false
  } finally {
    busy.value = false
  }
}

async function begin(exercise: WorkoutExercise) {
  await change(() => props.save(startSet(props.workout, exercise, new Date())))
}

async function complete() {
  const actualWeight = asNumber(weight.value)
  const actualReps = asNumber(reps.value)
  if (actualWeight === undefined || actualWeight < 0 || actualReps === undefined
    || actualReps < 0 || !Number.isInteger(actualReps)) {
    error.value = '请填写实际重量和有效次数。'
    return
  }
  await change(() => props.save(completeSet(props.workout, actualWeight, actualReps, new Date())))
}

async function cancelSet() {
  await change(() => props.save({ ...props.workout, activeSet: undefined }))
}

async function addFreeExercise() {
  const name = exerciseName.value.trim()
  const targetSets = asNumber(freeSets.value)
  const restSeconds = asNumber(freeRest.value)
  if (!name || targetSets === undefined || targetSets < 1 || !Number.isInteger(targetSets)
    || restSeconds === undefined || restSeconds < 0 || !Number.isInteger(restSeconds)) {
    error.value = '请输入动作名称、组数和组间休息时长。'
    return
  }
  const saved = await change(() => props.save({
    ...props.workout,
    exercises: [...props.workout.exercises, {
      id: newId(),
      name,
      targetSets,
      restSeconds,
      actualSets: [],
    }],
  }))
  if (saved) {
    exerciseName.value = ''
    addExercise.value = false
  }
}

async function recordManual(set: ActualSet, name: string) {
  if (!manualExercise.value) return
  const exerciseId = manualExercise.value
  const saved = await change(() => {
    if (exerciseId === 'new') {
      return props.save({
        ...props.workout,
        exercises: [...props.workout.exercises, { id: newId(), name, actualSets: [set] }],
      })
    }
    return props.save(appendSet(props.workout, exerciseId, set))
  })
  if (saved) manualExercise.value = undefined
}

async function endWorkout() {
  if (next.value && props.workout.planId && !finishEarly.value) {
    finishEarly.value = true
    return
  }
  if (await change(props.finish)) finishEarly.value = false
}
</script>

<template>
  <div class="page">
    <div class="page-heading">
      <button type="button" class="button ghost back-button" @click="emit('back')">‹ 今日训练</button>
      <p class="page-date">{{ displayDate(workout.date, true) }}</p>
      <h1>{{ workout.title }}</h1>
    </div>

    <section v-if="paused && workout.pausedUntil" class="card card-plain">
      <h2>已请假</h2>
      <p class="section-subtitle">{{ displayDate(workout.pausedUntil, true) }}继续训练。</p>
    </section>
    <section v-else-if="workout.status === 'inProgress'" class="hero session-hero" aria-label="训练进度">
      <div class="section-head">
        <span class="badge on-dark">{{ workout.planId ? '计划训练' : '自由训练' }}</span>
        <span class="set-count" aria-live="polite">已记录 {{ performed }} 组</span>
      </div>

      <template v-if="timer && next">
        <div class="timer-display" :class="{ overtime: timer.overtime }">
          <div>
            <p role="status">{{ timer.overtime ? '休息已到点 · 超出时长' : '组间休息 · 剩余时间' }}</p>
            <p class="timer-number" role="timer" aria-live="off">{{ timer.overtime ? '+' : '' }}{{ formatClock(timer.seconds) }}</p>
          </div>
          <span class="timer-caption">目标 {{ formatDuration(workout.rest!.targetSeconds) }}</span>
        </div>
        <button type="button" class="button primary" :disabled="busy" @click="begin(next)">
          {{ busy ? '正在保存…' : '开始下一组' }}
        </button>
      </template>
      <template v-else-if="active">
        <div class="hero-title">
          <h2>{{ active.name }} · 第 {{ active.actualSets.length + 1 }} 组</h2>
          <p class="muted">本组进行中</p>
          <p v-if="workout.activeSet?.actualRestSeconds !== undefined" class="muted">
            本组前实际休息 {{ formatDuration(workout.activeSet.actualRestSeconds) }}
          </p>
        </div>
      </template>
      <template v-else-if="next">
        <div class="hero-title">
          <h2>{{ next.name }}</h2>
          <p class="muted">第 {{ next.actualSets.length + 1 }} / {{ expectedSets(next) }} 组</p>
        </div>
        <button class="button primary" type="button" :disabled="busy" @click="begin(next)">
          {{ busy ? '正在保存…' : '开始本组' }}
        </button>
      </template>
      <template v-else>
        <h2>{{ workout.exercises.length ? '已做完设定组数' : '添加动作后开始训练' }}</h2>
        <p class="muted">{{ workout.exercises.length ? '可继续加练，或结束本次训练。' : '可以逐组计时，也可以补记已经完成的组数。' }}</p>
      </template>
    </section>

    <form v-if="active" class="card" aria-label="记录本组结果" @submit.prevent="complete">
      <h2>本组实际完成</h2>
      <div class="field-grid">
        <label class="field">实际重量（kg）
          <input v-model.number="weight" type="number" inputmode="decimal" min="0" step="any" required />
        </label>
        <label class="field">实际次数
          <input v-model.number="reps" type="number" inputmode="numeric" min="0" step="1" required />
        </label>
      </div>
      <div class="actions actions-fill">
        <button type="submit" class="button solid" :disabled="busy">{{ busy ? '正在保存…' : '完成本组' }}</button>
        <button type="button" class="button secondary" :disabled="busy" @click="cancelSet">取消本组</button>
      </div>
    </form>

    <section v-if="workout.status === 'complete'" class="card card-plain">
      <div class="section-head"><h2>已记录 {{ performed }} 组</h2><span class="badge accent">已结束</span></div>
      <p v-if="workout.scheduledDate" class="section-subtitle">原定 {{ displayDate(workout.scheduledDate, true) }}</p>
      <button v-if="performed" type="button" class="button secondary" @click="emit('review')">复盘这次训练</button>
    </section>

    <section v-if="workout.exercises.length" class="card" aria-label="动作计划与完成记录">
      <h2>动作与实练</h2>
      <ol class="divider-list">
        <li v-for="exercise in workout.exercises" :key="exercise.id" class="stack-tight">
          <div class="section-head">
            <h3>{{ exercise.name }}</h3>
            <span class="badge">{{ exercise.actualSets.length }}{{ exercise.planned ? ' / ' + exercise.planned.sets : '' }} 组</span>
          </div>
          <template v-if="exercise.planned">
            <p class="section-subtitle">
              原计划 {{ exercise.planned.weightKg }} kg · {{ exercise.planned.repsMin }}–{{ exercise.planned.repsMax }} 次
              · 间歇 {{ formatDuration(exercise.planned.restSeconds) }}
            </p>
            <p v-if="exercise.planned.progression" class="section-subtitle">进阶 · {{ exercise.planned.progression }}</p>
          </template>
          <ol v-if="exercise.actualSets.length" class="set-log">
            <li v-for="(set, index) in exercise.actualSets" :key="index">
              <span>第 {{ index + 1 }} 组<strong>{{ set.weightKg }} kg × {{ set.reps }}</strong></span>
              <small v-if="set.actualRestSeconds !== undefined">组前 {{ formatDuration(set.actualRestSeconds) }}</small>
              <small v-if="set.date !== workout.date || set.manual">{{ displayDate(set.date) }}{{ set.manual ? ' · 补记' : '' }}</small>
            </li>
          </ol>
          <p v-else class="section-subtitle">尚未记录</p>
          <div v-if="!active && !timer" class="actions">
            <button v-if="workout.status === 'inProgress' && !paused && exercise.actualSets.length >= expectedSets(exercise)" type="button"
              class="button secondary" :disabled="busy" @click="begin(exercise)">加练一组</button>
            <button type="button" class="button ghost" @click="manualExercise = exercise.id">补记一组</button>
          </div>
          <ManualSetForm v-if="manualExercise === exercise.id && !active && !timer" :key="exercise.id"
            :date="workout.status === 'complete' ? workout.date : today" :max-date="today" :busy="busy"
            @save="recordManual" @cancel="manualExercise = undefined" />
        </li>
      </ol>
    </section>

    <section v-if="!active && !timer" class="card">
      <div class="section-head">
        <h2>{{ workout.status === 'complete' ? '补充训练记录' : '加练与补记' }}</h2>
      </div>
      <div class="actions">
        <button v-if="workout.status === 'inProgress' && !paused" type="button" class="button secondary"
          @click="addExercise = !addExercise">＋ 加练动作</button>
        <button type="button" class="button secondary" @click="manualExercise = 'new'">＋ 补记其他动作</button>
      </div>
      <form v-if="addExercise" class="stack" @submit.prevent="addFreeExercise">
        <div class="field-grid">
          <label class="field field-span">动作名称 <input v-model="exerciseName" required /></label>
          <label class="field">组数
            <input v-model.number="freeSets" type="number" inputmode="numeric" required min="1" step="1" />
          </label>
          <label class="field">组间休息（秒）
            <input v-model.number="freeRest" type="number" inputmode="numeric" required min="0" step="1" />
          </label>
        </div>
        <button type="submit" class="button solid" :disabled="busy">添加到训练</button>
      </form>
      <ManualSetForm v-if="manualExercise === 'new'" :date="workout.status === 'complete' ? workout.date : today"
        :max-date="today" :busy="busy" new-exercise @save="recordManual" @cancel="manualExercise = undefined" />
    </section>

    <section v-if="workout.status === 'inProgress' && !paused && performed && !active" class="card">
      <p v-if="finishEarly" class="information" role="status">还有计划组次未做。结束后将保留已记录的组次。</p>
      <div class="actions actions-fill">
        <button type="button" class="button secondary" :disabled="busy" @click="endWorkout">
          {{ busy ? '正在保存…' : finishEarly ? '确认结束本次训练' : '结束本次训练' }}
        </button>
        <button v-if="finishEarly" type="button" class="button ghost" @click="finishEarly = false">继续训练</button>
      </div>
    </section>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.session-hero { gap: 14px; }
.timer-display { display: flex; align-items: flex-end; justify-content: space-between; flex-wrap: wrap; gap: 6px; color: var(--lime); }
.timer-display.overtime { color: #ffce95; }
.timer-display p:first-child { font-size: .8rem; }
.timer-number { font-family: "Geist", system-ui, sans-serif; font-variant-numeric: tabular-nums; line-height: 1; font-weight: 850; font-size: clamp(3.8rem, 18vw, 6.1rem); letter-spacing: -.07em; }
.timer-caption, .set-count { color: #d9e7d8; font-size: .8rem; font-variant-numeric: tabular-nums; }
.set-log { display: grid; gap: 4px; padding: 0; margin: 2px 0; list-style: none; }
.set-log li { display: flex; justify-content: space-between; flex-wrap: wrap; align-items: center; gap: 3px 10px; padding: 8px 10px; background: var(--surface-tint); border-radius: 8px; font-size: .81rem; }
.set-log strong { margin-inline-start: 8px; font-variant-numeric: tabular-nums; }
.set-log small { color: var(--muted); }
</style>
