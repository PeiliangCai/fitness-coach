<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, ref, useId, watch } from 'vue'
import { newId } from '../../core/client'
import { useUpdateGuard } from '../../platform/updates'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import ExercisePicker from '../plans/ExercisePicker.vue'
import { displayDate, formatClock, formatDuration } from '../records/localDate'
import type { ActualSet, Workout, WorkoutExercise } from '../records/types'
import { asNumber, errorMessage } from '../records/validation'
import ManualSetForm from './ManualSetForm.vue'
import SetPreparationCountdown from './SetPreparationCountdown.vue'
import { recordedWorkoutTiming } from './trainingTiming'
import TrainingSessionHeader from './TrainingSessionHeader.vue'
import { useSetPreparation } from './useSetPreparation'
import WorkoutExercisePager from './WorkoutExercisePager.vue'
import WorkoutExerciseReference from './WorkoutExerciseReference.vue'
import { appendSet, cancelSet, completeSet, elapsedSince, endRestEarly, expectedSets, hasPendingSets, isExerciseChangeRest, nextExercise, performedSets, restTimer, startSet, suggestedSet } from './workout'
import { setGoal, setIntervalParts, workoutResults } from './workoutResults'

const props = withDefaults(defineProps<{
  workoutId: string
  workout: Workout
  preview?: boolean
  today: string
  now: number
  visible?: boolean
  changeRestSeconds: number
  save: (id: string, value: Workout, expected: Workout) => Promise<void>
  finish: (id: string) => Promise<void>
  chooseExercise: (id: string, exerciseId: string) => Promise<void>
}>(), { visible: true })
const emit = defineEmits<{ back: []; review: [] }>()

const freeDefaults = { sets: 3, reps: 10, weightKg: 0, restSeconds: 90 }
const clockChangeMessage = '手机时间刚刚变动，请稍后再点完成。'
const busy = ref(false)
const error = ref('')
const activeSetError = ref<HTMLParagraphElement>()
const weight = ref<number | string>(0)
const reps = ref<number | string>(0)
const addExercise = ref(false)
const exerciseName = ref('')
const exerciseCatalogId = ref<string>()
const freeSets = ref<number | string>(freeDefaults.sets)
const freeReps = ref<number | string>(freeDefaults.reps)
const freeWeight = ref<number | string>(freeDefaults.weightKg)
const freeRest = ref<number | string>(freeDefaults.restSeconds)
const manualExercise = ref<string>()
const formHeadingId = useId()
const formTrigger = ref<HTMLElement>()
const libraryHeadingId = useId()
const libraryOpen = ref(false)
const libraryTrigger = ref<HTMLButtonElement>()
const nameInput = ref<HTMLInputElement>()
const addTrigger = ref<HTMLButtonElement>()
const finishEarly = ref(false)
const viewedExerciseId = ref<string>()
const nextSetHeading = ref<HTMLHeadingElement>()
const choiceHeadingId = useId()
const choosingExercise = ref(false)
const choiceTrigger = ref<HTMLButtonElement>()
const sessionActive = ref(true)
const shownActiveSet = ref<string>()
let openedAt = Date.now()
useUpdateGuard(() => {
  if (busy.value) return 'busy'
  const set = props.workout.activeSet
  if ((set && (weight.value !== set.weightKg || reps.value !== set.reps))
    || (addExercise.value && (exerciseName.value.trim() || freeSets.value !== freeDefaults.sets
      || freeReps.value !== freeDefaults.reps || freeWeight.value !== freeDefaults.weightKg
      || freeRest.value !== freeDefaults.restSeconds))) return 'draft'
})

const active = computed(() => {
  const current = props.workout.activeSet
  return current ? props.workout.exercises.find(({ id }) => id === current.exerciseId) : undefined
})
const activeSetKey = computed(() => {
  const set = props.workout.activeSet
  return set ? JSON.stringify([set.exerciseId, set.startedAt]) : undefined
})
const preparationSeconds = useSetPreparation(() => props.workout.activeSet ? Date.parse(props.workout.activeSet.startedAt) : undefined,
  () => props.now, () => props.visible)
