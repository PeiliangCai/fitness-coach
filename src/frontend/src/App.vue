<script setup lang="ts">
import { App as NativeApp } from '@capacitor/app'
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import { computed, nextTick, onErrorCaptured, onMounted, onUnmounted, ref, watch } from 'vue'
import { bundledApiBaseUrl } from './core/api-configuration'
import { client } from './core/client'
import { notifications } from './core/notifications'
import AccountView from './features/account/AccountView.vue'
import LoginView from './features/account/LoginView.vue'
import UpdatePanel from './features/account/UpdatePanel.vue'
import { pageRestartHeading } from './features/account/pageRestart'
import { useUpdatePrompt } from './features/account/useUpdatePrompt'
import type { CoachIntent } from './features/coach/coachTask'
import CoachView from './features/coach/CoachView.vue'
import { feedbackAvailable } from './features/feedback/feedbackPresentation'
import ManualFeedback from './features/feedback/ManualFeedback.vue'
import MealsView from './features/meals/MealsView.vue'
import PlansView from './features/plans/PlansView.vue'
import { activePlans } from './features/plans/planRecords'
import { nextPlanReminder } from './features/plans/planSchedule'
import BrandQuote from './features/quotes/BrandQuote.vue'
import { xiaotaTranscript, xiaotaVoice } from './features/quotes/xiaotaVoice'
import { localDate } from './features/records/localDate'
import { profileId, type Profile, type Workout } from './features/records/types'
import { errorMessage } from './features/records/validation'
import RunningView from './features/running/RunningView.vue'
import TrainingView from './features/training/TrainingView.vue'
import { useWorkoutOverlay } from './features/training/useWorkoutOverlay'
import { currentTraining, restReminder, trainingRecoveryWindow, uniquePlannedWorkouts } from './features/training/workout'
import { pageThemeReadyEvent } from './launch/start'
import { sameRest } from './platform/rest-alert'
import { appUpdates, provideUpdateGuards, type UpdateBlock, type UpdateOffer } from './platform/updates'
import { nativeWorkoutOverlay } from './platform/workout-overlay'
import { resetCacheKey, workoutResumeKey } from './storage/training-meal-cache'
import AppBrand from './ui/AppBrand.vue'
import AppIcon from './ui/AppIcon.vue'
import BottomSheet from './ui/BottomSheet.vue'
import { isLocalService } from './ui/serviceMode'
import { observeSoftKeyboard } from './ui/softKeyboard'
import { deviceSyncStatus } from './ui/syncStatus'

