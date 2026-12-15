<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { client } from '../../core/client'
import { notifications } from '../../core/notifications'
import { appUpdates, nativeUpdateOffer, useUpdateGuard, webUpdateOffer } from '../../platform/updates'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { deviceSyncStatus } from '../../ui/syncStatus'
import CloudAiConsent from '../coach/CloudAiConsent.vue'
import { displayDate } from '../records/localDate'
import {
  availableMeasurementId, chronologicalMeasurements, latestWeight, positiveMeasurement, recentWeightTrend, validMeasurementDate,
  type MeasurementRecord,
} from '../records/measurements'
import { profileId, type Measurement, type Profile, type Workout } from '../records/types'
import { asNumber, errorMessage } from '../records/validation'
import { trainingSettingsId } from '../training/trainingSettings'
import type { WorkoutOverlayControl } from '../training/useWorkoutOverlay'
import { performedSets, uniquePlannedWorkouts, workoutRecordCount } from '../training/workout'
import BodyRecordsPanel from './BodyRecordsPanel.vue'
import { waitForConnectionRetry } from './connectionRetry'
import TrainingReminderSettings from './TrainingReminderSettings.vue'
import WalletPanel from './WalletPanel.vue'

const props = defineProps<{ today: string; visible?: boolean; overlay: WorkoutOverlayControl }>()
const emit = defineEmits<{ plans: []; coach: []; workout: [id: string]; updates: [opener: HTMLElement] }>()
const updateStatus = appUpdates.status
const updateOffer = computed(() => nativeUpdateOffer(updateStatus.value) ?? webUpdateOffer(updateStatus.value))
const updateLabel = computed(() => {
  const offer = updateOffer.value
  const update = updateStatus.value
  if (!offer || !update) return
  if (offer.kind === 'web') return offer.staged ? '页面更新已下载' : '页面更新可下载'
  if (update.installState === 'downloading') return '正在下载安装包'
  if (update.apkDownloadSupported && !update.apkDownloaded && update.installState !== 'downloaded') return '应用更新可下载'
  return '应用更新可安装'
})
const profile = computed(() => client.get<Profile>('profile', profileId)?.data)
const displayName = computed(() => profile.value?.nickname?.trim() || '我的账号')
const avatarInitial = computed(() => Array.from(profile.value?.nickname?.trim() ?? '')[0])
const measurements = computed(() => chronologicalMeasurements(client.list<Measurement>('measurement')))
const currentWeight = computed(() => latestWeight(measurements.value, props.today))
const weightTrend = computed(() => recentWeightTrend(measurements.value, props.today))
const latestTrendPoint = computed(() => {
  const points = weightTrend.value?.points
  return points?.[points.length - 1]
})
const history = computed(() => uniquePlannedWorkouts(client.list<Workout>('workout'))
  .filter(({ data }) => performedSets(data) > 0)
  .sort((a, b) => b.data.date.localeCompare(a.data.date) || (b.data.startedAt ?? '').localeCompare(a.data.startedAt ?? '')))
const maskedPhone = computed(() => {
  const phone = client.state.session?.phone
  return phone ? phone.slice(0, 6) + ' **** ' + phone.slice(-4) : ''
})

const panelTitles = {
  account: '账号',
  profile: '编辑资料',
  measurement: '身体记录',
  'measurement-entry': '记录体重',
  history: '训练历史',
  reminder: '训练设置',
  privacy: '云端 AI 与隐私',
  'ai-wallet': 'AI 额度',
  'device-sync': '设备同步',
}
type Panel = keyof typeof panelTitles
type ParentPanel = 'account' | 'measurement'

