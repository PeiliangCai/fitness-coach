<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { client, newId } from '../../core/client'
import { notifications } from '../../core/notifications'
import { sameRest, type RestReminder } from '../../platform/rest-alert'
import { useUpdateGuard } from '../../platform/updates'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { activePlans } from '../plans/planRecords'
import { courseActionCount } from '../plans/coursePlan'
import { planRoundAt, planRounds, withLegacyLeave } from '../plans/planSchedule'
import { displayDate, localDate } from '../records/localDate'
import type { ActualSet, Plan, Workout } from '../records/types'
import { errorMessage } from '../records/validation'
import { courseSteps, currentCourseStep } from './courseWorkout'
import CourseWorkoutSession from './CourseWorkoutSession.vue'
import ManualSetForm from './ManualSetForm.vue'
import TrainingExerciseShortcut from './TrainingExerciseShortcut.vue'
import TrainingHeroArtwork from './TrainingHeroArtwork.vue'
import TrainingReminderPrompt from './TrainingReminderPrompt.vue'
import { displayTrainingDayTitle } from './trainingAreas'
import { exerciseChangeRestSeconds, trainingSettingsId, type TrainingSettings } from './trainingSettings'
import { useCourseTraining } from './useCourseTraining'
import { useTrainingVoice } from './useTrainingVoice'
import type { WorkoutOverlayControl } from './useWorkoutOverlay'
import WeekActivity from './WeekActivity.vue'
import { calendarLeaves } from './weekActivity'
import WorkoutSession from './WorkoutSession.vue'
import { freeWorkoutTitle, isExerciseChangeRest, nextExercise, performedSets, plannedWorkout, postponePlan, restReminder, restTimer, schedulePosition, uniquePlannedWorkouts, workoutCompletionChanges, type WorkoutPreparation } from './workout'

const props = defineProps<{
  today: string
  now: number
  visible: boolean
  tabActive: boolean
  overlay: WorkoutOverlayControl
  request?: { id?: string; count: number }
}>()
const emit = defineEmits<{ plans: []; coach: [intent: 'plan' | 'review', workoutId?: string] }>()

const selectedId = ref<string>()
const freePreview = ref<{ id: string; userId: string }>()
const overviewHeading = ref<HTMLElement>()
const sessionContent = ref<HTMLElement>()
const manual = ref(false)
const manualStarted = ref(false)
const busy = ref(false)
const leaveNotice = ref('')
const error = ref('')
const selectedPlanId = ref<string>()
const overviewPanel = ref<'plans' | 'exercises'>()
const planTrigger = ref<HTMLButtonElement>()
const exercisesTrigger = ref<HTMLButtonElement>()
let navigationRevision = 0
const plans = computed(activePlans)
const workouts = computed(() => uniquePlannedWorkouts(client.list<Workout>('workout')))
const leaves = computed(() => calendarLeaves(client.list<Plan>('plan'), workouts.value))
const changeRestSeconds = computed(() => exerciseChangeRestSeconds(client.get<TrainingSettings>('profile', trainingSettingsId)?.data))
const arrangements = computed(() => plans.value.map((plan) => {
  const position = schedulePosition(plan.id, plan.data, workouts.value, props.today)
  const workout = workouts.value.find(({ data }) => data.planId === plan.id && data.planCursor === position.cursor)
  const due = position.day?.type === 'train' && position.scheduledDate <= props.today
  return { plan, position, workout, due }
}))
const arrangement = computed(() => arrangements.value.find(({ plan }) => plan.id === selectedPlanId.value)
  ?? arrangements.value.find(({ due }) => due)
  ?? arrangements.value.find(({ position }) => position.day)
  ?? arrangements.value[0])
const plan = computed(() => arrangement.value?.plan)
const position = computed(() => arrangement.value?.position)
const positionWorkout = computed(() => arrangement.value?.workout)
const due = computed(() => arrangement.value?.due)
const round = computed(() => plan.value && position.value && planRounds(plan.value.data) > 1
  ? planRoundAt(plan.value.data, position.value.cursor) : undefined)