type Tab = 'training' | 'running' | 'meals' | 'coach' | 'account'
type Page = Tab | 'plans'
type CoachReply = { accountId: string; messageId: string }
const location = ref<Page>('training')
const runPending = ref(false)
const openPlansAtScreenshot = ref(false)
const coachRequest = ref<{ intent: CoachIntent; workoutId?: string; count: number }>()
const replyTargetId = ref<string>()
const pendingReply = ref<CoachReply>()
const replyNoticeFocused = ref(false)
const foreground = ref(document.visibilityState === 'visible')
const dialogOpen = ref(false)
const handledReplies = new Set<string>()
const workoutRequest = ref<{ id?: string; count: number }>()
const time = ref(Date.now())
const initializeError = ref('')
const updateTrial = appUpdates.supported ? new URLSearchParams(window.location.search).get('fitnessUpdateTrial') : null
const loginView = ref<InstanceType<typeof LoginView>>()
const trainingView = ref<InstanceType<typeof TrainingView>>()
const accountView = ref<InstanceType<typeof AccountView>>()
const mainContent = ref<HTMLElement>()
const topbar = ref<HTMLElement>()
const feedbackAnchor = ref<HTMLElement>()
const session = computed(() => client.state.session)
const localService = computed(() => isLocalService(session.value?.userId))
const today = computed(() => localDate(new Date(time.value)))
const selectedTab = computed(() => location.value === 'plans' ? 'training' : location.value)
const profile = computed(() => client.get<Profile>('profile', profileId)?.data)
const workouts = computed(() => uniquePlannedWorkouts(client.list<Workout>('workout')))
const selectedTrainingId = computed(() => location.value === 'training' ? trainingView.value?.selectedWorkoutId : undefined)
const activeTraining = computed(() => currentTraining(workouts.value, Math.max(time.value, Date.now()), selectedTrainingId.value))
const trainingActivity = computed(() => activeTraining.value?.activity)
const workoutOverlay = useWorkoutOverlay({
  host: nativeWorkoutOverlay,
  ready: () => client.state.ready && !initializeError.value,
  ownerScope: () => session.value ? client.storageKey(session.value.userId) : undefined,
  preference: () => client.state.trainingPreferences.overlay,
  async savePreference(scope, enabled, fromIntro) {
    const user = session.value?.userId
    if (!user || client.storageKey(user) !== scope) throw new Error('当前登录账号已变更。')
    await client.setTrainingPreference(user, 'overlay', enabled, fromIntro)
  },
  workouts: () => workouts.value,
  isWorkoutOpen: (id) => selectedTrainingId.value === id,
  openWorkout,
})
const getViewUpdateBlock = provideUpdateGuards()
const updateBlock = computed<UpdateBlock | undefined>(() => getViewUpdateBlock() ?? (client.state.writing ? 'busy' : undefined))
const {
  startupPending: updateStartupPending, locked: lockForUpdate, status: updateStatus, mode: updatePanel,
  centered: updateCentered, title: updateTitle, returnFocus: updateReturnFocus, finishStartup: finishUpdateStartup,
  openManually: openUpdates, close: closeUpdates,
  restart: { showing: updateRestart, waitReason: updateRestartWait },
} = useUpdatePrompt(updateBlock, trainingActivity, rememberTrainingForUpdate)
const feedbackApi = bundledApiBaseUrl()
const feedbackEnabled = computed(() => feedbackAvailable(import.meta.env.DEV,
  import.meta.env.VITE_FEEDBACK_ENABLED, updateStatus.value?.enabled === true, feedbackApi))
watch(feedbackEnabled, client.setFeedbackEnabled, { immediate: true, flush: 'sync' })
watch([feedbackEnabled, topbar], ([enabled, header], _previous, cleanup) => {
  if (!enabled || !header) return
  const root = document.documentElement
  const measure = () => root.style.setProperty('--feedback-topbar-height', Math.ceil(header.getBoundingClientRect().height) + 'px')
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
  measure()
  observer?.observe(header)
  cleanup(() => {
    observer?.disconnect()
    root.style.removeProperty('--feedback-topbar-height')
  })
}, { flush: 'post' })
const replyNotice = computed(() => foreground.value && location.value !== 'coach' && !dialogOpen.value
  && !updatePanel.value && !lockForUpdate.value ? pendingReply.value : undefined)
let startupRenderFailed = false

onErrorCaptured(() => {
  if (updateStartupPending.value) startupRenderFailed = true
})

const tabs: { id: Tab; label: string }[] = [
  { id: 'training', label: '训练' },
  { id: 'running', label: '跑步' },
  { id: 'meals', label: '餐食' },
  { id: 'coach', label: '教练' },
  { id: 'account', label: '我的' },
]

const syncStatus = computed(() => deviceSyncStatus(client.state))
const trainingAlert = computed(() => notifications.state.activeAlert?.kind !== 'preview' ? notifications.state.activeAlert : null)

function stopTrainingAlert() {
  const alert = trainingAlert.value
  if (alert) void notifications.stopTrainingAlert(alert.id).catch(() => undefined)
}

const daily = computed(() => {
  if (!session.value || !notifications.state.dailyEnabled) return null
  const next = nextPlanReminder(activePlans(), workouts.value, today.value)
  return next ? { ...next, time: profile.value?.reminderTime ?? '19:00' } : null
})

const rest = computed(() => {
  const target = notifications.state.restTarget
  if (!session.value || !target) return null
  const workout = client.get<Workout>('workout', target.workoutId)?.data
  return workout && sameRest(restReminder(target.workoutId, workout), target) ? target : null
})