const panel = ref<Panel>()
const parentPanel = ref<ParentPanel>()
const returnFocus = ref<HTMLElement>()
const sheet = ref<InstanceType<typeof BottomSheet>>()
let innerTriggerId: string | undefined
let parentScrollTop = 0
const nickname = ref('')
const height = ref<number | string>('')
const goal = ref('')
const profileEdited = ref(false)
interface MeasurementFields { date: string; weight: number | string; note: string }
interface MeasurementDraft extends MeasurementFields { id?: string; initial: MeasurementFields }
const measurementDraft = ref<MeasurementDraft>()
const measurementDateInput = ref<HTMLInputElement>()
const measurementDateError = ref('')
const panelTitle = computed(() => {
  if (panel.value === 'measurement-entry' && measurementDraft.value?.id) return '编辑体重'
  return panel.value ? panelTitles[panel.value] : ''
})
const reminderOverride = ref<string>()
const busy = ref(false)
const connectionRetry = ref<AbortController>()
const error = ref('')
const notice = ref('')
const historyDate = ref('')
const filteredHistory = computed(() => history.value.filter(({ data }) => !historyDate.value
  || data.date === historyDate.value || data.exercises.some(({ actualSets }) =>
    actualSets.some(({ date }) => date === historyDate.value))))
const savedReminderTime = computed(() => profile.value?.reminderTime || '19:00')
const reminderTime = computed(() => reminderOverride.value ?? savedReminderTime.value)
const measurementEdited = computed(() => {
  const draft = measurementDraft.value
  return !!draft && (draft.date !== draft.initial.date || draft.weight !== draft.initial.weight || draft.note !== draft.initial.note)
})
useUpdateGuard(() => {
  if (busy.value) return 'busy'
  if (reminderOverride.value !== undefined) return 'draft'
  if (profileEdited.value && (nickname.value.trim() !== (profile.value?.nickname ?? '').trim()
    || height.value !== (profile.value?.heightCm ?? '') || goal.value.trim() !== (profile.value?.goal ?? '').trim())) return 'draft'
  if (measurementEdited.value) return 'draft'
})
const syncStatus = computed(() => {
  const status = deviceSyncStatus(client.state)
  return status.state === 'conflict' ? client.state.conflicts.length + ' 项冲突' : status.label
})
const syncAction = computed(() => {
  if (connectionRetry.value) return '正在检查连接…'
  return client.state.online && client.state.serviceStatus === 'available' ? '现在同步' : '重试连接'
})

watch(panel, (current) => {
  if (current !== 'device-sync') {
    connectionRetry.value?.abort()
    connectionRetry.value = undefined
  }
}, { flush: 'sync' })
onBeforeUnmount(() => connectionRetry.value?.abort())

watch(() => props.visible, (visible) => {
  if (visible === false) resetPanel()
})

const reminderStatus = computed(() => {
  const { restEnabled, dailyEnabled, permission } = notifications.state
  if (!restEnabled && !dailyEnabled) {
    const overlay = props.overlay.state
    if (overlay.enabled && overlay.granted) return overlay.platform === 'ios' ? '实时活动已开启' : '训练小窗已开启'
    if (overlay.enabled && overlay.supported) return '训练显示待授权'
    return '提醒已关闭'
  }
  if (permission === 'granted') return restEnabled && dailyEnabled ? '组间与每日提醒已开启' : restEnabled ? '组间提醒已开启' : '每日提醒已开启'
  if (permission === 'unsupported' || notifications.androidRest && restEnabled) return '应用内休息提醒'
  return '系统提醒未开启'
})

const recordLabels = {
  plan: '训练计划',
  profile: '个人资料',
  measurement: '体测',
  workout: '训练',
  run: '跑步',
  meal: '餐食',
  coach: '教练对话或草案',
}

async function change(action: () => Promise<unknown>, completed?: string) {
  if (busy.value) return false
  error.value = ''
  notice.value = ''
  busy.value = true
  try {
    await action()
    notice.value = completed ?? ''
    return true
  } catch (failure) {
    error.value = errorMessage(failure)
    return false
  } finally {
    busy.value = false
  }
}

async function retryConnection() {
  if (connectionRetry.value || panel.value !== 'device-sync') return
  const request = new AbortController()
  connectionRetry.value = request
  error.value = ''
  notice.value = ''
  try {
    await waitForConnectionRetry(client.retryConnection, request.signal)
  } catch (failure) {
    if (!request.signal.aborted) error.value = errorMessage(failure)
  } finally {
    if (connectionRetry.value === request) connectionRetry.value = undefined
  }
}

function openPanel(next: Panel, event: Event) {
  returnFocus.value = event.currentTarget as HTMLElement
  showPanel(next)
}

