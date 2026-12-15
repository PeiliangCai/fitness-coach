<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { notifications } from '../../core/notifications'
import { useUpdateGuard } from '../../platform/updates'
import { errorMessage } from '../records/validation'
import ExerciseChangeRestSettings from '../training/ExerciseChangeRestSettings.vue'
import type { WorkoutOverlayControl } from '../training/useWorkoutOverlay'
import WorkoutOverlayAccess from '../training/WorkoutOverlayAccess.vue'
import { trainingReminderDeviceStatus, trainingReminderPreviewMessage } from './trainingReminderFeedback'

const props = defineProps<{
  overlay: WorkoutOverlayControl
  time: string
  timeEdited: boolean
  saving: boolean
}>()
const emit = defineEmits<{ timeInput: [value: string]; saveTime: []; cancelTime: [] }>()
const state = notifications.state
const pending = ref(false)
const error = ref('')
const previewing = ref(false)
const previewMessage = ref('')
let disposed = false
const busy = computed(() => props.saving || pending.value || state.requestingPermission || state.requestingExactPermission)
useUpdateGuard(() => busy.value || props.overlay.state.saving || props.overlay.state.requesting ? 'busy' : undefined)
onMounted(() => { void notifications.refresh() })
onUnmounted(() => {
  disposed = true
  stopPreview()
})
const permissionStatus = computed(() => ({
  granted: '已允许',
  denied: '已拒绝',
  unsupported: '设备不支持',
  unknown: '暂未获取',
  prompt: '尚未授权',
  'prompt-with-rationale': '曾拒绝，可再次申请',
})[state.permission])
const notificationSettings = notifications.android
  ? '设置 → 应用 → 修身录 → 通知'
  : '设置 → 通知 → 修身录'
const waitingForSystem = computed(() => notifications.systemSupported && state.permission !== 'granted')
const restDescription = computed(() => {
  if (notifications.androidStoppableAlert) return '动作或休息倒计时到点后，闹钟音约响 8 秒，可随时停止。允许系统通知后，切换应用或锁屏时也可提醒。'
  if (state.restStatus?.mediaMuted !== undefined) return waitingForSystem.value
    ? '动作或休息倒计时到点后，应用内提示音跟随媒体音量。开启系统通知后也可在后台收到提醒。'
    : '动作或休息倒计时到点后，应用内提示音跟随媒体音量。切换应用或锁屏时使用系统通知。'
  if (notifications.androidRest) return waitingForSystem.value
    ? '动作或休息倒计时到点后会提示。开启系统通知后也可在后台收到提醒。'
    : '动作或休息倒计时到点后会提示。切换应用或锁屏时使用系统通知。'
  if (!notifications.systemSupported) return '应用保持可见时，动作或休息倒计时到点后会提示。'
  return state.restEnabled && waitingForSystem.value ? '开启系统通知后可在后台收到训练提醒。' : '动作或休息倒计时到点后会提示。'
})
const restChannelStatus = computed(() => {
  const status = state.restStatus
  if (!status) return ''
  if (!status.channelSettings) return ''
  if (!status.channelEnabled) return '后台训练计时通知类别已关闭。'
  if (status.channelAudible === false) return '后台训练计时通知类别设为静默。'
  const vibration = status.hasVibrator === false ? '设备不支持震动' : status.vibrationEnabled ? '震动已开启' : '震动已关闭'
  return `后台通知的提示音${status.soundEnabled ? '已开启' : '已关闭'}，${vibration}。`
})
const restDeviceStatus = computed(() => trainingReminderDeviceStatus(state.restStatus))
const exactStatus = computed(() => {
  if (state.exactPermission === 'granted') return '系统准时提醒已允许'
  return state.exactPermission === 'unknown' ? '暂未获取系统准时提醒权限' : '系统准时提醒未允许'
})
watch(() => state.restEnabled, () => { previewMessage.value = '' })

