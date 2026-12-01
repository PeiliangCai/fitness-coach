<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { client, newId } from '../../core/client'
import { activePlan } from '../plans/planRecords'
import { displayDate, formatDuration, localDate, moveDate } from '../records/localDate'
import type { ActualSet, Plan, Workout } from '../records/types'
import { errorMessage } from '../records/validation'
import ManualSetForm from './ManualSetForm.vue'
import WeekActivity from './WeekActivity.vue'
import WorkoutSession from './WorkoutSession.vue'
import { performedSets, plannedWorkout, postponePlan, schedulePosition } from './workout'

const props = defineProps<{
  today: string
  now: number
  request?: { id?: string; count: number }
}>()
const emit = defineEmits<{ plans: []; coach: [intent: 'plan' | 'review', workoutId?: string] }>()

const selectedId = ref<string>()
const overview = ref(false)
const manual = ref(false)
const busy = ref(false)
const message = ref('')
const error = ref('')
const plan = computed(activePlan)
const workouts = computed(() => client.list<Workout>('workout'))
const position = computed(() => plan.value
  ? schedulePosition(plan.value.id, plan.value.data, workouts.value, props.today)
  : undefined)
const positionWorkout = computed(() => workouts.value.find(({ data }) =>
  data.status === 'inProgress' && data.planId === plan.value?.id && data.planCursor === position.value?.cursor,
))
const due = computed(() => position.value?.day?.type === 'train' && position.value.scheduledDate <= props.today)
const others = computed(() => workouts.value.filter(({ id, data }) =>
  id !== positionWorkout.value?.id && data.status === 'inProgress'
  && (!data.pausedUntil || data.pausedUntil <= props.today),
))
const freeWorkout = computed(() => others.value.find(({ data }) => !data.planId))
const recoverable = computed(() => workouts.value.find(({ data }) => data.status === 'inProgress'
  && !data.pausedUntil && (data.lastActionDate === props.today
    || (!data.planId && (data.activeSet || data.rest))),
))
const selected = computed(() => selectedId.value ? client.get<Workout>('workout', selectedId.value) : undefined)
const previewDays = computed(() => {
  const record = plan.value
  if (!record || !position.value?.day) return []
  const { cursor, scheduledDate } = position.value
  return record.data.days.slice(cursor, cursor + 4).map((day, i) => ({
    ...day, cursor: cursor + i, date: moveDate(scheduledDate, i),
  }))
})

watch(() => props.request, (request) => {
  if (!request) return
  if (request.id) showWorkout(request.id)
  else showOverview()
}, { immediate: true })

watch(recoverable, (entry) => {
  if (entry && !selectedId.value && !overview.value) selectedId.value = entry.id
}, { immediate: true })

function showWorkout(id: string) {
  selectedId.value = id
  overview.value = false
  window.scrollTo({ top: 0 })
}

function showOverview() {
  selectedId.value = undefined
  overview.value = true
  window.scrollTo({ top: 0 })
}