function showPanel(next: Panel) {
  error.value = ''
  notice.value = ''
  measurementDateError.value = ''
  if (next === 'profile' && !profileEdited.value) {
    nickname.value = profile.value?.nickname ?? ''
    height.value = profile.value?.heightCm ?? ''
    goal.value = profile.value?.goal ?? ''
  }
  panel.value = next
}

async function openDetails(next: Panel, event: Event) {
  if (busy.value || (panel.value !== 'account' && panel.value !== 'measurement')) return
  parentPanel.value = panel.value
  innerTriggerId = (event.currentTarget as HTMLElement).id
  parentScrollTop = sheet.value?.contentScrollTop() ?? 0
  showPanel(next)
  await nextTick()
  sheet.value?.focusContent()
}

async function backToParent() {
  const parent = parentPanel.value
  if (!parent || busy.value) return
  const triggerId = innerTriggerId
  parentPanel.value = undefined
  innerTriggerId = undefined
  panel.value = parent
  error.value = ''
  await nextTick()
  const target = triggerId ? document.getElementById(triggerId) ?? undefined : undefined
  sheet.value?.focusContent(parentScrollTop, target)
  target?.scrollIntoView({ block: 'nearest' })
}

function openSection(id: 'device-sync' | 'ai-wallet' | 'measurement', trigger?: HTMLElement) {
  const entry = document.getElementById(id === 'device-sync' ? 'account-overview' : id) ?? undefined
  if (trigger?.isConnected && trigger.getClientRects().length) {
    returnFocus.value = trigger
  } else {
    entry?.scrollIntoView({ block: 'nearest' })
    returnFocus.value = entry
  }
  parentPanel.value = undefined
  innerTriggerId = undefined
  showPanel(id)
}

defineExpose({ openSection })

function resetPanel() {
  panel.value = undefined
  parentPanel.value = undefined
  innerTriggerId = undefined
  error.value = ''
  measurementDateError.value = ''
}

function closePanel() {
  if (busy.value) return
  notice.value = ''
  resetPanel()
}

function cancelProfile() {
  profileEdited.value = false
  if (parentPanel.value) void backToParent()
  else closePanel()
}

function openWorkout(id: string) {
  closePanel()
  emit('workout', id)
}

async function saveProfile() {
  const heightCm = asNumber(height.value)
  if (height.value !== '' && (heightCm === undefined || heightCm <= 0)) {
    error.value = '请输入大于 0 的身高。'
    return
  }
  const user = client.state.session?.userId
  if (!user) return
  const saved = await change(() => client.saveMany([{ kind: 'profile', id: profileId, data: {
    ...profile.value,
    nickname: nickname.value.trim(),
    heightCm,
    goal: goal.value.trim(),
  } satisfies Profile }], user), '个人资料已保存。')
  if (saved) {
    profileEdited.value = false
    if (panel.value === 'profile' && parentPanel.value) await backToParent()
    else if (panel.value === 'profile') resetPanel()
  }
}

async function editMeasurement(entry: MeasurementRecord | undefined, event: Event) {
  if (busy.value || panel.value !== 'measurement') return
  const resumeOtherDraft = measurementEdited.value && entry && entry.id !== measurementDraft.value?.id
  if (!measurementEdited.value) {
    const value = entry?.data
    const initial = {
      date: value?.date && validMeasurementDate(value.date, props.today) ? value.date : entry ? '' : props.today,
      weight: positiveMeasurement(value?.weightKg) ? value.weightKg : '',
      note: typeof value?.note === 'string' ? value.note : '',
    }
    measurementDraft.value = { id: entry?.id, ...initial, initial }
  }
  await openDetails('measurement-entry', event)
  if (resumeOtherDraft) notice.value = '已恢复上次编辑。保存或取消后可编辑其他记录。'
}