const preparation = computed(() => activeSetKey.value === shownActiveSet.value ? 0 : preparationSeconds.value)
const activeClock = computed(() => {
  const activeSet = props.workout.activeSet
  if (!activeSet) return
  const seconds = elapsedSince(activeSet.startedAt, new Date(props.now))
  if (Number.isFinite(seconds)) return formatClock(seconds)
})
const activeInterval = computed(() => {
  const activeSet = props.workout.activeSet
  if (!activeSet) return
  if (activeSet.actualRestSeconds !== undefined) return setIntervalParts(activeSet.actualRestSeconds).join(' ')
  if (activeSet.intervalStartedAt === null) return '本场首组'
})
const setTimings = computed(() => recordedWorkoutTiming(props.workout).sets)
const next = computed(() => nextExercise(props.workout))
const nextSet = computed(() => {
  const exercise = next.value
  if (!exercise) return undefined
  const suggested = suggestedSet(exercise)
  return {
    planned: !!exercise.planned,
    number: exercise.actualSets.length + 1,
    total: setGoal(exercise),
    weight: suggested.weightKg,
    reps: exercise.planned ? `${exercise.planned.repsMin}–${exercise.planned.repsMax}` : suggested.reps,
  }
})
const performed = computed(() => performedSets(props.workout))
const timer = computed(() => restTimer(props.workout, new Date(props.now)))
const rest = computed(() => {
  const period = props.workout.rest
  if (timer.value || period?.endedEarlyAt) return period
})
const feedbackActivity = computed(() => rest.value ? 'training_rest' : props.workout.planId ? 'training_session' : 'training_free')
const earlyRestSeconds = computed(() => rest.value?.endedEarlyAt
  ? elapsedSince(rest.value.startedAt, new Date(rest.value.endedEarlyAt)) : 0)
const clock = computed(() => timer.value
  ? `${timer.value.overtime ? '+' : ''}${formatClock(timer.value.seconds)}`
  : formatClock(earlyRestSeconds.value))
const clockLabel = computed(() => timer.value?.overtime ? '超出时长' : timer.value ? '剩余时间' : '休息用时')
const restPercent = computed(() => {
  const target = rest.value?.targetSeconds ?? 0
  if (!target || timer.value?.overtime) return 100
  return Math.min(100, Math.floor((timer.value?.elapsed ?? earlyRestSeconds.value) / target * 100))
})
const paused = computed(() => !!props.workout.pausedUntil && props.workout.pausedUntil > props.today)
const pendingExercises = computed(() => props.workout.exercises.filter(hasPendingSets))
const canChooseExercise = computed(() => props.workout.status === 'inProgress' && !paused.value && !props.workout.activeSet
  && pendingExercises.value.length > 1)
const choiceOpen = computed(() => props.visible !== false && canChooseExercise.value && choosingExercise.value)
const currentExerciseId = computed(() => {
  if (paused.value || props.workout.status !== 'inProgress') return undefined
  return (active.value ?? next.value)?.id
})
const results = computed(() => workoutResults(props.workout.exercises))
const goalsReached = computed(() => results.value.goalCount > 0 && results.value.reachedGoals === results.value.goalCount)
const showResults = computed(() => props.workout.status === 'complete' || (!paused.value && goalsReached.value))
const canFinish = computed(() => props.workout.status === 'inProgress' && !paused.value && performed.value > 0 && !active.value)
const confirmEarlyFinish = computed(() => !!props.workout.planId && results.value.reachedGoals < results.value.goalCount)
const phase = computed(() => {
  if (props.preview) return '准备训练'
  if (timer.value) {
    if (timer.value.overtime) return '休息结束'
    return isExerciseChangeRest(props.workout) ? '换动作休息' : '组间休息'
  }
  if (rest.value?.endedEarlyAt) return '休息结束'
  return preparation.value ? '本组即将开始' : active.value ? '本组进行中' : '训练进行中'
})
const formOpen = computed(() => props.visible !== false && !active.value && !timer.value && (addExercise.value || !!manualExercise.value))
const showLibrary = computed(() => formOpen.value && addExercise.value && libraryOpen.value)
const formTitle = computed(() => {
  if (addExercise.value) return '加练动作'
  return manualExercise.value === 'new' ? '补记其他动作' : '补记一组'
})
const recordingExercise = computed(() => props.workout.exercises.find(({ id }) => id === manualExercise.value))

watch(() => props.workout.activeSet?.startedAt, () => {
  weight.value = props.workout.activeSet?.weightKg ?? 0
  reps.value = props.workout.activeSet?.reps ?? 0
}, { immediate: true })

watch([activeSetKey, preparationSeconds, () => props.visible && sessionActive.value], ([key, seconds, visible]) => {
  if (!visible || key !== shownActiveSet.value) {
    shownActiveSet.value = undefined
    if (error.value === clockChangeMessage) error.value = ''
  }
  if (visible && key && seconds === 0) shownActiveSet.value = key
}, { immediate: true, flush: 'post' })