async function change(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    await action()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function beginPlanned() {
  const record = plan.value
  const current = position.value
  if (!record || !current?.day || !due.value) return
  if (positionWorkout.value) {
    await resume(positionWorkout.value.id, positionWorkout.value.data)
    return
  }
  await change(async () => {
    const now = new Date()
    const id = `${record.id}-${current.cursor}`
    const workout = plannedWorkout(record.id, current.cursor, current.scheduledDate, current.day, now)
    await client.save('workout', id, workout)
    showWorkout(id)
  })
}

async function resume(id: string, workout: Workout) {
  await change(async () => {
    if (workout.lastActionDate !== props.today || workout.pausedUntil) {
      await client.save('workout', id, { ...workout, lastActionDate: localDate(), pausedUntil: undefined })
    }
    showWorkout(id)
  })
}

async function startFree() {
  const existing = freeWorkout.value
  if (existing) {
    await resume(existing.id, existing.data)
    return
  }
  await change(async () => {
    const id = newId()
    const now = new Date()
    await client.save('workout', id, {
      date: localDate(now),
      lastActionDate: localDate(now),
      title: '自由训练',
      startedAt: now.toISOString(),
      status: 'inProgress',
      exercises: [],
    } satisfies Workout)
    showWorkout(id)
  })
}

async function postpone() {
  const record = plan.value
  const current = position.value
  if (!record || !current || !due.value) return
  const started = positionWorkout.value
  if (started?.data.activeSet) {
    error.value = '请先完成或取消进行中的一组。'
    return
  }
  await change(async () => {
    const today = localDate()
    const updated = postponePlan(record.data, current.cursor, today)
    await client.saveMany([
      { kind: 'plan', id: record.id, data: updated },
      ...(started ? [{
        kind: 'workout' as const,
        id: started.id,
        data: { ...started.data, rest: undefined, pausedUntil: updated.scheduledDate, lastActionDate: today },
      }] : []),
    ])
    message.value = `已顺延至${displayDate(updated.scheduledDate, true)}。`
  })
}

async function saveWorkout(workout: Workout) {
  if (!selected.value) throw new Error('找不到这次训练记录。')
  const data = workout.status === 'inProgress' && !workout.pausedUntil
    ? { ...workout, lastActionDate: localDate() }
    : workout
  await client.save('workout', selected.value.id, data)
}

async function finishWorkout() {
  const record = selected.value
  if (!record || !performedSets(record.data) || record.data.activeSet) return
  const updated: Workout = {
    ...record.data,
    status: 'complete',
    completedAt: new Date().toISOString(),
    lastActionDate: localDate(),
    rest: undefined,
    pausedUntil: undefined,
  }
  const parent = record.data.planId ? client.get<Plan>('plan', record.data.planId) : undefined
  const current = parent ? schedulePosition(parent.id, parent.data, workouts.value, props.today) : undefined
  await client.saveMany([
    { kind: 'workout', id: record.id, data: updated },
    ...(parent && current && current.cursor === record.data.planCursor
      ? [{
        kind: 'plan' as const, id: parent.id,
        data: { ...parent.data, cursor: current.cursor + 1, scheduledDate: moveDate(current.scheduledDate, 1) },
      }] : []),
  ])
  selectedId.value = record.id
  window.scrollTo({ top: 0 })
}

async function logPast(set: ActualSet, name: string) {
  await change(async () => {
    const id = newId()
    await client.save('workout', id, {
      date: set.date,
      title: '补记训练',
      status: 'complete',
      exercises: [{ id: newId(), name, actualSets: [set] }],
    } satisfies Workout)
    manual.value = false
    showWorkout(id)
  })
}
</script>

<template>
  <WorkoutSession v-if="selected" :key="selected.id" :today="today" :now="now" :workout="selected.data"
    :save="saveWorkout" :finish="finishWorkout" @back="showOverview" @review="emit('coach', 'review', selected.id)" />

  <div v-else class="page">
    <div class="page-heading">
      <p class="page-date">{{ displayDate(today, true) }}</p>
      <h1>今日训练</h1>
    </div>

    <section class="hero training-hero" aria-label="今日安排">
      <template v-if="due && position?.day">
        <div class="section-head">
          <span class="badge on-dark">{{ position.scheduledDate < today ? '最早待完成' : '今日待练' }}</span>
          <span v-if="position.scheduledDate < today" class="hero-date">原定 {{ displayDate(position.scheduledDate, true) }}</span>
        </div>
        <div class="hero-title">
          <h2>{{ position.day.title }}</h2>
          <p class="muted">{{ plan?.data.name }} · {{ position.day.exercises.length }} 个动作</p>
        </div>
        <div class="actions training-hero-actions">
          <button type="button" class="button primary" :disabled="busy" @click="beginPlanned">
            {{ busy ? '正在保存…' : positionWorkout ? '继续训练' : '开始训练' }}
          </button>
          <button type="button" class="button secondary" :disabled="busy" @click="postpone">请假，明天练</button>
        </div>
      </template>
      <template v-else-if="position?.day">
        <span class="badge on-dark">{{ position.day.type === 'rest' && position.scheduledDate === today ? '计划休息' : '下一次安排' }}</span>
        <div class="hero-title">
          <h2>{{ position.day.title }}</h2>
          <p class="muted">{{ displayDate(position.scheduledDate, true) }} · {{ plan?.data.name }}</p>
        </div>
        <div class="actions training-hero-actions">
          <button type="button" class="button primary" @click="emit('plans')">查看训练计划</button>
        </div>
      </template>
      <template v-else>
        <div class="hero-title">
          <h2>{{ plan ? '本轮计划已完成' : '安排你的训练' }}</h2>
          <p class="muted">{{ plan ? '可以制定下一轮计划，或继续记录自由训练。' : '创建计划，导入练友的安排，或请教练帮你制定。' }}</p>
        </div>
        <div class="actions training-hero-actions">
          <button type="button" class="button primary" :disabled="busy" @click="startFree">
            {{ freeWorkout ? '继续自由训练' : '开始自由训练' }}
          </button>
          <button type="button" class="button secondary" @click="emit('plans')">{{ plan ? '查看训练计划' : '新建或导入计划' }}</button>
        </div>
      </template>
    </section>

    <p v-if="message" class="success-text" role="status">{{ message }}</p>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>

    <WeekActivity :today="today" :workouts="workouts" @workout="showWorkout" />

    <section v-if="due && position?.day?.exercises.length" class="card">
      <h2>待练动作</h2>
      <ul class="divider-list">
        <li v-for="exercise in position.day.exercises" :key="exercise.id" class="stack-tight">
          <h3>{{ exercise.name }}</h3>
          <p class="section-subtitle">
            {{ exercise.sets }} 组 · {{ exercise.repsMin }}–{{ exercise.repsMax }} 次 · {{ exercise.weightKg }} kg ·
            间歇 {{ formatDuration(exercise.restSeconds) }}
          </p>
        </li>
      </ul>
    </section>

    <section v-if="others.length" class="card">
      <h2>未结束的训练</h2>
      <ul class="divider-list">
        <li v-for="entry in others" :key="entry.id" class="section-head">
          <span>{{ entry.data.title }} · {{ displayDate(entry.data.date) }}</span>
          <button type="button" class="button secondary" :disabled="busy" @click="resume(entry.id, entry.data)">继续</button>
        </li>
      </ul>
    </section>

    <section class="card">
      <h2>{{ position?.day ? '自由训练' : '补记与计划' }}</h2>
      <div class="actions">
        <button v-if="position?.day" type="button" class="button solid" :disabled="busy" @click="startFree">
          {{ freeWorkout ? '继续自由训练' : '开始自由训练' }}
        </button>
        <button type="button" class="button secondary" @click="manual = !manual">补记训练</button>
        <button v-if="!position?.day" type="button" class="button ghost" @click="emit('coach', 'plan')">找教练制定计划</button>
      </div>
      <ManualSetForm v-if="manual" :date="today" :max-date="today" :busy="busy" new-exercise
        @save="logPast" @cancel="manual = false" />
    </section>

    <section v-if="previewDays.length" class="card">
      <div class="section-head">
        <h2>接下来的安排</h2>
        <button type="button" class="button ghost" @click="emit('plans')">管理计划</button>
      </div>
      <ol class="divider-list">
        <li v-for="day in previewDays" :key="day.cursor" class="schedule-row">
          <time :datetime="day.date">{{ displayDate(day.date, true) }}</time>
          <strong>{{ day.title }}</strong>
          <span class="badge">{{ day.type === 'train' ? '训练' : '休息' }}</span>
        </li>
      </ol>
    </section>
  </div>
</template>

<style scoped>
.training-hero { min-height: 200px; align-content: center; isolation: isolate; overflow: hidden; background: var(--forest); }
.training-hero::before, .training-hero::after { content: ''; position: absolute; inset: 0; z-index: -1; }
.training-hero::before {
  background: url('/images/training-studio.webp') no-repeat right center / auto 100%;
}
.training-hero::after {
  background: linear-gradient(90deg, #0b2018 0%, #0b2018f7 34%, #0b2018b3 58%, #0b20183b 100%);
}
.training-hero .hero-title { max-width: min(78%, 370px); }
.training-hero .hero-title .muted { font-size: .87rem; line-height: 1.5; }
.training-hero-actions { align-items: center; }
.hero-date { color: #d1e1d2; font-size: .8rem; }
.schedule-row { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1.2fr) auto; align-items: center; gap: 8px; font-size: .87rem; }
.schedule-row time { color: var(--muted); }
</style>
