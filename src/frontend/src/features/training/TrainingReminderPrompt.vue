<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { client } from '../../core/client'
import { notifications } from '../../core/notifications'
import AppIcon from '../../ui/AppIcon.vue'
import { errorMessage } from '../records/validation'
import type { WorkoutOverlayControl } from './useWorkoutOverlay'

type Choice = 'rest' | 'exact' | 'overlay'
const props = defineProps<{ overlay: WorkoutOverlayControl }>()
const emit = defineEmits<{ settled: [] }>()
const state = notifications.state
const overlay = props.overlay.state
const busy = ref(false)
const error = ref('')
const result = ref('')
const dismissed = computed(() => client.state.trainingPreferences.introDismissed)

const prompt = computed<{ id: Choice; label: string; description: string } | undefined>(() => {
  if (dismissed.value) return
  if (state.restChoicePending) return {
    id: 'rest', label: '训练计时提醒', description: notifications.androidRest
      ? '每组完成和休息结束时在应用内提示。允许系统通知后，切换应用时也可收到提醒。' : '每组完成和休息结束时会提示。',
  }
  if (overlay.supported && !overlay.hasPreference) return overlay.platform === 'ios' ? {
    id: 'overlay', label: '训练实时活动', description: '在锁屏和支持的灵动岛上查看做组与休息进度。',
  } : {
    id: 'overlay', label: '训练小窗', description: '切换应用时也能查看做组与休息进度。',
  }
  if (state.exactChoicePending && state.permission === 'granted' && (state.restEnabled || state.dailyEnabled)) return {
    id: 'exact', label: '后台准时提醒', description: notifications.androidRest
      ? '允许系统闹钟可减少切换应用或锁屏时的提醒延迟。' : '锁屏或切换应用时也能按时收到提醒。',
  }
})

async function choose(id: Choice, enabled: boolean) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  result.value = ''
  try {
    if (id === 'overlay') {
      await props.overlay.setEnabled(enabled, true)
      if (overlay.error) throw new Error(overlay.error)
      if (enabled && !overlay.granted) result.value = '可在「我的 → 训练设置」完成系统授权。'
    } else if (id === 'rest') {
      await notifications.setRestEnabled(enabled, true)
      if (enabled && state.permission !== 'granted') result.value = '可在「我的 → 训练设置」查看系统通知权限。'
    } else {
      await notifications.setExactEnabled(enabled, true)
      if (enabled && state.exactPermission !== 'granted') result.value = '可在「我的 → 训练设置」完成准时提醒授权。'
    }
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
    await nextTick()
    if (dismissed.value) emit('settled')
  }
}
</script>

<template>
  <aside v-if="prompt" class="reminder-prompt" aria-label="训练提醒提示" :aria-busy="busy">
    <AppIcon :name="prompt.id === 'overlay' ? 'activity' : prompt.id === 'exact' ? 'clock' : 'bell'" class="prompt-icon" />
    <div class="prompt-copy">
      <h2>{{ prompt.label }}</h2>
      <p class="section-subtitle">{{ busy ? '正在保存…' : prompt.description }}</p>
    </div>
    <div class="actions prompt-actions">
      <button type="button" class="button ghost" :aria-label="'暂不开启' + prompt.label" :disabled="busy"
        @click="choose(prompt.id, false)">暂不开启</button>
      <button type="button" class="button secondary" :aria-label="'开启' + prompt.label" :disabled="busy"
        @click="choose(prompt.id, true)">开启</button>
    </div>
  </aside>
  <p class="sr-only" role="status">{{ result }}</p>
  <p v-if="error" class="error-text" role="alert">{{ error }}</p>
</template>

<style scoped>
.reminder-prompt {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-12);
  padding: var(--space-8) var(--space-12);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--white);
}
.prompt-icon { align-self: start; margin-block-start: .15rem; color: var(--accent-dark); }
.prompt-copy { flex: 1 1 11rem; min-inline-size: 0; overflow-wrap: anywhere; }
.prompt-copy h2 { font-size: 1rem; font-weight: 740; }
.prompt-actions { margin-inline-start: auto; justify-content: flex-end; }
</style>