function go(page: Page) {
  if (location.value === page) return
  location.value = page
  if (page === 'coach') dismissReplyNotice()
  else replyTargetId.value = undefined
  window.scrollTo({ top: 0 })
}

function focusMain() {
  mainContent.value?.focus()
}

async function selectTab(tab: Tab) {
  if (tab === 'training') {
    openWorkout()
    return
  }
  if (location.value === tab) return
  go(tab)
  await nextTick()
  mainContent.value?.focus({ preventScroll: true })
}

function openCoach(intent: CoachIntent, workoutId?: string) {
  coachRequest.value = { intent, workoutId, count: (coachRequest.value?.count ?? 0) + 1 }
  go('coach')
}

function openPlans(screenshot = false) {
  openPlansAtScreenshot.value = screenshot
  go('plans')
}

function announceReply(reply: CoachReply) {
  if (reply.accountId !== session.value?.userId || handledReplies.has(reply.messageId)) return
  handledReplies.add(reply.messageId)
  if (location.value !== 'coach') pendingReply.value = reply
}

function dismissReplyNotice() {
  pendingReply.value = undefined
  replyNoticeFocused.value = false
}

function leaveReplyNotice(event: FocusEvent) {
  const target = event.currentTarget as HTMLElement
  if (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget)) replyNoticeFocused.value = false
}

function openCoachReply() {
  if (!replyNotice.value) return
  replyTargetId.value = replyNotice.value.messageId
  go('coach')
}

watch([replyNotice, replyNoticeFocused], ([reply, focused], [previous], onCleanup) => {
  if (!reply) {
    if (previous && pendingReply.value === previous) dismissReplyNotice()
    return
  }
  if (focused) return
  const timeout = setTimeout(dismissReplyNotice, 4800)
  onCleanup(() => clearTimeout(timeout))
}, { flush: 'post' })

function openWorkout(id?: string) {
  workoutRequest.value = { id, count: (workoutRequest.value?.count ?? 0) + 1 }
  go('training')
}

function updateWorkoutKey() {
  const userId = session.value?.userId
  return userId ? client.storageKey(resetCacheKey(workoutResumeKey(userId), client.state.resetGeneration)) : undefined
}

function rememberTrainingForUpdate(release: UpdateOffer) {
  const id = activeTraining.value?.id ?? selectedTrainingId.value
  const workout = id ? client.get<Workout>('workout', id)?.data : undefined
  const key = updateWorkoutKey()
  if (!key || !id || workout?.status !== 'inProgress' || workout.pausedUntil || release.version === undefined) return
  const marker = JSON.stringify({ id, kind: release.kind, version: release.version, requestedAt: Date.now() })
  try { localStorage.setItem(key, marker) } catch { return }
  return () => {
    try { if (localStorage.getItem(key) === marker) localStorage.removeItem(key) } catch { /* The workout itself is stored in IndexedDB. */ }
  }
}

function restoreTrainingAfterUpdate() {
  const key = updateWorkoutKey()
  const status = updateStatus.value
  if (!key || !status) return
  try {
    const marker = JSON.parse(localStorage.getItem(key) ?? 'null') as {
      id?: string; kind?: 'web' | 'native'; version?: number; requestedAt?: number
    } | null
    if (!marker?.id || !marker.version || (marker.kind !== 'native' && marker.kind !== 'web')) return
    const version = marker.kind === 'native' ? status.nativeVersion : status.webVersion
    if (version !== marker.version) return
    localStorage.removeItem(key)
    const elapsed = Date.now() - (marker.requestedAt ?? 0)
    if (elapsed < 0 || elapsed > trainingRecoveryWindow) return
    const workout = client.get<Workout>('workout', marker.id)?.data
    if (workout?.status === 'inProgress' && !workout.pausedUntil) openWorkout(marker.id)
  } catch { /* The account's current workout can still be recovered from its records. */ }
}