async function saveMeasurement() {
  const draft = measurementDraft.value
  const user = client.state.session?.userId
  if (!draft || !user) return
  const { date, note } = draft
  const weightKg = asNumber(draft.weight)
  measurementDateError.value = ''
  if (!validMeasurementDate(date, props.today) || !positiveMeasurement(weightKg)) {
    error.value = '请选择有效日期并输入大于 0 的体重。'
    return
  }
  const records = measurements.value
  const sameDay = records.find((entry) => entry.data.date === date && entry.id !== draft.id)
  const existing = draft.id ? records.find((entry) => entry.id === draft.id) : sameDay
  if (draft.id && !existing) {
    error.value = '这条体重记录已被删除。返回后可以重新记录。'
    return
  }
  if (draft.id && date !== existing?.data.date && sameDay) {
    measurementDateError.value = '该日期已有记录，请选择其他日期。'
    await nextTick()
    measurementDateInput.value?.focus()
    return
  }
  const id = existing?.id ?? availableMeasurementId(date, records)
  const data = { ...existing?.data, date, weightKg, note } satisfies Measurement
  const saved = await change(() => client.saveMany([{ kind: 'measurement', id, data }], user), '体重已保存。')
  if (saved) {
    measurementDraft.value = undefined
    if (panel.value === 'measurement-entry') await backToParent()
  }
}

function discardMeasurementEdit() {
  measurementDraft.value = undefined
  measurementDateError.value = ''
  notice.value = ''
  void backToParent()
}

function setReminderTime(value: string) {
  reminderOverride.value = value === savedReminderTime.value ? undefined : value
}

async function saveReminder() {
  const saved = await change(() => client.save('profile', profileId, {
    ...profile.value, reminderTime: reminderTime.value,
  } satisfies Profile), '提醒时间已保存。')
  if (saved) reminderOverride.value = undefined
}
</script>

