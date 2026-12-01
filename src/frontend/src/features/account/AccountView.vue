<script setup lang="ts">
import { computed, ref } from 'vue'
import { client } from '../../core/client'
import { notifications } from '../../core/notifications'
import CloudAiConsent from '../coach/CloudAiConsent.vue'
import { displayDate } from '../records/localDate'
import { profileId, type Measurement, type Profile, type Workout } from '../records/types'
import { asNumber, errorMessage } from '../records/validation'
import { performedSets } from '../training/workout'
import WalletPanel from './WalletPanel.vue'

const props = defineProps<{ today: string }>()
const emit = defineEmits<{ plans: []; coach: []; workout: [id: string] }>()
const profile = computed(() => client.get<Profile>('profile', profileId)?.data)
const measurements = computed(() => client.list<Measurement>('measurement').slice()
  .sort((a, b) => b.data.date.localeCompare(a.data.date)))
const history = computed(() => client.list<Workout>('workout')
  .filter(({ data }) => performedSets(data) > 0)
  .sort((a, b) => b.data.date.localeCompare(a.data.date) || (b.data.startedAt ?? '').localeCompare(a.data.startedAt ?? '')))
const maskedPhone = computed(() => {
  const phone = client.state.session?.phone
  return phone ? phone.slice(0, 6) + ' **** ' + phone.slice(-4) : ''
})

const editProfile = ref(false)
const nickname = ref('')
const height = ref<number | string>('')
const goal = ref('')
const measurementDate = ref(props.today)
const weight = ref<number | string>('')
const note = ref('')
const reminderOverride = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')
const historyDate = ref('')
const filteredHistory = computed(() => history.value.filter(({ data }) => !historyDate.value
  || data.date === historyDate.value || data.exercises.some(({ actualSets }) =>
    actualSets.some(({ date }) => date === historyDate.value))))
const reminderTime = computed(() => reminderOverride.value || profile.value?.reminderTime || '19:00')

const permissionText = computed(() => ({
  granted: '系统提醒已开启',
  denied: '系统提醒已拒绝，请在手机设置中开启。',
  unsupported: '应用内计时可用，系统提醒需在手机 App 中开启。',
  unknown: '可开启训练提醒和组间计时提醒。',
  prompt: '可开启训练提醒和组间计时提醒。',
  'prompt-with-rationale': '可开启训练提醒和组间计时提醒。',
})[notifications.state.permission])