async function openAccountSection(id: 'device-sync' | 'ai-wallet' | 'measurement', opener: EventTarget | null = document.activeElement) {
  const trigger = opener instanceof HTMLElement && opener !== document.body ? opener : undefined
  go('account')
  await nextTick()
  accountView.value?.openSection(id, trigger)
}

async function initialize() {
  initializeError.value = ''
  startupRenderFailed = false
  try {
    await client.initialize()
  } catch (error) {
    initializeError.value = errorMessage(error)
  }
  if (!updateStartupPending.value) return

  await nextTick()
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  if (updateTrial !== null) {
    const page = (session.value ? trainingView.value : loginView.value)?.$el
    if (initializeError.value || startupRenderFailed || !(page instanceof HTMLElement) || !page.isConnected || !page.querySelector('h1')) return
  }

  await finishUpdateStartup(updateTrial ?? undefined)
  restoreTrainingAfterUpdate()
}

function updateClock() {
  time.value = Date.now()
}

function updateVisibility() {
  foreground.value = document.visibilityState === 'visible'
  if (!notifications.native) notifications.setForeground(foreground.value)
  if (foreground.value) void workoutOverlay.refresh()
  updateClock()
}

let clock: ReturnType<typeof setInterval> | undefined
let dialogObserver: MutationObserver | undefined
let stopObservingKeyboard: (() => void) | undefined
let systemAppearance: MediaQueryList | undefined
let systemBarsReady = false
let overlayForegroundListener: PluginListenerHandle | undefined
let disposed = false

function updateSystemBars() {
  if (!systemBarsReady || !systemAppearance) return
  const theme = systemAppearance.matches ? SystemBarsStyle.Dark : SystemBarsStyle.Light
  void SystemBars.setStyle({ style: theme }).catch(() => undefined)
}

function showPageSystemBars() {
  systemBarsReady = true
  updateSystemBars()
}

onMounted(() => {
  stopObservingKeyboard = observeSoftKeyboard()
  void workoutOverlay.start()
  updateVisibility()
  void initialize()
  clock = setInterval(updateClock, 1000)
  document.addEventListener('visibilitychange', updateVisibility)
  window.addEventListener('focus', updateClock)
  dialogObserver = new MutationObserver(() => { dialogOpen.value = Boolean(document.querySelector('dialog[open]')) })
  dialogObserver.observe(document.body, { subtree: true, attributeFilter: ['open'] })
  if (nativeWorkoutOverlay) {
    void NativeApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void workoutOverlay.refresh()
    }).then((listener) => {
      if (disposed) return listener.remove()
      overlayForegroundListener = listener
    }).catch(() => undefined)
  }
  if (Capacitor.isNativePlatform()) {
    systemAppearance = window.matchMedia('(prefers-color-scheme: dark)')
    systemAppearance.addEventListener('change', updateSystemBars)
    window.addEventListener(pageThemeReadyEvent, showPageSystemBars, { once: true })
  }
})

onUnmounted(() => {
  disposed = true
  workoutOverlay.stop()
  void overlayForegroundListener?.remove().catch(() => undefined)
  if (clock !== undefined) clearInterval(clock)
  dialogObserver?.disconnect()
  stopObservingKeyboard?.()
  document.removeEventListener('visibilitychange', updateVisibility)
  window.removeEventListener('focus', updateClock)
  systemAppearance?.removeEventListener('change', updateSystemBars)
  window.removeEventListener(pageThemeReadyEvent, showPageSystemBars)
})

watch(() => session.value?.userId, () => {
  location.value = 'training'
  runPending.value = false
  workoutRequest.value = undefined
  coachRequest.value = undefined
  replyTargetId.value = undefined
  dismissReplyNotice()
  handledReplies.clear()
  window.scrollTo({ top: 0 })
})

watch(() => client.state.resetGeneration, () => {
  workoutRequest.value = undefined
  coachRequest.value = undefined
  replyTargetId.value = undefined
  dismissReplyNotice()
})

watch([rest, () => notifications.state.restTarget, () => session.value?.userId], ([reminder, target, user]) => {
  if (target && user) void notifications.confirmRest(client.storageKey(user), reminder)
}, { immediate: true })