<template>
  <div class="page account-page" data-feedback-activity="account_settings">
    <header class="profile-header">
      <h1 class="sr-only">我的</h1>
      <button id="account-overview" type="button" class="account-person" aria-labelledby="account-card-title"
        aria-describedby="account-card-summary" aria-haspopup="dialog" @click="openPanel('account', $event)">
        <span class="profile-avatar" aria-hidden="true">
          <span v-if="avatarInitial">{{ avatarInitial }}</span>
          <AppIcon v-else name="account" />
        </span>
        <span class="person-details">
          <strong id="account-card-title">{{ displayName }}<span v-if="avatarInitial" class="sr-only">，账号设置</span></strong>
          <span id="account-card-summary" class="profile-summary">
            <span v-if="maskedPhone" class="profile-phone">{{ maskedPhone }}</span>
            <span v-if="profileEdited" class="account-draft">资料待保存</span>
          </span>
        </span>
        <AppIcon name="chevron-right" class="account-chevron" />
      </button>
    </header>

    <button id="measurement" type="button" class="body-tile" aria-labelledby="body-card-title"
      aria-describedby="body-card-summary" aria-haspopup="dialog" @click="openPanel('measurement', $event)">
      <strong id="body-card-title" class="body-tile-title">身体记录</strong>
      <AppIcon name="chevron-right" class="account-chevron body-chevron" />
      <span id="body-card-summary" class="body-tile-summary">
        <template v-if="currentWeight">
          <span class="sr-only">最近体重</span>
          <span class="weight-overview"><b>{{ currentWeight.weightKg }}</b> kg</span>
        </template>
        <span v-else class="weight-empty">体重待记录</span>
        <span v-if="positiveMeasurement(profile?.heightCm)" class="body-tile-height">身高 {{ profile?.heightCm }} cm</span>
        <span v-if="measurementEdited" class="account-draft">体测待保存</span>
        <span v-if="weightTrend" class="sr-only">最近 {{ weightTrend.points.length }} 次记录从 {{ weightTrend.first.weightKg }} 到 {{ weightTrend.last.weightKg }} 千克</span>
      </span>
      <span class="body-tile-visual" aria-hidden="true">
        <template v-if="weightTrend">
          <svg class="body-sparkline" viewBox="0 0 300 92" preserveAspectRatio="none" focusable="false">
            <path class="body-sparkline-grid" d="M10 10H290 M10 46H290 M10 82H290" />
            <polyline :points="weightTrend.points.map(({ x, y }) => x + ',' + y).join(' ')" />
            <circle v-if="latestTrendPoint" :cx="latestTrendPoint.x" :cy="latestTrendPoint.y" r="7" />
          </svg>
          <span class="body-trend-count">最近 {{ weightTrend.points.length }} 次</span>
        </template>
        <svg v-else class="body-scale-art" viewBox="0 0 136 66" fill="none" focusable="false">
          <path d="M29 48a39 39 0 0 1 78 0M40 48a28 28 0 0 1 56 0M34 57h68" />
          <path d="M68 14v7M45 23l5 5m41-5-5 5M35 47h7m52 0h7M68 47l11-16" />
          <circle cx="68" cy="47" r="3" />
        </svg>
      </span>
    </button>
    <p v-if="notice && !panel" class="success-text" role="status">{{ notice }}</p>

    <section class="account-group" aria-labelledby="account-training-heading">
      <h2 id="account-training-heading">训练与营养</h2>
      <ul class="account-list" role="list">
        <li>
          <button type="button" class="account-row" aria-haspopup="dialog" @click="openPanel('history', $event)">
            <AppIcon name="clock" class="account-row-icon" />
            <span class="account-row-copy"><strong>训练历史</strong><small>{{ history.length }} 次</small></span>
          </button>
        </li>
        <li>
          <button type="button" class="account-row" @click="emit('plans')">
            <AppIcon name="plan" class="account-row-icon" />
            <strong>训练计划与分享</strong>
          </button>
        </li>
        <li>
          <button type="button" class="account-row" @click="emit('coach')">
            <AppIcon name="meals" class="account-row-icon" />
            <strong>{{ profile?.nutritionTarget ? '调整营养目标' : '制定营养目标' }}</strong>
          </button>
        </li>
      </ul>
    </section>
    <section class="account-group" aria-labelledby="account-services-heading">
      <h2 id="account-services-heading">设置与服务</h2>
      <ul class="account-list" role="list">
        <li>
          <button type="button" class="account-row" aria-labelledby="reminder-card-title"
            aria-describedby="reminder-card-summary" aria-haspopup="dialog" @click="openPanel('reminder', $event)">
            <AppIcon name="bell" class="account-row-icon" />
            <span class="account-row-copy">
              <strong id="reminder-card-title">训练设置</strong>
              <small id="reminder-card-summary">
                <span v-if="notifications.state.dailyEnabled" class="reminder-time">{{ savedReminderTime }} </span>{{ reminderStatus }}
                <span v-if="reminderOverride !== undefined" class="account-draft"> · 时间待保存</span>
              </small>
            </span>
          </button>
        </li>
        <li>
          <button id="ai-wallet" type="button" class="account-row" aria-haspopup="dialog" @click="openPanel('ai-wallet', $event)">
            <AppIcon name="wallet" class="account-row-icon" />
            <strong>AI 额度</strong>
          </button>
        </li>
        <li>
          <button type="button" class="account-row" aria-haspopup="dialog" @click="emit('updates', $event.currentTarget as HTMLElement)">
            <AppIcon name="device" class="account-row-icon" />
            <span class="account-row-copy">
              <strong>版本与更新</strong><small v-if="updateLabel">{{ updateLabel }}</small>
            </span>
          </button>
        </li>
      </ul>
    </section>

    <BottomSheet ref="sheet" :open="!!panel" :title="panelTitle" heading-id="account-sheet-heading"
      :return-focus="returnFocus" @close="closePanel">
      <button v-if="parentPanel" type="button" class="button ghost back-button panel-action"
        :disabled="busy" @click="backToParent"><AppIcon name="chevron-left" />返回{{ panelTitles[parentPanel] }}</button>
      <p v-if="panel && notice" class="success-text" role="status">{{ notice }}</p>

      <div v-if="panel === 'account'" class="panel-stack">
        <div v-if="profile?.nickname || maskedPhone || profile?.goal" class="account-identity">
          <strong v-if="profile?.nickname">{{ profile.nickname }}</strong>
          <p v-if="maskedPhone" class="profile-phone">{{ maskedPhone }}</p>
          <p v-if="profile?.goal" class="account-goal">{{ profile.goal }}</p>
        </div>
        <ul class="account-list" role="list">
          <li>
            <button id="account-profile-entry" type="button" class="account-row" @click="openDetails('profile', $event)">
              <AppIcon name="edit" class="account-row-icon" />
              <span class="account-row-copy"><strong>编辑资料</strong><small v-if="profileEdited">有待保存的修改</small></span>
            </button>
          </li>
          <li>
            <button id="account-sync-entry" type="button" class="account-row" @click="openDetails('device-sync', $event)">
              <AppIcon name="sync" class="account-row-icon" />
              <span class="account-row-copy"><strong>设备同步</strong><small>{{ syncStatus }}</small></span>
            </button>
          </li>
          <li>
            <button id="account-privacy-entry" type="button" class="account-row" @click="openDetails('privacy', $event)">
              <AppIcon name="lock" class="account-row-icon" />
              <span class="account-row-copy">
                <strong>云端 AI 与隐私</strong><small>{{ profile?.aiConsent ? '已开启' : '未开启' }}</small>
              </span>
            </button>
          </li>
        </ul>
        <button type="button" class="button ghost danger panel-action" :disabled="busy" @click="change(() => client.signOut())">退出登录</button>
      </div>

      <form v-if="panel === 'profile'" class="stack profile-editor" aria-labelledby="account-sheet-heading" @submit.prevent="saveProfile" @input="profileEdited = true">
        <div class="field-grid">
          <label class="field">昵称 <input v-model="nickname" autocomplete="nickname" :disabled="busy" /></label>
          <label class="field">身高（cm）
            <input v-model.number="height" type="number" inputmode="decimal" min="0.1" step="any" :disabled="busy" />
          </label>
          <label class="field field-span">增肌或训练目标
            <textarea v-model="goal" rows="2" placeholder="例如 增肌，每周力量训练 3 次" :disabled="busy"></textarea>
          </label>
        </div>
        <div class="actions">
          <button type="submit" class="button primary" :disabled="busy">{{ busy ? '正在保存…' : '保存资料' }}</button>
          <button type="button" class="button ghost" :disabled="busy" @click="cancelProfile">取消</button>
        </div>
      </form>

      <BodyRecordsPanel v-if="panel === 'measurement'" :records="measurements" :weight="currentWeight" :height="profile?.heightCm"
        :today="today" :busy="busy" :draft="measurementEdited" @height="openDetails('profile', $event)" @record="editMeasurement" />

      <form v-if="panel === 'measurement-entry' && measurementDraft" class="stack measurement-editor" data-feedback-activity="body_records"
        aria-labelledby="account-sheet-heading" @submit.prevent="saveMeasurement">
        <div class="field-grid">
          <div class="field">
            <label for="body-record-date">日期</label>
            <input id="body-record-date" ref="measurementDateInput" v-model="measurementDraft.date" type="date" required :max="today" :disabled="busy"
              :aria-invalid="measurementDateError ? true : undefined" :aria-describedby="measurementDateError ? 'body-date-error' : undefined"
              @input="measurementDateError = ''" />
            <span v-if="measurementDateError" id="body-date-error" class="error-text" role="alert">{{ measurementDateError }}</span>
          </div>
          <label class="field">体重（kg）
            <input v-model.number="measurementDraft.weight" type="number" inputmode="decimal" required min="0.1" step="any" :disabled="busy" />
          </label>
          <label class="field field-span">备注（可选）
            <textarea v-model="measurementDraft.note" rows="2" :disabled="busy"></textarea>
          </label>
        </div>
        <div class="actions">
          <button type="submit" class="button primary" :disabled="busy">{{ busy ? '正在保存…' : '保存体重' }}</button>
          <button type="button" class="button ghost" :disabled="busy" @click="discardMeasurementEdit">取消编辑</button>
        </div>
      </form>

      <div v-if="panel === 'history'" class="panel-stack">
        <label v-if="history.length > 1" class="field history-date">按实际日期查看
          <input v-model="historyDate" type="date" :max="today" />
        </label>
        <ul v-if="filteredHistory.length" class="panel-list">
          <li v-for="entry in filteredHistory" :key="entry.id">
            <button type="button" class="account-row history-link" @click="openWorkout(entry.id)">
              <span>
                <strong>{{ entry.data.title }}</strong>
                <small>{{ displayDate(entry.data.date, true) }} · {{ workoutRecordCount(entry.data) }} · {{ entry.data.status === 'complete' ? '已结束' : '进行中' }}</small>
                <small v-if="entry.data.planName">
                  {{ entry.data.planName }}<span v-if="entry.data.planRound"> · 第 {{ entry.data.planRound }} 轮</span>
                </small>
              </span>
            </button>
          </li>
        </ul>
        <p v-else class="muted">{{ historyDate ? '该日期没有训练记录。' : '完成或补记一组后，可在这里查看实际训练。' }}</p>
      </div>

      <TrainingReminderSettings v-if="panel === 'reminder'" :overlay="overlay" :time="reminderTime"
        :time-edited="reminderOverride !== undefined" :saving="busy" @time-input="setReminderTime" @save-time="saveReminder"
        @cancel-time="reminderOverride = undefined" />

      <WalletPanel v-show="panel === 'ai-wallet'" :visible="visible !== false && panel === 'ai-wallet'" />
      <CloudAiConsent v-if="panel === 'privacy'" settings />

      <div v-if="panel === 'device-sync'" class="panel-stack">
        <div class="stack-tight" role="status" aria-atomic="true">
          <strong>{{ syncStatus }}</strong>
          <p class="section-subtitle">{{ client.state.pending ? '待同步变更 ' + client.state.pending + ' 条' : '本机没有待同步变更' }}</p>
        </div>
        <p v-if="!client.state.online" class="section-subtitle">记录会保存在本机，联网后自动同步。</p>
        <p v-else-if="client.state.serviceStatus === 'unavailable'" class="section-subtitle">记录会保存在本机，服务恢复后自动同步。</p>
        <p v-else-if="client.state.syncError" class="error-text" role="status">{{ client.state.syncError }}</p>
        <button type="button" class="button secondary panel-action" :disabled="busy || !!connectionRetry"
          @click="retryConnection">{{ syncAction }}</button>
        <ul v-if="client.state.conflicts.length" class="panel-list">
          <li v-for="conflict in client.state.conflicts" :key="conflict.kind + ':' + conflict.id" class="sync-conflict">
            <h3>{{ conflict.kind === 'profile' && conflict.id === trainingSettingsId ? '换动作休息设置' : recordLabels[conflict.kind] }}发生同步冲突</h3>
            <p class="section-subtitle">这条记录在两台设备上都已修改。请选择要保留的版本。</p>
            <div class="actions">
              <button class="button secondary" type="button" :disabled="busy"
                @click="change(() => client.resolveConflict(conflict.kind, conflict.id, 'local'), '已保留本机记录。')">保留本机记录</button>
              <button class="button secondary" type="button" :disabled="busy"
                @click="change(() => client.resolveConflict(conflict.kind, conflict.id, 'remote'), '已使用云端记录。')">使用云端记录</button>
            </div>
          </li>
        </ul>
      </div>

      <p v-if="panel && error" class="error-text" role="alert">{{ error }}</p>
    </BottomSheet>
  </div>