watch(() => props.visible, (visible) => {
  if (visible === false) resetForm()
  else reopenSession()
})
watch(canChooseExercise, (allowed) => { if (!allowed) choosingExercise.value = false })
watch(currentExerciseId, followCurrentExercise, { immediate: true })
onActivated(() => {
  sessionActive.value = true
  reopenSession()
})
onDeactivated(() => {
  sessionActive.value = false
  resetForm()
})

function followCurrentExercise() {
  if (currentExerciseId.value) viewedExerciseId.value = currentExerciseId.value
}

function reopenSession() {
  openedAt = Date.now()
  followCurrentExercise()
}

function openChoice() {
  choosingExercise.value = true
  error.value = ''
}

function canChooseFromPage(exercise: WorkoutExercise) {
  return canChooseExercise.value && exercise.id !== next.value?.id && hasPendingSets(exercise)
}

async function chooseNext(exercise: WorkoutExercise) {
  if (busy.value || !canChooseExercise.value || !hasPendingSets(exercise)) return
  if (exercise.id !== next.value?.id && !(await change(() => props.chooseExercise(props.workoutId, exercise.id)))) return
  choosingExercise.value = false
  finishEarly.value = false
  await nextTick()
  if (props.visible) nextSetHeading.value?.focus()
}

function openAdd(event: MouseEvent) {
  formTrigger.value = event.currentTarget as HTMLElement
  error.value = ''
  addExercise.value = true
}

function openManual(id: string, event: MouseEvent) {
  formTrigger.value = event.currentTarget as HTMLElement
  error.value = ''
  manualExercise.value = id
}

function closeLibrary() {
  libraryOpen.value = false
}

function chooseExercise(name: string, catalogId: string) {
  exerciseName.value = name
  exerciseCatalogId.value = catalogId
  error.value = ''
  closeLibrary()
}

function useCustomExercise() {
  closeLibrary()
  void nextTick(() => nameInput.value?.focus())
}

function resetForm() {
  closeLibrary()
  choosingExercise.value = false
  addExercise.value = false
  manualExercise.value = undefined
}

function closeForm() {
  if (busy.value) return
  resetForm()
  error.value = ''
}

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

function saveWorkout(workout: Workout) {
  return props.save(props.workoutId, workout, props.workout)
}

async function begin(exercise: WorkoutExercise) {
  await change(() => saveWorkout(startSet(props.workout, exercise, new Date(), openedAt)))
}

async function complete() {
  if (busy.value || preparation.value) return
  const actualWeight = asNumber(weight.value)
  const actualReps = asNumber(reps.value)
  if (actualWeight === undefined || actualWeight < 0 || actualReps === undefined
    || actualReps < 0 || !Number.isInteger(actualReps)) {
    error.value = '请填写实际重量和有效次数。'
    return
  }
  const now = new Date()
  const startedAt = props.workout.activeSet?.startedAt
  if (startedAt && now.getTime() < Date.parse(startedAt)) {
    error.value = clockChangeMessage
    await nextTick()
    activeSetError.value?.scrollIntoView({ block: 'nearest' })
    return
  }
  const updated = completeSet(props.workout, actualWeight, actualReps, now, props.changeRestSeconds)
  if (updated !== props.workout) await change(() => saveWorkout(updated))
}

async function cancelCurrentSet() {
  await change(() => saveWorkout(cancelSet(props.workout, new Date())))
}

async function stopRest() {
  const updated = endRestEarly(props.workout, new Date())
  if (updated !== props.workout && await change(() => saveWorkout(updated))) {
    await nextTick()
    nextSetHeading.value?.focus({ preventScroll: true })
  }
}

async function addFreeExercise() {
  const name = exerciseName.value.trim()
  const targetSets = asNumber(freeSets.value)
  const targetReps = asNumber(freeReps.value)
  const targetWeightKg = asNumber(freeWeight.value)
  const restSeconds = asNumber(freeRest.value)
  if (!name || targetSets === undefined || targetSets < 1 || !Number.isInteger(targetSets)
    || targetReps === undefined || targetReps < 1 || !Number.isInteger(targetReps)
    || targetWeightKg === undefined || targetWeightKg < 0
    || restSeconds === undefined || restSeconds < 0 || !Number.isInteger(restSeconds)) {
    error.value = '请填写动作名称、有效组数、每组次数、重量和休息时长。'
    return
  }
  const firstExercise = !props.workout.exercises.length
  const exerciseId = newId()
  const saved = await change(() => saveWorkout({
    ...props.workout,
    exercises: [...props.workout.exercises, {
      id: exerciseId,
      name,
      ...(exerciseCatalogId.value ? { catalogId: exerciseCatalogId.value } : {}),
      targetSets,
      targetReps,
      targetWeightKg,
      restSeconds,
      actualSets: [],
    }],
  }))
  if (saved) {
    viewedExerciseId.value = exerciseId
    exerciseName.value = ''
    exerciseCatalogId.value = undefined
    addExercise.value = false
    if (firstExercise) void nextTick(() => addTrigger.value?.focus({ preventScroll: true }))
  }
}