watch([daily, () => session.value?.userId], ([reminder, user]) => {
  if (user) void notifications.setDaily(reminder)
}, { immediate: true })

watch([() => notifications.state.action, () => session.value?.userId], ([action, user]) => {
  if (!action || !user) return
  if (action.kind === 'rest') {
    if (action.trainingAlert ? client.get<Workout>('workout', action.key)
      : rest.value?.workoutId === action.key && action.stamp === `${rest.value.workoutId}|${rest.value.dueAt}`) openWorkout(action.key)
  }
  else if (action.kind === 'set') {
    if (client.get<Workout>('workout', action.key)) openWorkout(action.key)
  }
  else openWorkout()
  notifications.consumeAction()
}, { immediate: true })
</script>

<template>
  <main v-if="!client.state.ready || initializeError" class="loading-screen" :inert="lockForUpdate && !updateStartupPending">
    <AppBrand />
    <p v-if="initializeError" class="error-text" role="alert">{{ initializeError }}</p>
    <p v-else role="status">正在载入训练记录…</p>
    <button v-if="initializeError" class="button primary" type="button" @click="initialize">重试</button>
  </main>

  <LoginView v-else-if="!session" ref="loginView" :inert="lockForUpdate"
    :quote-active="foreground && !lockForUpdate" @updates="openUpdates" />

  <div v-else :key="session.userId" class="app-shell" :inert="lockForUpdate">
    <a class="skip-link" href="#main-content" @click.prevent="focusMain">跳转到内容</a>
    <header ref="topbar" class="topbar" :class="{ 'topbar-feedback': feedbackEnabled }">
      <BrandQuote v-if="xiaotaVoice" :source="xiaotaVoice" :transcript="xiaotaTranscript"
        :page="location" :active="foreground && !lockForUpdate" />
      <AppBrand v-else />
      <div class="header-state">
        <span v-if="localService" class="service-mode">测试短信</span>
        <button type="button" class="sync-status" :class="'sync-' + syncStatus.state"
          :aria-label="syncStatus.label + '，查看同步状态'" @click="openAccountSection('device-sync', $event.currentTarget)">
          <span class="sync-label"><AppIcon :name="syncStatus.icon" />{{ syncStatus.label }}</span>
        </button>
        <div v-if="feedbackEnabled" ref="feedbackAnchor" class="feedback-anchor"></div>
        <p class="sr-only" role="status">{{ syncStatus.label }}</p>
      </div>
    </header>

    <main id="main-content" ref="mainContent" class="app-content" tabindex="-1">
      <TrainingView v-show="location === 'training'" :key="'training-' + client.state.resetGeneration" ref="trainingView"
        :visible="location === 'training'" :tab-active="selectedTab === 'training'"
        :today="today" :now="time" :request="workoutRequest" :overlay="workoutOverlay"
        @plans="openPlans()" @coach="openCoach" />
      <PlansView v-if="location === 'plans'" :key="'plans-' + client.state.resetGeneration" :today="today"
        :screenshot="openPlansAtScreenshot" @back="openWorkout()" />
      <RunningView v-show="location === 'running'" :key="'run-' + session.userId + client.state.resetGeneration" :today="today"
        :visible="location === 'running'" :foreground="foreground" @active="runPending = $event" />
      <MealsView v-show="location === 'meals'" :key="'meals-' + client.state.resetGeneration" :visible="location === 'meals'" :today="today"
        @coach="openCoach('nutrition')" @wallet="openAccountSection('ai-wallet')" />
      <CoachView v-show="location === 'coach'" :key="'coach-' + client.state.resetGeneration" :visible="location === 'coach'" :today="today" :request="coachRequest"
        :reply-target-id="replyTargetId" @reply-ready="announceReply" @wallet="openAccountSection('ai-wallet')"
        @measurements="openAccountSection('measurement')" @screenshot-import="openPlans(true)" />
      <AccountView v-show="location === 'account'" ref="accountView" :visible="location === 'account'" :today="today" :overlay="workoutOverlay"
        @plans="openPlans()" @workout="openWorkout"
        @coach="openCoach('nutrition')" @updates="openUpdates" />
    </main>

    <p class="sr-only" role="status">{{ replyNotice ? '教练已回复' : '' }}</p>
    <aside v-if="replyNotice" class="coach-reply-notice" aria-label="教练回复提示"
      @focusin="replyNoticeFocused = true" @focusout="leaveReplyNotice">
      <AppIcon name="coach" class="reply-notice-icon" />
      <p>教练已回复</p>
      <div class="reply-notice-actions">
        <button type="button" class="button ghost" @click="openCoachReply">查看回复</button>
        <button type="button" class="button ghost reply-notice-close" aria-label="关闭教练回复提示" @click="dismissReplyNotice">
          <AppIcon name="close" />
        </button>
      </div>
    </aside>

    <aside v-if="trainingAlert" class="training-alert-notice" aria-label="训练计时提醒">
      <p role="status">{{ trainingAlert.kind === 'set' ? '本组完成' : '休息结束' }}</p>
      <button type="button" class="button primary" @click="stopTrainingAlert">停止提醒</button>
    </aside>

    <nav class="bottom-nav" aria-label="主导航">
      <button v-for="tab in tabs" :key="tab.id" type="button" class="nav-tab"
        :class="{ 'nav-current': selectedTab === tab.id }"
        :aria-current="selectedTab === tab.id ? 'page' : undefined" @click="selectTab(tab.id)">
        <span class="nav-icon" :class="{ 'run-pending': runPending && tab.id === 'running' && selectedTab !== tab.id }"><AppIcon :name="tab.id" /></span>
        <span>{{ tab.label }}</span>
      </button>
    </nav>
  </div>

  <ManualFeedback v-if="feedbackEnabled && client.state.ready && !initializeError"
    :anchor="feedbackAnchor" :page="session ? location : 'login'" :content="mainContent"
    :locked="lockForUpdate" :version="updateStatus" />

  <BottomSheet :open="Boolean(updatePanel)" :centered="updateCentered" :title="updateTitle" heading-id="updates-heading"
    :return-focus="updateReturnFocus" @close="closeUpdates()">
    <UpdatePanel v-if="updatePanel" :show-licenses="updatePanel === 'manual'" :restart-wait="updateRestartWait"
      @later="closeUpdates(true)" />
  </BottomSheet>

  <BottomSheet :open="updateRestart" :title="pageRestartHeading" heading-id="page-restart-heading" status="应用即将重新打开。" />