</template>

<style scoped>
.account-page { gap: var(--space-16); }
.profile-header { min-inline-size: 0; }
.account-person {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-12);
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: var(--touch-target);
  padding: var(--space-4) var(--space-4) var(--space-4) 0;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--ink);
  text-align: start;
  overflow-wrap: anywhere;
}
.profile-avatar {
  display: grid;
  place-items: center;
  inline-size: max(46px, 2.875rem);
  aspect-ratio: 1;
  border-radius: 50%;
  background: var(--teal-soft);
  color: var(--teal);
  font-size: 1.25rem;
  font-weight: 750;
}
.person-details { display: grid; gap: .125rem; }
.person-details > strong { font-size: clamp(1.375rem, calc(1.25rem + 1.1vw), 1.75rem); line-height: 1.2; }
.profile-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--space-8);
  font-size: .8125rem;
}
.account-chevron { color: var(--muted); inline-size: 1rem; block-size: 1rem; }
.profile-phone { color: var(--muted); font-size: .875rem; font-variant-numeric: tabular-nums; }
.account-draft { color: var(--warning); }

.body-tile {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, .66fr) auto;
  grid-template-areas: "title title chevron" "summary visual visual";
  align-items: start;
  gap: var(--space-8) var(--space-12);
  min-inline-size: 0;
  min-block-size: var(--touch-target);
  padding: var(--space-16);
  border: 0;
  border-radius: var(--radius);
  background: var(--teal-soft);
  color: var(--ink);
  text-align: start;
  overflow-wrap: anywhere;
}
.body-tile-title { grid-area: title; }
.body-chevron { grid-area: chevron; justify-self: end; align-self: center; color: var(--teal); }
.body-tile-summary { grid-area: summary; display: grid; align-self: center; gap: var(--space-4); font-size: .875rem; }
.weight-overview { color: var(--teal); }
.weight-overview b {
  color: var(--ink);
  font: 600 clamp(2rem, calc(1.375rem + 4.5vw), 2.875rem) / 1 var(--font-numeric);
  font-variant-numeric: tabular-nums;
}
.weight-empty { font-size: 1.125rem; font-weight: 680; }
.body-tile-height { color: var(--muted); }
.body-tile-visual { grid-area: visual; display: grid; justify-items: center; align-self: center; min-inline-size: 0; color: var(--teal); }
.body-scale-art {
  display: block;
  inline-size: min(100%, 8.5rem);
  min-block-size: 2.5rem;
  stroke: var(--teal);
  stroke-width: 1.25;
  stroke-linecap: round;
}
.body-scale-art path:first-child { opacity: .28; }
.body-scale-art circle { fill: var(--teal); }
.body-sparkline { display: block; inline-size: 100%; block-size: 2.625rem; }
.body-sparkline path, .body-sparkline polyline { fill: none; vector-effect: non-scaling-stroke; }
.body-sparkline-grid { stroke: var(--line); }
.body-sparkline polyline { stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 2; }
.body-sparkline circle { fill: currentColor; }
.body-trend-count { justify-self: end; color: var(--teal); font-size: .75rem; }