async function recordManual(set: ActualSet, name: string) {
  if (!manualExercise.value) return
  const newExercise = manualExercise.value === 'new'
  const exerciseId = newExercise ? newId() : manualExercise.value
  const saved = await change(() => {
    if (newExercise) {
      return saveWorkout({
        ...props.workout,
        exercises: [...props.workout.exercises, { id: exerciseId, name, actualSets: [set] }],
      })
    }
    return saveWorkout(appendSet(props.workout, exerciseId, set))
  })
  if (saved) {
    manualExercise.value = undefined
    if (newExercise) viewedExerciseId.value = exerciseId
  }
}

async function endWorkout() {
  if (confirmEarlyFinish.value && !finishEarly.value) {
    finishEarly.value = true
    return
  }
  if (await change(() => props.finish(props.workoutId))) finishEarly.value = false
}
</script>

<template>
  <div class="page session-page" :data-feedback-activity="feedbackActivity">
    <TrainingSessionHeader :music="workout.status === 'inProgress' && !paused && workout.exercises.length > 0" :title="workout.title" :date="workout.date"
      :plan-name="workout.planName === workout.title ? undefined : workout.planName" :plan-round="workout.planRound"
      @back="emit('back')" />

    <section v-if="paused && workout.pausedUntil" class="card card-plain">
      <h2>已请假</h2>
      <p class="section-subtitle"><time :datetime="workout.pausedUntil">{{ displayDate(workout.pausedUntil, true) }}</time>继续训练。</p>
    </section>

    <section v-else-if="workout.status === 'inProgress' && (!showResults || next || active)" class="hero session-hero" aria-label="训练进度">
      <header class="section-head session-status">
        <p class="session-phase" :class="{ 'session-phase-overtime': timer?.overtime && next }" role="status">{{ phase }}</p>
        <p class="session-count">已记录 <strong>{{ performed }}</strong> 组</p>
      </header>

      <div v-if="next && nextSet && !active" class="session-stage" :class="{ 'session-stage-timed': rest }">
        <div v-if="rest" class="timer-display" :class="{ overtime: timer?.overtime }">
          <div class="timer-face">
            <p class="timer-label" aria-hidden="true">{{ clockLabel }}</p>
            <p class="timer-number" :class="{ 'timer-number-long': clock.length > 6 }" role="timer" aria-live="off"
              :aria-label="clockLabel">{{ clock }}</p>
          </div>
          <div class="timer-summary">
            <p class="timer-target">目标间歇 <strong>{{ formatDuration(rest.targetSeconds) }}</strong></p>
            <div class="timer-track" role="progressbar" aria-label="目标间歇进度" :aria-valuenow="restPercent"
              aria-valuemin="0" aria-valuemax="100">
              <span :style="{ width: restPercent + '%' }"></span>
            </div>
          </div>
        </div>

        <div class="session-set">
          <div class="section-head session-set-label">
            <h2 ref="nextSetHeading" tabindex="-1">{{ next.name }}</h2>
            <p class="session-sequence">
              第 <strong>{{ nextSet.number }}<template v-if="nextSet.total !== undefined"> / {{ nextSet.total }}</template></strong> 组
            </p>
          </div>
          <dl class="set-targets">
            <div>
              <dt>{{ nextSet.planned ? '目标重量' : '预填重量' }}</dt>
              <dd><strong>{{ nextSet.weight }}</strong> kg</dd>
            </div>
            <div>
              <dt>{{ nextSet.planned ? '目标次数' : '预填次数' }}</dt>
              <dd><strong>{{ nextSet.reps }}</strong> 次</dd>
            </div>
          </dl>
          <div class="session-set-actions" :class="{ 'session-set-actions-paired': rest }">
            <button type="button" class="button primary session-command" :disabled="busy" @click="begin(next)">
              {{ rest ? '开始下一组' : '开始本组' }}
            </button>
            <button v-if="rest" type="button" class="button secondary session-command" :disabled="busy || !timer || timer.overtime"
              @click="stopRest">提前结束休息</button>
          </div>
          <div class="session-set-tools" :class="{ 'session-set-tools-paired': canChooseExercise }">
            <WorkoutExerciseReference :key="next.id" :name="next.name" :catalog-id="next.catalogId" :visible="visible"
              :stretch="canChooseExercise" />
            <button v-if="canChooseExercise" ref="choiceTrigger" type="button" class="button secondary session-switch"
              aria-haspopup="dialog" :disabled="busy" @click="openChoice"><AppIcon name="list" /> 换动作</button>
          </div>
        </div>
      </div>

      <div v-else-if="active && preparation" class="session-set" aria-label="本组准备">
        <div class="section-head session-set-label">
          <h2>{{ active.name }}</h2>
          <p class="session-sequence">第 <strong>{{ active.actualSets.length + 1 }}</strong> 组</p>
        </div>
        <SetPreparationCountdown :seconds="preparation" />
        <p v-if="error" class="session-error" role="alert">{{ error }}</p>
        <button type="button" class="button secondary" :disabled="busy" @click="cancelCurrentSet">取消本组</button>
      </div>

      <form v-else-if="active" class="session-set" aria-label="记录本组结果" @submit.prevent="complete">
        <div class="session-set-heading">
          <div class="section-head session-set-label">
            <h2>{{ active.name }}</h2>
            <p class="session-sequence">
              第 <strong>{{ active.actualSets.length + 1 }}</strong>
              <template v-if="setGoal(active) !== undefined && active.actualSets.length < expectedSets(active)"> / {{ expectedSets(active) }}</template> 组
            </p>
          </div>
        </div>
        <div v-if="activeClock || activeInterval" class="session-live-timing">
          <p v-if="activeClock">本组用时 <strong role="timer" aria-label="本组用时" aria-live="off">{{ activeClock }}</strong></p>
          <p v-if="activeInterval">组前 <strong>{{ activeInterval }}</strong></p>
        </div>
        <div class="session-field-grid">
          <label class="field session-field">重量（kg）
            <input v-model.number="weight" type="number" inputmode="decimal" aria-label="实际重量（kg）"
              min="0" step="any" required :disabled="busy" />
          </label>
          <label class="field session-field">实际次数
            <input v-model.number="reps" type="number" inputmode="numeric" min="0" step="1" required :disabled="busy" />
          </label>
        </div>
        <div class="session-active-actions">
          <button type="submit" class="button primary session-command" :disabled="busy">{{ busy ? '正在保存…' : '完成本组' }}</button>
          <button type="button" class="button secondary" :disabled="busy" @click="cancelCurrentSet">取消本组</button>
        </div>
        <p v-if="error" ref="activeSetError" class="session-error" role="alert">{{ error }}</p>
        <WorkoutExerciseReference :key="active.id" :name="active.name" :catalog-id="active.catalogId" :visible="visible" />
      </form>

      <div v-else class="session-set">
        <h2>{{ workout.exercises.length ? '已记录训练组次' : '添加第一个动作' }}</h2>
        <p class="muted">{{ workout.exercises.length ? '可继续加练，或结束本次训练。' : '添加动作后逐组训练，也可以补记已经完成的动作。' }}</p>
        <button v-if="!workout.exercises.length" type="button" class="button primary session-command"
          aria-haspopup="dialog" :disabled="busy" @click="openAdd">＋ 加练动作</button>
      </div>
    </section>

    <section v-if="canFinish && !showResults" class="session-finish"
      :class="{ card: finishEarly }" aria-label="结束训练">
      <p v-if="finishEarly" class="section-subtitle" role="status">还有计划组次未做。结束后将保留已记录的组次。</p>
      <div class="actions">
        <button type="button" class="button" :class="!next ? 'primary' : finishEarly ? 'secondary' : 'ghost'"
          :disabled="busy" @click="endWorkout">
          {{ busy ? '正在保存…' : finishEarly ? '确认结束本次训练' : '结束本次训练' }}
        </button>
        <button v-if="finishEarly" type="button" class="button ghost" @click="finishEarly = false">继续训练</button>
      </div>
    </section>

    <section v-if="showResults" class="card session-result">
      <div class="section-head">
        <h2>训练总览</h2>
        <span v-if="workout.status === 'complete'" class="badge accent">已结束</span>
        <span v-else class="badge session-result-reached">目标已达成</span>
      </div>
      <dl class="session-result-totals">
        <div>
          <dt>记录组数</dt>
          <dd><strong>{{ performed }}</strong> 组</dd>
        </div>
        <div>
          <dt>实练动作</dt>
          <dd><strong>{{ results.recordedExercises }}</strong> 项</dd>
        </div>
        <div v-if="results.goalCount">
          <dt>达标动作</dt>
          <dd><strong>{{ results.reachedGoals }}</strong> / {{ results.goalCount }} 项</dd>
        </div>
      </dl>
      <p v-if="workout.scheduledDate" class="section-subtitle">
        原定 <time :datetime="workout.scheduledDate">{{ displayDate(workout.scheduledDate, true) }}</time>
      </p>
      <button v-if="workout.status === 'complete' && performed" type="button" class="button secondary" @click="emit('review')">复盘这次训练</button>
      <button v-else-if="canFinish" type="button" class="button primary" :disabled="busy" @click="endWorkout">
        {{ busy ? '正在保存…' : '结束本次训练' }}
      </button>
    </section>

    <WorkoutExercisePager v-if="workout.exercises.length" v-model="viewedExerciseId" :exercises="workout.exercises"
      :date="workout.date" :finished="workout.status === 'complete'" :set-timings="setTimings" :active-exercise-id="paused ? undefined : active?.id">
      <template #actions="{ exercise }">
        <div v-if="(!active && !timer) || canChooseFromPage(exercise)" class="actions">
          <button v-if="canChooseFromPage(exercise)" type="button" class="button secondary" :disabled="busy"
            @click="chooseNext(exercise)">做这个动作</button>
          <template v-if="!active && !timer">
            <button v-if="workout.status === 'inProgress' && !paused && !hasPendingSets(exercise)" type="button"
              class="button secondary" :disabled="busy" @click="begin(exercise)">加练一组</button>
            <button type="button" class="button ghost" aria-haspopup="dialog" :disabled="busy"
              @click="openManual(exercise.id, $event)">补记一组</button>
          </template>
        </div>
      </template>
    </WorkoutExercisePager>

    <section v-if="!active && !timer" class="session-tools">
      <h2>{{ workout.status === 'complete' ? '补充训练记录' : '加练与补记' }}</h2>
      <div class="actions">
        <button v-if="workout.status === 'inProgress' && !paused && workout.exercises.length" ref="addTrigger" type="button"
          class="button secondary" aria-haspopup="dialog" :disabled="busy" @click="openAdd">＋ 加练动作</button>
        <button type="button" class="button secondary" aria-haspopup="dialog" :disabled="busy"
          @click="openManual('new', $event)">＋ 补记其他动作</button>
      </div>
    </section>

    <BottomSheet :open="choiceOpen" title="换动作" :heading-id="choiceHeadingId" :return-focus="choiceTrigger"
      @close="choosingExercise = false">
      <ul class="exercise-choices" role="list">
        <li v-for="exercise in pendingExercises" :key="exercise.id">
          <button type="button" class="button secondary exercise-choice" :aria-current="exercise.id === next?.id ? 'true' : undefined"
            :disabled="busy" @click="chooseNext(exercise)">
            <span class="exercise-choice-name">{{ exercise.name }}</span>
            <span class="section-subtitle">
              第 {{ exercise.actualSets.length + 1 }}<template v-if="setGoal(exercise) !== undefined"> / {{ setGoal(exercise) }}</template> 组
              <strong v-if="exercise.id === next?.id"> · 已选</strong>
            </span>
          </button>
        </li>
      </ul>
      <p v-if="error && choiceOpen" class="error-text" role="alert">{{ error }}</p>
    </BottomSheet>

    <BottomSheet :open="formOpen" :title="formTitle" :heading-id="formHeadingId" :return-focus="formTrigger" @close="closeForm">
      <form v-if="formOpen && addExercise" class="stack" :aria-labelledby="formHeadingId"
        :data-feedback-activity="feedbackActivity" @submit.prevent="addFreeExercise">
        <div class="stack-tight">
          <label class="field">动作名称
            <input ref="nameInput" v-model="exerciseName" required :disabled="busy" @input="exerciseCatalogId = undefined" />
          </label>
          <div class="actions">
            <button ref="libraryTrigger" type="button" class="button secondary" aria-haspopup="dialog" :disabled="busy"
              @click="libraryOpen = true">从动作库选择</button>
          </div>
        </div>
        <div class="field-grid">
          <label class="field">组数
            <input v-model.number="freeSets" type="number" inputmode="numeric" required min="1" step="1" :disabled="busy" />
          </label>
          <label class="field">每组次数
            <input v-model.number="freeReps" type="number" inputmode="numeric" required min="1" step="1" :disabled="busy" />
          </label>
          <label class="field">预填重量（kg）
            <input v-model.number="freeWeight" type="number" inputmode="decimal" required min="0" step="any" :disabled="busy" />
          </label>
          <label class="field">组间休息（秒）
            <input v-model.number="freeRest" type="number" inputmode="numeric" required min="0" step="1" :disabled="busy" />
          </label>
        </div>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <div class="actions">
          <button type="submit" class="button primary" :disabled="busy">添加到训练</button>
          <button type="button" class="button ghost" :disabled="busy" @click="closeForm">取消</button>
        </div>
      </form>
      <template v-else-if="formOpen && manualExercise">
        <p v-if="recordingExercise" class="section-subtitle">{{ recordingExercise.name }}</p>
        <ManualSetForm :key="manualExercise" :date="workout.status === 'complete' ? workout.date : today"
          :max-date="today" :busy="busy" :new-exercise="manualExercise === 'new'" @save="recordManual" @cancel="closeForm" />
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
      </template>
    </BottomSheet>
    <BottomSheet :open="showLibrary" title="动作库" :heading-id="libraryHeadingId" :return-focus="libraryTrigger" @close="closeLibrary">
      <ExercisePicker v-if="showLibrary" :current-name="exerciseName" :current-catalog-id="exerciseCatalogId"
        @choose="chooseExercise" @manual="useCustomExercise" />
    </BottomSheet>
    <p v-if="error && !active && !formOpen && !choiceOpen" class="error-text" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.session-page { gap: min(var(--space-12), 12px); }