</template>

<style scoped>
.topbar-feedback {
  position: sticky;
  z-index: 3;
  inset-block-start: 0;
  background: var(--page);
}
.feedback-anchor {
  --accent-dark: var(--teal);
  --accent-soft: var(--teal-soft);
  display: grid;
  place-items: center;
  min-inline-size: max(48px, calc(3.875rem + 2px));
  min-block-size: 48px;
}
.coach-reply-notice, .training-alert-notice {
  position: fixed;
  z-index: 4;
  inset-inline: max(var(--space-8), var(--safe-left)) max(var(--space-8), var(--safe-right));
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-8);
  max-inline-size: min(100%, 24rem);
  margin-inline: auto;
  padding: var(--space-4) var(--space-12);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius);
  background: var(--white);
  box-shadow: var(--shadow);
}
.coach-reply-notice { inset-block-start: calc(var(--safe-top) + var(--space-8)); }
.training-alert-notice { inset-block-end: calc(var(--navigation-clearance) + var(--space-8)); }
.reply-notice-icon { color: var(--teal); }
.coach-reply-notice p, .training-alert-notice p { flex: 1 1 auto; font-weight: 750; overflow-wrap: anywhere; }
.reply-notice-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; margin-inline-start: auto; }
.reply-notice-actions .button { padding-inline: var(--space-8); }
.reply-notice-actions .reply-notice-close { padding-inline: 0; }
</style>