const planDayTitle = computed(() => {
  const day = position.value?.day
  return day?.type === 'train' ? displayTrainingDayTitle(day.title) : day?.title
})
const calendarPlans = computed(() => arrangements.value.map(({ plan, position }) => ({
  id: plan.id, data: plan.data, position,
})))
const unfinishedWorkouts = computed(() => {
  const scheduled = new Set(arrangements.value.filter(({ due }) => due).map(({ workout }) => workout?.id))
  return workouts.value.filter(({ id, data }) => !scheduled.has(id) && data.status === 'inProgress'
    && (!data.pausedUntil || data.pausedUntil <= props.today),
  ).sort((a, b) => {
    const recent = (workout: Workout) => workout.course?.timer?.startedAt !== undefined
      ? new Date(workout.course.timer.startedAt).toISOString()
      : workout.activeSet?.startedAt ?? workout.rest?.startedAt ?? workout.startedAt ?? workout.date
    return recent(b.data).localeCompare(recent(a.data))
  })
})
const freeWorkout = computed(() => unfinishedWorkouts.value.find(({ data }) => !data.planId))
const activePlannedExercise = computed(() => positionWorkout.value?.data.activeSet?.exerciseId)
const selectedPlannedExercise = computed(() => {
  const workout = positionWorkout.value?.data
  if (workout?.nextExerciseId && !workout.activeSet) return nextExercise(workout)?.id
})
const pendingExercises = computed(() => {
  const day = position.value?.day
  if (!due.value || !day || day.course || positionWorkout.value?.data.course) return []
  const planned = positionWorkout.value?.data.exercises.flatMap((exercise) => {
    const target = exercise.planned ?? day.exercises.find(({ id }) => id === exercise.id)
    if (!target) return []
    return [{ ...target, id: exercise.id, name: exercise.name, remaining: target.sets - exercise.actualSets.length }]
  }) ?? day.exercises.map((exercise) => ({ ...exercise, remaining: exercise.sets }))
  return planned.filter(({ remaining }) => remaining > 0)
})
const exercisePreview = computed(() => pendingExercises.value.find(({ id }) => id === (activePlannedExercise.value ?? selectedPlannedExercise.value))
  ?? pendingExercises.value[0])
const selectedRecord = computed(() => selectedId.value ? client.get<Workout>('workout', selectedId.value) : undefined)
const currentCourse = computed(() => positionWorkout.value?.data.course ?? position.value?.day?.course)
const courseActionTotal = computed(() => currentCourse.value ? courseActionCount(currentCourse.value) : 0)
const courseStepTotal = computed(() => currentCourse.value ? courseSteps(currentCourse.value).length : 0)
const selected = computed<{ id: string; data: Workout } | undefined>(() => {
  if (selectedRecord.value) return selectedRecord.value
  const preview = freePreview.value
  if (!preview || selectedId.value !== preview.id || client.state.session?.userId !== preview.userId) return
  return {
    id: preview.id,
    data: { date: props.today, title: freeWorkoutTitle, status: 'inProgress', exercises: [] } satisfies Workout,
  }
})
const courseTraining = useCourseTraining({ selected: () => selectedRecord.value, visible: () => props.visible, save: saveCourseWorkout })
useTrainingVoice(() => selectedRecord.value, () => props.visible)
const { busy: courseBusy, error: courseError, command: handleCourseCommand } = courseTraining
defineExpose({ selectedWorkoutId: computed(() => selectedRecord.value?.id) })
useUpdateGuard(() => busy.value || courseBusy.value ? 'busy' : undefined)

watch(() => props.request, (request) => {
  if (!request) return
  if (request.id) showWorkout(request.id)
  else showOverview()
}, { immediate: true })

watch(() => props.visible, (visible) => {
  if (visible) return
  leaveNotice.value = ''
  overviewPanel.value = undefined
  navigationRevision += 1
  if (freePreview.value?.id === selectedId.value && !selectedRecord.value) selectedId.value = undefined
})

watch(leaveNotice, (text, _, onCleanup) => {
  if (!text) return
  const timer = window.setTimeout(() => { leaveNotice.value = '' }, 3000)
  onCleanup(() => window.clearTimeout(timer))
})

watch([selectedRecord, () => props.visible], ([record, visible]) => {
  const userId = client.state.session?.userId
  if (!visible || !record || !userId) return
  const reminder = restReminder(record.id, record.data)
  if (reminder && Date.parse(reminder.dueAt) > Date.now()) void notifications.trackRest(client.storageKey(userId), reminder)
})

async function focusPage() {
  await nextTick()
  if (!props.visible) return
  window.scrollTo({ top: 0 })
  const heading = selected.value ? sessionContent.value?.querySelector('h1') : overviewHeading.value
  heading?.focus({ preventScroll: true })
}