.session-hero {
  gap: min(var(--space-12), 10px);
  padding: clamp(12px, 4vw, 22px);
  border: 1px solid var(--dark-line);
  background: var(--dark-panel);
  color: var(--on-dark);
}
.session-phase, .session-count {
  color: var(--on-dark-muted);
  font-size: .86rem;
  font-weight: 680;
  line-height: 1.3;
}
.session-phase { display: flex; align-items: center; gap: .5rem; color: var(--on-dark); }
.session-phase::before {
  content: '';
  flex: none;
  inline-size: .44rem;
  block-size: .44rem;
  border-radius: 50%;
  background: var(--action);
}
.session-phase-overtime { color: var(--warning-on-dark); }
.session-status { align-items: baseline; flex-wrap: wrap; gap: var(--space-4) var(--space-12); }
.session-count strong { color: var(--on-dark); font-variant-numeric: tabular-nums; }
.session-stage { display: grid; gap: min(var(--space-12), 10px); min-inline-size: 0; }
.timer-display {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, .75fr);
  gap: var(--space-12);
  align-items: end;
  min-inline-size: 0;
  padding-block-end: min(var(--space-12), 10px);
  border-block-end: 1px solid var(--dark-line);
  --timer-color: var(--action);
}
.timer-display.overtime { --timer-color: var(--warning-on-dark); }
.timer-face { --timer-font-size: clamp(2rem, 13vw, 4.25rem); min-inline-size: 0; container-type: inline-size; }
.timer-label { color: var(--on-dark-muted); font-size: .85rem; line-height: 1.3; }
.timer-number {
  display: grid;
  align-items: end;
  min-block-size: calc(1.1 * var(--timer-font-size));
  color: var(--on-dark);
  font-family: var(--font-numeric, system-ui);
  font-size: min(var(--timer-font-size), 30cqi);
  font-variant-numeric: tabular-nums lining-nums;
  line-height: 1.1;
  font-weight: 600;
  letter-spacing: -.065em;
}
.timer-number-long { font-size: min(var(--timer-font-size), 22cqi); }
.timer-display.overtime .timer-number { color: var(--timer-color); }
.timer-summary { display: grid; align-content: end; gap: var(--space-8); padding-block-end: var(--space-4); }
.timer-track { height: .32rem; overflow: hidden; border-radius: 999px; background: var(--dark-line); }
.timer-track span { display: block; height: 100%; background: var(--timer-color); border-radius: inherit; }
.timer-target, .session-sequence { color: var(--on-dark-muted); font-size: .83rem; line-height: 1.3; }
.timer-target strong { display: block; }
.timer-target strong, .session-sequence strong { color: var(--on-dark); font-variant-numeric: tabular-nums; }
.session-set { display: grid; gap: min(var(--space-8), 8px); min-inline-size: 0; }
.session-set h2 { font-size: clamp(1.2rem, 5.5vw, 1.85rem); line-height: 1.25; overflow-wrap: anywhere; }
.session-set-heading { display: grid; gap: var(--space-8); }
.session-set-label { flex-wrap: wrap; align-items: baseline; min-inline-size: 0; }
.session-sequence { white-space: normal; }
.set-targets, .session-field-grid, .session-set-actions-paired, .session-set-tools-paired, .session-active-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-8);
}
.session-field-grid { align-items: end; }
.session-active-actions { grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); }
.session-active-actions .button { padding-inline: var(--space-4); }
.set-targets > div { min-width: 0; padding: var(--space-4) var(--space-8); background: var(--dark-line); border-radius: .45rem; line-height: 1.25; }
.set-targets dt { color: var(--on-dark-muted); font-size: .8rem; }
.set-targets dd { color: var(--on-dark-muted); font-size: .86rem; overflow-wrap: anywhere; }
.set-targets strong, .session-result-totals strong {
  font-family: var(--font-numeric, system-ui);
  font-size: 1.32rem;
  font-weight: 600;
  line-height: 1.22;
  font-variant-numeric: tabular-nums;
}
.set-targets strong { color: var(--on-dark); }
.session-field { color: var(--on-dark-muted); gap: var(--space-4); line-height: 1.3; }
.session-live-timing {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-16);
  color: var(--on-dark-muted);
  font-size: .875rem;
  overflow-wrap: anywhere;
}
.session-live-timing strong { color: var(--on-dark); font-variant-numeric: tabular-nums; }
.session-live-timing p { line-height: 1.3; }
.session-field input {
  min-height: var(--touch-target);
  padding-block: var(--space-4);
  background: var(--dark-line);
  border-color: var(--on-dark-muted);
  color: var(--on-dark);
  color-scheme: dark;
  font-family: var(--font-numeric, system-ui);
  font-size: 1.6rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.session-field input:focus-visible { outline-color: var(--action); }
.session-error { color: var(--warning-on-dark); font-size: .86rem; }
.session-command { min-height: var(--touch-target); }
.session-set-actions { display: grid; }
.session-set-actions .button { padding: var(--space-4); font-size: .84rem; }
.session-set-tools { display: grid; gap: var(--space-8); }
.session-set-tools .button.session-switch { border-color: var(--dark-line); background: transparent; }
.session-set-tools .app-icon { inline-size: 1rem; block-size: 1rem; }
.exercise-choices { display: grid; gap: var(--space-8); padding: 0; margin: 0; list-style: none; }
.exercise-choice { inline-size: 100%; justify-content: space-between; flex-wrap: wrap; text-align: start; }
.exercise-choice[aria-current="true"] { background: var(--accent-soft); border-color: var(--accent); }
.exercise-choice-name { min-inline-size: 0; overflow-wrap: anywhere; }
.session-finish:not(.card) { display: grid; justify-content: end; }
.session-result .button { justify-self: start; }
.session-result-totals { display: flex; flex-wrap: wrap; gap: var(--space-12) var(--space-24); }
.session-result-totals dt, .session-result-totals dd { color: var(--muted); font-size: .875rem; }
.session-result-totals dd { font-variant-numeric: tabular-nums; }
.session-result-totals strong { color: var(--ink); font-size: 1.6rem; }
.session-result-reached { color: var(--success); background: var(--success-soft); }
.session-tools { display: grid; gap: var(--space-12); }

@media (min-width: 42rem) {
  .session-stage-timed { grid-template-columns: minmax(0, .72fr) minmax(0, 1fr); align-items: start; }
  .timer-display { grid-template-columns: minmax(0, 1fr); border: 0; }
  .session-stage-timed .session-set { padding-inline-start: var(--space-12); border-inline-start: 1px solid var(--dark-line); }
}

@media (min-width: 42rem) and (orientation: landscape) {
  .session-stage:not(.session-stage-timed) .session-set, form.session-set {
    grid-template-columns: minmax(0, 1fr) minmax(0, .82fr);
  }
  .session-stage:not(.session-stage-timed) .session-set-label { grid-column: 1 / -1; }
  .session-stage:not(.session-stage-timed) .session-set-tools { grid-column: 2; }
  .session-set-heading, .session-field-grid { grid-column: 1; }
  .session-live-timing, .session-active-actions { grid-column: 2; align-self: center; }
  .session-error { grid-column: 1 / -1; }
  .session-stage-timed { grid-template-areas: 'timer next' 'commands targets' '. tools'; }
  .session-stage-timed .session-set { display: contents; }
  .session-stage-timed .session-set-label { grid-area: next; }
  .session-stage-timed .timer-display {
    grid-area: timer;
    grid-template-columns: minmax(0, 1fr) minmax(0, .75fr);
    padding-block-end: 0;
  }
  .session-stage-timed .timer-face { --timer-font-size: clamp(2.2rem, 8vh, 3.2rem); }
  .session-stage-timed .set-targets { grid-area: targets; }
  .session-stage-timed .session-set-actions { grid-area: commands; }
  .session-stage-timed .session-set-tools { grid-area: tools; }
}
</style>