.account-identity { display: grid; gap: var(--space-4); overflow-wrap: anywhere; }
.account-goal { margin-block-start: var(--space-4); white-space: pre-wrap; }
.account-group { display: grid; gap: var(--space-4); min-width: 0; }
.account-group h2 { color: var(--muted); font-size: .875rem; font-weight: 700; }
.account-list, .panel-list { padding: 0; margin: 0; list-style: none; }
.panel-list { display: grid; gap: var(--space-4); }
.account-row {
  display: grid;
  width: 100%;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-12);
  min-height: var(--touch-target);
  padding: var(--space-8);
  border: 0;
  border-radius: .5rem;
  background: transparent;
  color: var(--ink);
  font-size: .9375rem;
  text-align: start;
  overflow-wrap: anywhere;
}
.account-row-icon { grid-column: 1; inline-size: 1.1875rem; block-size: 1.1875rem; color: var(--teal); }
.account-row > :not(.account-row-icon) { grid-column: 2; }
.account-row strong { font-weight: 675; }
.account-row::after {
  content: '';
  grid-column: 3;
  width: .4375rem;
  height: .4375rem;
  margin-inline-end: .25rem;
  border: solid var(--muted);
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(-45deg);
}
.account-row:active, .account-person:active { background: var(--surface-tint); }
.body-tile:active { background: var(--teal-pressed); }
.account-row-copy { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--space-4) var(--space-12); }
.account-row small { color: var(--muted); font-size: .8125rem; font-variant-numeric: tabular-nums; }
.reminder-time { font-weight: 700; }
.panel-stack { display: grid; gap: var(--space-16); min-width: 0; }
.panel-action { justify-self: start; }
.back-button .app-icon { inline-size: 1rem; block-size: 1rem; }
.profile-editor .field-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr)); }
.measurement-editor .field-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr)); }
:global(#account-sheet-heading) { text-wrap: balance; }
.history-date { max-width: 18rem; }
.history-link small { display: block; margin-top: .25rem; }
.sync-conflict { display: grid; gap: var(--space-8); padding-block: var(--space-12); }

@media (hover: hover) {
  .account-row:hover, .account-person:hover { background: var(--surface-tint); }
  .body-tile:hover { background: var(--teal-pressed); }
}
@media (prefers-reduced-motion: no-preference) {
  .account-row, .account-person, .body-tile { transition: background-color var(--press-duration) ease-out; }
}
@media (min-width: 35rem) {
  .account-page { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-16) var(--space-24); }
  .profile-header, .body-tile, .account-page > .success-text { grid-column: 1 / -1; }
  .body-tile { grid-template-columns: minmax(0, 1fr) minmax(4rem, .5fr) auto; }
}
</style>