function showWorkout(id: string) {
  navigationRevision += 1
  manual.value = false
  overviewPanel.value = undefined
  selectedId.value = id
  void focusPage()
}

function showOverview() {
  if (selectedRecord.value?.data.status === 'complete') notifications.acknowledgeTrainingAlert(selectedRecord.value.id)
  navigationRevision += 1
  manual.value = false
  selectedId.value = undefined
  void focusPage()
}

function restorePromptFocus() {
  if (props.visible && !selected.value && document.activeElement === document.body) {
    overviewHeading.value?.focus({ preventScroll: true })
  }
}

function openManual() {
  error.value = ''
  manualStarted.value = true
  manual.value = true
}

function cancelManual() {
  error.value = ''
  manual.value = false
  manualStarted.value = false
}

function switchPlan(id: string) {
  selectedPlanId.value = id
  overviewPanel.value = undefined
  error.value = ''
  leaveNotice.value = ''
}

function openPendingExercises() {
  error.value = ''
  overviewPanel.value = 'exercises'
}

function workoutProgress(workout: Workout) {
  if (workout.course) {
    const logged = `已完成 ${performedSets(workout)} / ${courseActionCount(workout.course)} 个动作`
    const active = currentCourseStep(workout, props.now)
    if (!active) return logged
    return `${logged} · ${active.timer?.runningSince !== undefined
      ? active.step.kind === 'rest' ? '休息中' : '进行中'
      : active.timer ? '已暂停' : '待开始'}`
  }
  const logged = `已记录 ${performedSets(workout)} 组`
  if (workout.activeSet) return `${logged} · 本组进行中`
  const timer = restTimer(workout, new Date(props.now))
  if (timer) return `${logged} · ${timer.overtime ? '休息结束' : isExerciseChangeRest(workout) ? '换动作休息' : '组间休息'}`
  return logged
}

function workoutPlanLabel(workout: Workout) {
  const name = workout.planName ?? (workout.planId ? client.get<Plan>('plan', workout.planId)?.data.name : undefined)
  return [name, workout.planRound && `第 ${workout.planRound} 轮`].filter(Boolean).join(' · ')
}

function arrangementStatus({ position, due, workout }: (typeof arrangements.value)[number]) {
  if (due) return workout ? '进行中' : position.scheduledDate < props.today ? '待补练' : '今日待练'
  if (!position.day) return '已完成'
  if (position.scheduledDate === props.today && position.day.type === 'rest') return '今日休息'
  return displayDate(position.scheduledDate) + '安排'
}