async function change(action: () => Promise<unknown>) {
  if (busy.value) return
  error.value = ''
  pending.value = true
  try {
    await action()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    pending.value = false
  }
}

async function previewAlert() {
  const active = state.activeAlert
  if (active) {
    try {
      await notifications.stopTrainingAlert(active.id)
      if (active.kind === 'preview') previewMessage.value = '已停止试听。'
    } catch {
      previewMessage.value = '暂时无法停止，请再试一次。'
    }
    return
  }
  if (busy.value || previewing.value || !state.restEnabled) return
  previewing.value = true
  previewMessage.value = ''
  try {
    const result = await notifications.previewTrainingAlert()
    if (disposed) {
      stopPreview()
      return
    }
    if (!state.restEnabled) return
    previewMessage.value = trainingReminderPreviewMessage(result, state.restStatus)
  } catch {
    if (state.restEnabled) previewMessage.value = '暂时无法试听，请稍后再试。'
  } finally {
    previewing.value = false
  }
}

function stopPreview() {
  const active = state.activeAlert
  if (active?.kind === 'preview') void notifications.stopTrainingAlert(active.id).catch(() => undefined)
}
</script>

<template>
  <div class="reminder-settings" data-feedback-activity="reminders">
    <ExerciseChangeRestSettings :disabled="busy" />
    <section v-if="notifications.systemSupported" class="system-permission" aria-labelledby="system-notification-label">
      <div class="setting-row">
        <h3 id="system-notification-label">系统通知</h3>
        <strong class="system-status" role="status">{{ permissionStatus }}</strong>
      </div>
      <p v-if="state.permission === 'denied'" class="section-subtitle">
        在手机的「{{ notificationSettings }}」中允许通知，返回后会更新权限状态。
      </p>
      <button v-if="state.permission === 'denied' && notifications.androidRest" type="button" class="button secondary permission-action"
        :disabled="busy" @click="change(() => notifications.openAndroidNotificationSettings())">打开系统通知设置</button>
      <button v-else-if="state.permission !== 'granted' && state.permission !== 'denied'" type="button" class="button secondary permission-action"
        :disabled="busy" @click="change(() => notifications.requestPermission())">允许系统通知</button>
    </section>

    <div class="setting-row">
      <div class="setting-copy">
        <h3 id="rest-reminder-toggle">训练计时提醒</h3>
        <p class="section-subtitle">准备开始、定时动作和休息的倒计时会播报最后 3 秒。</p>
        <p class="section-subtitle">{{ restDescription }}</p>
        <p v-if="state.restEnabled && (restChannelStatus || restDeviceStatus)" class="section-subtitle" role="status">{{ restChannelStatus }} {{ restDeviceStatus }}</p>
      </div>
      <button type="button" role="switch" aria-labelledby="rest-reminder-toggle" :aria-checked="state.restEnabled"
        class="button secondary setting-switch" :disabled="busy" @click="change(() => notifications.setRestEnabled(!state.restEnabled))">
        {{ state.restEnabled ? '已开启' : '已关闭' }}
      </button>
      <button v-if="state.restEnabled && state.restStatus?.channelSettings" type="button" class="button ghost permission-action"
        :disabled="busy" @click="change(() => notifications.openAndroidNotificationSettings(true))">打开训练计时通知设置</button>
      <div class="reminder-preview">
        <button type="button" class="button secondary" :disabled="!state.activeAlert && (busy || previewing || !state.restEnabled)" @click="previewAlert">
          {{ state.activeAlert ? state.activeAlert.kind === 'preview' ? '停止试听' : '停止提醒' : previewing ? '正在触发…' : '试听并震动' }}
        </button>
        <p v-if="!state.restEnabled" class="section-subtitle">开启训练计时提醒后可试听。</p>
        <p v-else-if="previewMessage" class="section-subtitle" role="status">{{ previewMessage }}</p>
      </div>
    </div>

    <div v-if="notifications.android" class="setting-row">
      <div class="setting-copy">
        <h3 id="exact-reminder-toggle">后台准时提醒</h3>
        <p class="section-subtitle">{{ notifications.androidRest
          ? '开启后使用系统闹钟调度。关闭时仍会尝试后台提醒，省电限制可能导致延迟或跳过。'
          : '锁屏或切换应用时，按时收到组间休息提醒。' }}</p>
        <p id="exact-reminder-status" class="section-subtitle" role="status">{{ exactStatus }}</p>
      </div>
      <button type="button" role="switch" aria-labelledby="exact-reminder-toggle" aria-describedby="exact-reminder-status"
        :aria-checked="state.exactEnabled" class="button secondary setting-switch" :disabled="busy"
        @click="change(() => notifications.setExactEnabled(!state.exactEnabled))">
        {{ state.exactEnabled ? '已开启' : '已关闭' }}
      </button>
      <button v-if="state.exactEnabled && state.permission === 'granted' && state.exactPermission !== 'granted'"
        type="button" class="button ghost permission-action" :disabled="busy"
        @click="change(() => notifications.requestExactPermission())">打开准时提醒系统设置</button>
    </div>

    <div class="daily-reminder">
      <div v-if="notifications.systemSupported" class="setting-row">
        <div class="setting-copy">
          <h3 id="daily-reminder-toggle">每日计划提醒</h3>
          <p class="section-subtitle">{{ state.dailyEnabled && waitingForSystem ? '等待系统通知授权。' : '有待练计划时，在设定时间提醒。' }}</p>
        </div>
        <button type="button" role="switch" aria-labelledby="daily-reminder-toggle" :aria-checked="state.dailyEnabled"
          class="button secondary setting-switch" :disabled="busy" @click="change(() => notifications.setDailyEnabled(!state.dailyEnabled))">
          {{ state.dailyEnabled ? '已开启' : '已关闭' }}
        </button>
      </div>
      <p v-else class="section-subtitle">每日计划通知可在手机 App 中开启。</p>
      <form class="actions reminder-form" @submit.prevent="emit('saveTime')">
        <label class="field">每日提醒时间
          <input :value="time" type="time" required :disabled="busy"
            @input="emit('timeInput', ($event.target as HTMLInputElement).value)" />
        </label>
        <button type="submit" class="button secondary" :disabled="busy || !timeEdited">保存时间</button>
        <button v-if="timeEdited" type="button" class="button ghost" :disabled="busy" @click="emit('cancelTime')">取消编辑</button>
      </form>
    </div>

    <WorkoutOverlayAccess :control="overlay" />
    <p v-if="error || state.restError || state.error" role="alert" class="error-text">{{ error || state.restError || state.error }}</p>
  </div>
</template>

<style scoped>
.reminder-settings { display: grid; gap: var(--space-12); min-inline-size: 0; overflow-wrap: anywhere; }
.system-permission {
  display: grid;
  gap: var(--space-8);
  padding: var(--space-12);
  background: var(--surface-tint);
  border-radius: var(--radius);
}
.system-status { color: var(--muted); }
.setting-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-8) var(--space-12);
}
.setting-row h3 { font-size: 1rem; }
.reminder-settings > .setting-row, .daily-reminder { padding-block-start: var(--space-12); border-block-start: 1px solid var(--line); }
.setting-copy { display: grid; gap: var(--space-4); flex: 1 1 11rem; min-inline-size: 0; }
.setting-switch[aria-checked="true"] { color: var(--accent-dark); background: var(--accent-soft); border-color: currentColor; }
.permission-action { justify-self: start; min-block-size: 48px; text-align: start; }
.reminder-preview { display: grid; justify-items: start; gap: var(--space-4); flex: 1 0 100%; }
.daily-reminder { display: grid; gap: var(--space-8); }
.reminder-form { align-items: end; }
.reminder-form .field { flex: 0 1 10rem; min-inline-size: 0; }
</style>
