<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { client } from './core/client'
import { notifications } from './core/notifications'
import AccountView from './features/account/AccountView.vue'
import LoginView from './features/account/LoginView.vue'
import type { CoachIntent } from './features/coach/coachTask'
import CoachView from './features/coach/CoachView.vue'
import MealsView from './features/meals/MealsView.vue'
import PlansView from './features/plans/PlansView.vue'
import { activePlan } from './features/plans/planRecords'
import { displayDate, localDate, moveDate } from './features/records/localDate'
import { profileId, type Profile, type Workout } from './features/records/types'
import { errorMessage } from './features/records/validation'
import TrainingView from './features/training/TrainingView.vue'
import { restReminder, schedulePosition } from './features/training/workout'
import { isLocalService } from './ui/serviceMode'

type Tab = 'training' | 'meals' | 'coach' | 'account'
type Page = Tab | 'plans'
const location = ref<Page>('training')
const coachRequest = ref<{ intent: CoachIntent; workoutId?: string; count: number }>()
const workoutRequest = ref<{ id?: string; count: number }>()
const time = ref(Date.now())
const initializeError = ref('')
const session = computed(() => client.state.session)
const localService = computed(() => isLocalService(session.value?.userId))
const today = computed(() => localDate(new Date(time.value)))
const selectedTab = computed(() => location.value === 'plans' ? 'training' : location.value)
const profile = computed(() => client.get<Profile>('profile', profileId)?.data)
const workouts = computed(() => client.list<Workout>('workout'))
const plan = computed(activePlan)

const tabs: { id: Tab; label: string; icon: string }[] = [
  { id: 'training', label: '训练', icon: 'training' },
  { id: 'meals', label: '餐食', icon: 'meals' },
  { id: 'coach', label: '教练', icon: 'coach' },
  { id: 'account', label: '我的', icon: 'account' },
]

const syncStatus = computed(() => {
  if (!client.state.online) return '离线'
  if (client.state.syncing) return '同步中'
  if (client.state.conflicts.length) return '同步冲突'
  if (client.state.syncError) return '待同步'
  if (client.state.pending) return '待同步'
  return '已同步'
})

const daily = computed(() => {
  if (!session.value || !plan.value) return null
  const { id, data } = plan.value
  const position = schedulePosition(id, data, workouts.value, today.value)
  let { cursor, scheduledDate } = position
  while (data.days[cursor]?.type === 'rest') {
    cursor += 1
    scheduledDate = moveDate(scheduledDate, 1)
  }
  if (!data.days[cursor]) return null
  const choseTrainingToday = workouts.value.some(({ data: workout }) => workout.planId && workout.lastActionDate === today.value)
  if (choseTrainingToday && scheduledDate <= today.value) {
    scheduledDate = moveDate(today.value, 1)
  }
  return {
    workoutKey: `${id}:${cursor}`,
    scheduledDate,
    time: profile.value?.reminderTime ?? '19:00',
  }
})

const rest = computed(() => {
  if (!session.value) return null
  const resting = workouts.value
    .filter(({ data }) => data.status === 'inProgress' && data.rest && !data.pausedUntil)
    .sort((a, b) => (b.data.rest?.startedAt ?? '').localeCompare(a.data.rest?.startedAt ?? ''))[0]
  return resting ? restReminder(resting.id, resting.data) : null
})

function go(page: Page) {
  if (location.value === page) return
  location.value = page
  window.scrollTo({ top: 0 })
}

function openCoach(intent: CoachIntent, workoutId?: string) {
  coachRequest.value = { intent, workoutId, count: (coachRequest.value?.count ?? 0) + 1 }
  go('coach')
}

function openWorkout(id?: string) {
  workoutRequest.value = { id, count: (workoutRequest.value?.count ?? 0) + 1 }
  go('training')
}

async function openAccountSection(id: string) {
  go('account')
  await nextTick()
  document.getElementById(id)?.scrollIntoView({ block: 'start' })
}

async function initialize() {
  initializeError.value = ''
  try {
    await client.initialize()
  } catch (error) {
    initializeError.value = errorMessage(error)
  }
}

function updateClock() {
  time.value = Date.now()
}

let clock: ReturnType<typeof setInterval> | undefined

onMounted(() => {
  void initialize()
  clock = setInterval(updateClock, 1000)
  document.addEventListener('visibilitychange', updateClock)
  window.addEventListener('focus', updateClock)
})

onUnmounted(() => {
  if (clock !== undefined) clearInterval(clock)
  document.removeEventListener('visibilitychange', updateClock)
  window.removeEventListener('focus', updateClock)
})

watch(() => session.value?.userId, () => {
  location.value = 'training'
  workoutRequest.value = undefined
  coachRequest.value = undefined
})

watch([rest, () => notifications.state.permission], ([reminder]) => {
  void notifications.setRest(reminder).catch(() => undefined)
}, { immediate: true })

watch([daily, () => notifications.state.permission], ([reminder]) => {
  void notifications.setDaily(reminder).catch(() => undefined)
}, { immediate: true })

watch([() => notifications.state.action, () => session.value?.userId], ([action, user]) => {
  if (!action || !user) return
  if (action.kind === 'rest') openWorkout(action.key)
  else openWorkout()
  notifications.consumeAction()
}, { immediate: true })
</script>

<template>
  <div v-if="!client.state.ready || initializeError" class="loading-screen">
    <h1>训练搭档</h1>
    <p v-if="initializeError" class="error-text" role="alert">{{ initializeError }}</p>
    <p v-else role="status">正在载入训练记录…</p>
    <button v-if="initializeError" class="button primary" type="button" @click="initialize">重试</button>
  </div>

  <LoginView v-else-if="!session" />

  <div v-else :key="session.userId" class="app-shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>
        <span>训练搭档</span>
      </div>
      <div class="header-state">
        <span v-if="localService" class="badge on-dark">测试短信</span>
        <button type="button" class="sync-status" aria-label="查看同步状态" @click="openAccountSection('device-sync')">
          <span class="status-dot" :class="{ 'status-offline': syncStatus !== '已同步' }" aria-hidden="true"></span>
          {{ syncStatus }}
        </button>
      </div>
    </header>

    <main id="main-content" class="app-content">
      <TrainingView v-show="location === 'training'" :today="today" :now="time" :request="workoutRequest"
        @plans="go('plans')" @coach="openCoach" />
      <PlansView v-if="location === 'plans'" :today="today" @back="go('training')" />
      <MealsView v-show="location === 'meals'" :today="today" @coach="openCoach('nutrition')" @wallet="openAccountSection('ai-wallet')" />
      <CoachView v-show="location === 'coach'" :visible="location === 'coach'" :today="today" :request="coachRequest"
        @wallet="openAccountSection('ai-wallet')" />
      <AccountView v-show="location === 'account'" :today="today" @plans="go('plans')" @workout="openWorkout"
        @coach="openCoach('nutrition')" />
    </main>

    <nav class="bottom-nav" aria-label="主导航">
      <button v-for="tab in tabs" :key="tab.id" type="button" class="nav-tab"
        :class="{ 'nav-current': selectedTab === tab.id }"
        :aria-current="selectedTab === tab.id ? 'page' : undefined" @click="go(tab.id)">
        <span class="nav-icon" :class="'icon-' + tab.icon" aria-hidden="true"><i></i><b></b></span>
        <span>{{ tab.label }}</span>
      </button>
    </nav>
  </div>
</template>