async function change(action: (revision: number) => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  leaveNotice.value = ''
  try {
    await action(navigationRevision)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function beginPlanned(exerciseId?: string) {
  const record = plan.value
  const current = position.value
  if (!record || !current?.day || !due.value) return
  const existing = positionWorkout.value
  const id = existing?.id ?? `${record.id}-${current.cursor}`
  const initial = existing ? undefined : plannedWorkout(record.id, current.cursor, current.scheduledDate, current.day, new Date(), {
    planName: record.data.name, planRound: round.value,
  })
  if (current.day.course && !existing && !initial?.course) {
    error.value = '这节课程没有可跟练的动作，请先检查课程步骤。'
    return
  }
  await resume(id, exerciseId, initial)
}

async function resume(id: string, exerciseId?: string, initial?: Workout) {
  notifications.prepareForTraining()
  await change(async (revision) => {
    const preparedId = await prepareWorkout(id, { date: localDate(), exerciseId, initial })
    if (revision === navigationRevision && preparedId && client.get('workout', preparedId)) showWorkout(preparedId)
  })
}

function startFree() {
  if (busy.value) return
  const existing = freeWorkout.value
  if (existing) {
    void resume(existing.id)
    return
  }
  const userId = client.state.session?.userId
  if (!userId) return
  notifications.prepareForTraining()
  error.value = ''
  leaveNotice.value = ''
  if (freePreview.value?.userId !== userId) freePreview.value = { id: newId(), userId }
  showWorkout(freePreview.value.id)
}

async function postpone() {
  const record = plan.value
  const current = position.value
  if (!record || !current || !due.value) return
  const started = positionWorkout.value
  if (started?.data.course?.timer?.runningSince !== undefined) {
    error.value = '请先打开并暂停当前跟练步骤，再顺延。'
    return
  }
  if (started?.data.activeSet) {
    error.value = '请先完成或取消进行中的一组。'
    return
  }
  await change(async (revision) => {
    const today = localDate()
    const original = withLegacyLeave(record.id, record.data, workouts.value)
    const updated = postponePlan(original, current.cursor, today)
    if (updated === original) return
    await client.saveMany([
      { kind: 'plan', id: record.id, data: updated, expected: record.data },
      ...(started ? [{
        kind: 'workout' as const,
        id: started.id,
        data: { ...started.data, rest: undefined, pausedUntil: updated.scheduledDate, lastActionDate: today, timingInterrupted: true },
        expected: started.data,
      }] : []),
    ])
    if (revision === navigationRevision && props.visible) {
      leaveNotice.value = `训练已顺延至${displayDate(updated.scheduledDate, true)}`
    }
  })
}

async function saveWorkout(id: string, workout: Workout, expected: Workout) {
  const userId = client.state.session?.userId
  if (!userId) throw new Error('请先登录。')
  const now = new Date()
  const today = localDate(now)
  const data = workout.status === 'inProgress' && !workout.pausedUntil
    ? { ...workout, lastActionDate: today }
    : workout
  const rest = restReminder(id, data)
  const owner = client.storageKey(userId)
  if (data.activeSet) notifications.prepareForTraining()
  if (client.get<Workout>('workout', id)) {
    if (Boolean(data.activeSet) !== Boolean(expected.activeSet)) notifications.acknowledgeTrainingAlert(id)
    const previous = restReminder(id, expected)
    const earlyEnd = data.rest?.endedEarlyAt && data.rest.endedEarlyAt !== expected.rest?.endedEarlyAt
    await saveTimedWorkoutChanges([{ kind: 'workout', id, data, expected }], userId, earlyEnd ? previous : null)
    if (data.activeSet || !sameRest(rest, previous)) void notifications.trackRest(owner, rest)
    return
  }

  const preview = freePreview.value
  if (preview?.id !== id || preview.userId !== userId || selectedId.value !== id) throw new Error('找不到这次训练记录。')
  if (!data.exercises.length) throw new Error('请先添加动作或记录一组。')
  busy.value = true
  try {
    const started = { ...data, date: today, startedAt: now.toISOString() }
    await client.saveMany([{ kind: 'workout', id, data: started }], userId)
    freePreview.value = undefined
  } finally {
    busy.value = false
  }
}

async function prepareWorkout(id: string, options: WorkoutPreparation) {
  const userId = client.state.session?.userId
  const reminder = await client.prepareWorkout(id, options)
  if (!userId || client.state.session?.userId !== userId) return
  const initial = options.initial
  const preparedId = initial?.planId ? workouts.value.find(({ data }) =>
    data.planId === initial.planId && data.planCursor === initial.planCursor,
  )?.id : id
  if (reminder !== undefined && (reminder || (preparedId && notifications.state.restTarget?.workoutId === preparedId))) {
    void notifications.trackRest(client.storageKey(userId), reminder)
  }
  return preparedId
}

async function chooseWorkoutExercise(id: string, exerciseId: string) {
  notifications.prepareForTraining()
  await prepareWorkout(id, { date: localDate(), exerciseId })
}

async function saveTimedWorkoutChanges(changes: Parameters<typeof client.saveMany>[0], userId: string, cancel: RestReminder | null) {
  const owner = client.storageKey(userId)
  const canceled = notifications.cancelRestEarly(owner, cancel)
  try {
    await client.saveMany(changes, userId)
  } catch (failure) {
    if (canceled && cancel && Date.parse(cancel.dueAt) > Date.now() && !notifications.state.restTarget) {
      const current = client.get<Workout>('workout', cancel.workoutId)?.data
      if (current && sameRest(cancel, restReminder(cancel.workoutId, current))) void notifications.trackRest(owner, cancel)
    }
    throw failure
  }
}

async function saveCourseWorkout(id: string, data: Workout, expected: Workout, cancelPrevious: boolean) {
  const userId = client.state.session?.userId
  if (!userId) throw new Error('请先登录。')
  const today = localDate()
  const updated = data.status === 'inProgress' ? { ...data, lastActionDate: today } : data
  const plan = data.planId ? client.get<Plan>('plan', data.planId) : undefined
  const changes = updated.status === 'complete'
    ? workoutCompletionChanges({ id, data: expected }, updated, plan, workouts.value, today)
    : [{ kind: 'workout' as const, id, data: updated, expected }]
  const previous = restReminder(id, expected)
  await saveTimedWorkoutChanges(changes, userId, cancelPrevious ? previous : null)
  const owner = client.storageKey(userId)
  const reminder = restReminder(id, updated)
  if (reminder || (notifications.state.restTarget?.workoutId === id && !sameRest(reminder, previous))) {
    void notifications.trackRest(owner, reminder)
  }
  if (updated.status === 'complete' && selectedId.value === id) void focusPage()
}

async function finishWorkout(id: string) {
  const record = client.get<Workout>('workout', id)
  if (!record || record.data.course || record.data.status !== 'inProgress' || !performedSets(record.data) || record.data.activeSet) return
  notifications.acknowledgeTrainingAlert(id)
  const updated: Workout = {
    ...record.data,
    status: 'complete',
    completedAt: new Date().toISOString(),
    lastActionDate: localDate(),
    nextExerciseId: undefined,
    rest: undefined,
    pausedUntil: undefined,
    timingInterrupted: undefined,
  }
  const parent = record.data.planId ? client.get<Plan>('plan', record.data.planId) : undefined
  await client.saveMany(workoutCompletionChanges(record, updated, parent, workouts.value, props.today))
  if (selectedId.value === id) void focusPage()
}

async function logPast(set: ActualSet, name: string) {
  await change(async (revision) => {
    const id = newId()
    await client.save('workout', id, {
      date: set.date,
      title: '补记训练',
      status: 'complete',
      exercises: [{ id: newId(), name, actualSets: [set] }],
    } satisfies Workout)
    cancelManual()
    if (revision === navigationRevision) showWorkout(id)
  })
}
</script>

<template>
  <div class="training-view">
    <div v-show="selected" ref="sessionContent">
      <KeepAlive>
        <CourseWorkoutSession v-if="selected?.data.course" :key="selected.id" :workout="selected.data"
          :today="today" :now="now" :visible="visible" :busy="courseBusy || busy" :error="courseError || error"
          @command="handleCourseCommand" @resume="resume(selected.id)" @back="showOverview"
          @review="emit('coach', 'review', selected.id)" />
        <WorkoutSession v-else-if="selected" :key="selected.id" :workout-id="selected.id" :today="today" :now="now"
          :workout="selected.data" :preview="!selectedRecord" :visible="visible" :change-rest-seconds="changeRestSeconds"
          :save="saveWorkout" :finish="finishWorkout"
          :choose-exercise="chooseWorkoutExercise" @back="showOverview"
          @review="emit('coach', 'review', selected?.id)" />
      </KeepAlive>
    </div>

    <div v-show="!selected" class="page training-page" data-feedback-activity="training_today">
      <header class="training-heading">
        <h1 ref="overviewHeading" tabindex="-1">今日训练</h1>
        <time class="training-date" :datetime="today">{{ displayDate(today, true) }}</time>
      </header>

      <section class="training-board" aria-label="今日安排">
        <div class="hero training-hero">
          <TrainingHeroArtwork :active="visible && !selected && !overviewPanel && !manual" />
          <div class="training-hero-body">
            <template v-if="due && position?.day">
              <p class="training-kicker">
                {{ position.scheduledDate < today ? '最早待完成' : positionWorkout ? '训练进行中' : '今日待练' }}
              </p>
              <h2>{{ planDayTitle }}</h2>
              <p class="muted training-hero-meta">
                <span v-if="plan && (!currentCourse || plan.data.name !== position.day.title)">{{ plan.data.name }} · </span>
                <span v-if="round && plan">第 {{ round }} / {{ planRounds(plan.data) }} 轮 · </span>
                <template v-if="currentCourse">{{ courseActionTotal }} 个动作 · {{ courseStepTotal }} 步</template>
                <template v-else>{{ position.day.exercises.length }} 个动作</template>
              </p>
              <p v-if="position.scheduledDate < today" class="muted training-hero-meta">
                原定 <time :datetime="position.scheduledDate">{{ displayDate(position.scheduledDate, true) }}</time>
              </p>
              <p v-if="positionWorkout" class="muted training-hero-meta">{{ workoutProgress(positionWorkout.data) }}</p>
            </template>
            <template v-else>
              <template v-if="position?.day">
                <p class="training-kicker">
                  {{ position.day.type === 'rest' && position.scheduledDate === today ? '计划休息' : '下一次安排' }}
                </p>
                <h2>{{ planDayTitle }}</h2>
                <p class="muted training-hero-meta">
                  <time :datetime="position.scheduledDate">{{ displayDate(position.scheduledDate, true) }}</time> · {{ plan?.data.name }}
                  <span v-if="round && plan"> · 第 {{ round }} / {{ planRounds(plan.data) }} 轮</span>
                </p>
              </template>
              <h2 v-else>{{ plan ? '计划已完成' : '安排你的训练' }}</h2>
            </template>
            <div class="actions training-hero-actions">
              <button v-if="due" type="button" class="button primary training-start" :disabled="busy" @click="beginPlanned()">
                {{ busy ? '正在保存…' : currentCourse ? positionWorkout ? '继续跟练' : '开始跟练' : positionWorkout ? '继续训练' : '开始训练' }}
                <AppIcon name="arrow-right" />
              </button>
              <button v-else type="button" class="button primary training-start" :disabled="busy" @click="startFree">
                {{ freeWorkout ? '继续自由训练' : '开始自由训练' }} <AppIcon name="arrow-right" />
              </button>
              <button v-if="arrangements.length > 1" ref="planTrigger" type="button" class="button secondary"
                :disabled="busy" aria-haspopup="dialog" @click="overviewPanel = 'plans'">切换计划</button>
            </div>
          </div>
        </div>

        <div class="training-shortcuts" role="group" aria-label="训练工具">
          <button type="button" class="training-shortcut" :disabled="busy" @click="startFree">
            <AppIcon name="training" class="shortcut-symbol" />
            <span>自由训练</span>
          </button>
          <button type="button" class="training-shortcut" :disabled="busy || !due" aria-label="请假，明天练" @click="postpone">
            <AppIcon name="calendar" class="shortcut-symbol" />
            <span>请假</span>
          </button>
          <button type="button" class="training-shortcut" aria-label="管理计划" @click="emit('plans')">
            <AppIcon name="plan" class="shortcut-symbol" />
            <span>计划</span>
          </button>
          <button type="button" class="training-shortcut" aria-haspopup="dialog" @click="openManual">
            <AppIcon name="file-plus" class="shortcut-symbol" />
            <span>补记</span>
          </button>
        </div>
      </section>

      <TrainingReminderPrompt v-if="visible && !selected" :overlay="overlay" @settled="restorePromptFocus" />
      <p v-if="leaveNotice" class="leave-notice" role="status">{{ leaveNotice }}</p>
      <p v-if="error && !manual && !overviewPanel" class="error-text" role="alert">{{ error }}</p>

      <div class="training-summary" :class="{ 'training-summary-split': exercisePreview }">
        <section v-if="exercisePreview" class="training-exercises" aria-labelledby="pending-exercises-heading">
          <div class="section-head training-summary-heading">
            <h2 id="pending-exercises-heading">待练动作</h2>
            <button v-if="pendingExercises.length > 1" ref="exercisesTrigger" type="button" class="button ghost all-exercises"
              aria-haspopup="dialog" :aria-label="`查看全部 ${pendingExercises.length} 个待练动作`" @click="openPendingExercises">
              全部 {{ pendingExercises.length }} 项 <AppIcon name="chevron-right" />
            </button>
          </div>
          <TrainingExerciseShortcut :exercise="exercisePreview"
            :active="activePlannedExercise === exercisePreview.id" :selected="selectedPlannedExercise === exercisePreview.id"
            :disabled="busy || (!!activePlannedExercise && activePlannedExercise !== exercisePreview.id)"
            @open="beginPlanned(exercisePreview.id)" />
        </section>
        <WeekActivity :today="today" :visible="visible && !selected" :tab-active="tabActive" :workouts="workouts"
          :plans="calendarPlans" :leaves="leaves" @workout="showWorkout" />
      </div>

      <section v-if="unfinishedWorkouts.length" class="unfinished-workouts" aria-labelledby="unfinished-workouts-heading">
        <h2 id="unfinished-workouts-heading">未结束的训练</h2>
        <ul class="training-list" role="list">
          <li v-for="entry in unfinishedWorkouts" :key="entry.id" class="section-head">
            <div class="stack-tight">
              <h3>{{ entry.data.title }}</h3>
              <p class="section-subtitle">
                <time :datetime="entry.data.date">{{ displayDate(entry.data.date) }}</time> · {{ workoutProgress(entry.data) }}
              </p>
              <p v-if="workoutPlanLabel(entry.data)" class="section-subtitle">{{ workoutPlanLabel(entry.data) }}</p>
            </div>
            <button type="button" class="button ghost" :aria-label="'继续训练：' + entry.data.title" :disabled="busy"
              @click="resume(entry.id)">继续训练 <AppIcon name="arrow-right" /></button>
          </li>
        </ul>
      </section>

      <button v-if="!arrangements.some(({ position }) => position.day)" type="button" class="button ghost training-plan-help"
        @click="emit('coach', 'plan')">找教练制定计划</button>
    </div>

    <BottomSheet :open="overviewPanel === 'plans' && visible && !selected" :return-focus="planTrigger"
      title="切换训练计划" heading-id="training-choose-plan" @close="overviewPanel = undefined">
      <ul class="training-plan-picker" role="list">
        <li v-for="entry in arrangements" :key="entry.plan.id">
          <button type="button" class="training-plan-option" :aria-pressed="entry.plan.id === plan?.id"
            :disabled="busy" @click="switchPlan(entry.plan.id)">
            <strong>{{ entry.plan.data.name }}</strong>
            <span class="section-subtitle">{{ arrangementStatus(entry) }}</span>
          </button>
        </li>
      </ul>
    </BottomSheet>
    <BottomSheet :open="overviewPanel === 'exercises' && visible && !selected" :return-focus="exercisesTrigger"
      title="待练动作" heading-id="training-all-exercises" @close="overviewPanel = undefined">
      <p v-if="activePlannedExercise" class="section-subtitle">完成或取消当前组后可换动作。</p>
      <ol class="training-list" role="list">
        <li v-for="exercise in pendingExercises" :key="exercise.id">
          <TrainingExerciseShortcut :exercise="exercise" :active="activePlannedExercise === exercise.id"
            :selected="selectedPlannedExercise === exercise.id" detailed
            :disabled="busy || (!!activePlannedExercise && activePlannedExercise !== exercise.id)" @open="beginPlanned(exercise.id)" />
        </li>
      </ol>
      <p v-if="error && overviewPanel === 'exercises'" class="error-text" role="alert">{{ error }}</p>
    </BottomSheet>

    <BottomSheet :open="manual && visible && !selected" title="补记训练" heading-id="training-manual-heading" @close="manual = false">
      <ManualSetForm v-if="manualStarted" data-feedback-activity="training_session" :date="today" :max-date="today" :busy="busy" new-exercise
        @save="logPast" @cancel="cancelManual" />
      <p v-if="error && manual" class="error-text" role="alert">{{ error }}</p>
    </BottomSheet>
  </div>
</template>

<style scoped>
.training-page { gap: clamp(.875rem, 3.6vw, 1.5rem); }
.leave-notice {
  position: fixed;
  z-index: 3;
  inset-block-end: calc(var(--navigation-clearance) + var(--space-12));
  inset-inline: var(--space-12);
  inline-size: fit-content;
  max-inline-size: calc(100% - 2 * var(--space-12));
  margin-inline: auto;
  padding: var(--space-8) var(--space-16);
  border-radius: var(--radius);
  color: var(--white);
  background: var(--teal);
  box-shadow: var(--shadow);
  font-size: .875rem;
  font-weight: 650;
  text-align: center;
  pointer-events: none;
}
.training-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .3rem .75rem; min-width: 0; }
.training-date {
  color: var(--muted);
  font-size: .86rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.training-heading h1 { font-size: clamp(1.8rem, 7.3vw, 2.8rem); overflow-wrap: anywhere; }
.training-board { display: grid; gap: var(--space-8); min-width: 0; }
.training-plan-picker {
  display: grid;
  gap: var(--space-8);
  padding: 0;
  margin: 0;
  list-style: none;
}
.training-plan-option {
  display: grid;
  align-content: center;
  inline-size: 100%;
  min-block-size: var(--touch-target);
  padding: var(--space-8) var(--space-12);
  border: 1px solid var(--line);
  border-radius: .625rem;
  background: var(--white);
  color: var(--ink);
  font: inherit;
  text-align: start;
  overflow-wrap: anywhere;
}
.training-plan-option[aria-pressed="true"],
.training-plan-option:enabled:active {
  border-color: var(--teal);
  background: var(--teal-soft);
}
.training-hero {
  --training-dark: var(--dark-panel);
  gap: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--dark-line);
  background: var(--training-dark);
}
@supports (color: color-mix(in srgb, black, white)) {
  .training-hero { --training-dark: color-mix(in srgb, var(--dark-panel) 75%, #101819); }
}
.training-hero-art { position: relative; min-inline-size: 0; }
.training-hero-art::after {
  z-index: 1;
  position: absolute;
  inset: 0;
  inset-block-end: -2px;
  pointer-events: none;
  content: '';
  background: linear-gradient(0deg, var(--training-dark) 4px, transparent 22%);
}
.training-hero-body {
  display: grid;
  justify-items: start;
  gap: var(--space-4);
  min-inline-size: 0;
  padding: clamp(.875rem, 4vw, 1.6rem);
}
.training-kicker {
  display: flex;
  align-items: center;
  gap: .5rem;
  color: var(--on-dark);
  font-size: .85rem;
  font-weight: 700;
  white-space: nowrap;
}
.training-kicker::before {
  content: '';
  flex: 0 0 .45rem;
  height: .45rem;
  border-radius: 50%;
  background: var(--action);
}
.training-hero-body h2 {
  font-size: clamp(1.65rem, 7.4vw, 2.75rem);
  font-weight: 830;
  line-height: 1.12;
  letter-spacing: -.035em;
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.training-hero-meta { font-size: .88rem; line-height: 1.4; }
.training-hero-actions { margin-block-start: var(--space-8); }
.training-start {
  max-width: 100%;
  justify-content: space-between;
}
.training-start .app-icon { width: 1.125rem; height: 1.125rem; }
.training-shortcuts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border: 1px solid var(--line);
  border-radius: .7rem;
  background: var(--white);
}
.training-shortcut {
  display: grid;
  place-content: center;
  justify-items: center;
  min-block-size: var(--touch-target);
  min-inline-size: 0;
  padding: var(--space-8) var(--space-4);
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: .8125rem;
  text-align: center;
  gap: var(--space-4);
  font-weight: 700;
  line-height: 1.28;
  overflow-wrap: anywhere;
}
.training-shortcut + .training-shortcut { border-inline-start: 1px solid var(--line-subtle); }
.training-shortcut:first-child { border-start-start-radius: inherit; border-end-start-radius: inherit; }
.training-shortcut:last-child { border-start-end-radius: inherit; border-end-end-radius: inherit; }
.training-shortcut:enabled:active { background: var(--teal-pressed); }
.training-shortcut:focus-visible { outline-offset: -2px; }
.shortcut-symbol {
  inline-size: 1.125rem;
  block-size: 1.125rem;
  color: var(--teal);
}
.unfinished-workouts {
  display: grid;
  gap: var(--space-12);
  padding: var(--space-16);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--white);
  overflow-wrap: anywhere;
}
.unfinished-workouts .button { justify-content: start; padding-inline: var(--space-8); }
.unfinished-workouts .button .app-icon { inline-size: 1rem; block-size: 1rem; }
.training-list { display: grid; gap: var(--space-8); padding: 0; margin: 0; list-style: none; }
.training-summary { display: grid; align-items: start; gap: var(--space-16); min-width: 0; }
.training-exercises { min-inline-size: 0; }
.training-summary-heading { gap: 0 var(--space-4); }
.training-summary-heading h2 { font-size: 1rem; }
.training-summary-heading h2:only-child { margin-block-end: var(--space-8); }
.all-exercises { padding-inline: var(--space-8); gap: var(--space-4); }
.all-exercises .app-icon { inline-size: 1rem; block-size: 1rem; }
.training-plan-help { justify-self: start; }

@media (hover: hover) {
  .training-shortcut:enabled:hover { background: var(--teal-soft); }
}

@media (prefers-reduced-motion: no-preference) {
  .training-shortcut { transition: background-color var(--press-duration) ease-out; }
}

@media (min-width: 43rem) {
  .training-summary-split { grid-template-columns: minmax(0, 1.1fr) minmax(0, .9fr); }
  .training-hero { grid-template-columns: minmax(0, .9fr) minmax(0, 1.1fr); align-items: center; }
  .training-hero-body { grid-area: 1 / 1; padding-inline-end: var(--space-8); }
  .training-hero-art { grid-area: 1 / 2; }
  .training-hero-art::after {
    background: linear-gradient(90deg, var(--training-dark), transparent 17%),
      linear-gradient(0deg, var(--training-dark) 4px, transparent 15%);
  }
}
</style>