const recordLabels = {
  plan: '训练计划',
  profile: '个人资料',
  measurement: '体测',
  workout: '训练',
  meal: '餐食',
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

function showProfileEditor() {
  nickname.value = profile.value?.nickname ?? ''
  height.value = profile.value?.heightCm ?? ''
  goal.value = profile.value?.goal ?? ''
  editProfile.value = true
}

async function saveProfile() {
  const heightCm = asNumber(height.value)
  if (height.value !== '' && (heightCm === undefined || heightCm <= 0)) {
    error.value = '请输入大于 0 的身高。'
    return
  }
  const saved = await change(() => client.save('profile', profileId, {
    ...profile.value,
    nickname: nickname.value.trim(),
    heightCm,
    goal: goal.value.trim(),
  } satisfies Profile), '个人资料已保存。')
  if (saved) editProfile.value = false
}

function editMeasurement(measurement: Measurement) {
  measurementDate.value = measurement.date
  weight.value = measurement.weightKg
  note.value = measurement.note ?? ''
}

async function saveMeasurement() {
  const weightKg = asNumber(weight.value)
  if (!measurementDate.value || weightKg === undefined || weightKg <= 0) {
    error.value = '请输入体测日期和大于 0 的体重。'
    return
  }
  const existing = measurements.value.find(({ data }) => data.date === measurementDate.value)
  const saved = await change(() => client.save('measurement', existing?.id ?? 'weight-' + measurementDate.value, {
    date: measurementDate.value,
    weightKg,
    note: note.value,
  } satisfies Measurement), '体测已保存。')
  if (saved) {
    weight.value = ''
    note.value = ''
  }
}

async function saveReminder() {
  await change(() => client.save('profile', profileId, {
    ...profile.value, reminderTime: reminderTime.value,
  } satisfies Profile), '提醒时间已保存。')
  reminderOverride.value = ''
}
</script>

<template>
  <div class="page">
    <div class="page-heading">
      <p v-if="maskedPhone" class="page-date">{{ maskedPhone }}</p>
      <h1>我的</h1>
    </div>

    <section class="card profile-card">
      <div class="section-head">
        <h2>个人资料</h2>
        <button v-if="!editProfile" type="button" class="button ghost" @click="showProfileEditor">编辑资料</button>
      </div>
      <form v-if="editProfile" class="stack" @submit.prevent="saveProfile">
        <div class="field-grid">
          <label class="field">昵称 <input v-model="nickname" autocomplete="nickname" /></label>
          <label class="field">身高（cm）
            <input v-model.number="height" type="number" inputmode="decimal" min="0.1" step="any" />
          </label>
          <label class="field field-span">增肌或训练目标
            <textarea v-model="goal" rows="2" placeholder="例如 增肌，每周力量训练 3 次"></textarea>
          </label>
        </div>
        <div class="actions">
          <button type="submit" class="button solid" :disabled="busy">保存资料</button>
          <button type="button" class="button secondary" :disabled="busy" @click="editProfile = false">取消</button>
        </div>
      </form>
      <template v-else>
        <p v-if="profile?.nickname || profile?.heightCm || profile?.goal" class="muted">
          {{ [profile.nickname, profile.heightCm ? profile.heightCm + ' cm' : '', profile.goal].filter(Boolean).join(' · ') }}
        </p>
        <p v-else class="muted">可记录身高和增肌目标。</p>
      </template>
      <div class="actions">
        <button type="button" class="button secondary" @click="emit('plans')">训练计划与分享</button>
        <button type="button" class="button secondary" @click="emit('coach')">{{ profile?.nutritionTarget ? '调整营养目标' : '制定营养目标' }}</button>
      </div>
    </section>

    <section class="card">
      <h2>体测记录</h2>
      <form class="stack" @submit.prevent="saveMeasurement">
        <div class="field-grid">
          <label class="field">日期
            <input v-model="measurementDate" type="date" required :max="today" />
          </label>
          <label class="field">当日体重（kg）
            <input v-model.number="weight" type="number" inputmode="decimal" required min="0.1" step="any" />
          </label>
          <label class="field field-span">备注（可选） <input v-model="note" /></label>
        </div>
        <button type="submit" class="button solid" :disabled="busy">保存体测</button>
      </form>
      <ul v-if="measurements.length" class="divider-list">
        <li v-for="entry in measurements" :key="entry.id" class="section-head">
          <div>
            <h3>{{ displayDate(entry.data.date, true) }} · {{ entry.data.weightKg }} kg</h3>
            <p v-if="entry.data.note" class="section-subtitle">{{ entry.data.note }}</p>
          </div>
          <button type="button" class="button ghost" :aria-label="'修改' + displayDate(entry.data.date) + '体测'"
            @click="editMeasurement(entry.data)">修改</button>
        </li>
      </ul>
    </section>

    <section class="card">
      <div class="section-head"><h2>训练历史</h2><span class="badge">{{ history.length }} 次</span></div>
      <label v-if="history.length > 1" class="field">按实际日期查看
        <input v-model="historyDate" type="date" :max="today" />
      </label>
      <ul v-if="filteredHistory.length" class="divider-list">
        <li v-for="entry in filteredHistory" :key="entry.id">
          <button type="button" class="history-link" @click="emit('workout', entry.id)">
            <span><strong>{{ entry.data.title }}</strong><small>{{ displayDate(entry.data.date, true) }} · {{ performedSets(entry.data) }} 组</small></span>
            <span class="badge">{{ entry.data.status === 'complete' ? '已结束' : '进行中' }}</span>
          </button>
        </li>
      </ul>
      <p v-else class="muted">{{ historyDate ? '该日期没有训练记录。' : '完成或补记一组后，可在这里查看实际训练。' }}</p>
    </section>

    <WalletPanel />
    <CloudAiConsent settings />

    <details class="card settings-card">
      <summary><strong>训练提醒</strong><small>{{ reminderTime }}</small></summary>
      <div class="stack settings-content">
        <p class="section-subtitle">{{ permissionText }}</p>
        <form class="reminder-form" @submit.prevent="saveReminder">
          <label class="field">每日提醒时间
            <input :value="reminderTime" type="time" required @input="reminderOverride = ($event.target as HTMLInputElement).value" />
          </label>
          <button type="submit" class="button secondary" :disabled="busy">保存时间</button>
        </form>
        <button v-if="notifications.state.permission === 'prompt' || notifications.state.permission === 'unknown'
          || notifications.state.permission === 'prompt-with-rationale'" type="button" class="button solid" :disabled="busy"
          @click="change(() => notifications.requestPermission())">开启系统提醒</button>
        <button v-if="notifications.state.permission === 'granted' && notifications.state.exactPermission !== 'granted'
          && notifications.state.exactPermission !== 'unsupported'" type="button" class="button secondary" :disabled="busy"
          @click="change(() => notifications.requestExactPermission())">在系统设置开启准时提醒</button>
        <p v-if="notifications.state.error" role="status" class="error-text">{{ notifications.state.error }}</p>
      </div>
    </details>

    <section id="device-sync" class="card">
      <div class="section-head">
        <h2>设备同步</h2>
        <span class="badge">{{ client.state.online ? client.state.syncing ? '同步中' : '在线' : '离线' }}</span>
      </div>
      <p class="section-subtitle">{{ client.state.pending ? '待同步变更 ' + client.state.pending + ' 条' : '本机没有待同步变更' }}</p>
      <p v-if="client.state.syncError" class="error-text" role="status">{{ client.state.syncError }}</p>
      <ul v-if="client.state.conflicts.length" class="divider-list">
        <li v-for="conflict in client.state.conflicts" :key="conflict.kind + ':' + conflict.id" class="stack-tight">
          <h3>{{ recordLabels[conflict.kind] }}发生同步冲突</h3>
          <p class="section-subtitle">这条记录在两台设备上都已修改。请选择要保留的版本。</p>
          <div class="actions">
            <button class="button secondary" type="button" :disabled="busy"
              @click="change(() => client.resolveConflict(conflict.kind, conflict.id, 'local'))">保留本机记录</button>
            <button class="button secondary" type="button" :disabled="busy"
              @click="change(() => client.resolveConflict(conflict.kind, conflict.id, 'remote'))">使用云端记录</button>
          </div>
        </li>
      </ul>
      <div class="actions">
        <button type="button" class="button secondary" :disabled="busy || !client.state.online || client.state.syncing"
          @click="change(() => client.sync())">{{ client.state.syncing ? '正在同步…' : '现在同步' }}</button>
        <button type="button" class="button ghost danger" :disabled="busy" @click="change(() => client.signOut())">退出登录</button>
      </div>
    </section>

    <p v-if="notice" class="success-text account-notice" role="status">{{ notice }}</p>
    <p v-if="error" class="error-text account-notice" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.profile-card { background: linear-gradient(135deg, #fdfdf8 52%, #eff3e1); }
.settings-card { display: block; }
.settings-card summary { display: flex; align-items: center; gap: 8px; min-height: 45px; list-style: none; cursor: pointer; }
.settings-card summary::-webkit-details-marker { display: none; }
.settings-card summary::after { content: '⌄'; color: var(--green); font-weight: 800; }
.settings-card[open] summary::after { transform: rotate(180deg); }
.settings-card summary small { margin-inline-start: auto; color: var(--muted); font-variant-numeric: tabular-nums; }
.settings-content { padding-top: 12px; border-top: 1px solid var(--line); }
.history-link { display: flex; justify-content: space-between; align-items: center; gap: 10px; width: 100%; min-height: 47px; padding: 7px 9px; border: 0; border-radius: 10px; text-align: start; background: #f3f6ef; color: var(--ink); }
.history-link small { display: block; color: var(--muted); margin-top: 3px; }
.reminder-form { display: grid; grid-template-columns: minmax(0, 1fr) max-content; gap: 8px; align-items: end; }
.account-notice { position: sticky; z-index: 1; bottom: calc(77px + env(safe-area-inset-bottom, 0px)); padding: 9px 12px; background: var(--white); border: 1px solid var(--line); border-radius: 9px; }
</style>
