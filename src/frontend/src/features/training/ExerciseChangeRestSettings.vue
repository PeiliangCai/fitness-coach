<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { client } from '../../core/client'
import { useUpdateGuard } from '../../platform/updates'
import { asNumber, errorMessage } from '../records/validation'
import { exerciseChangeRestSeconds, trainingSettingsId, validExerciseChangeRestSeconds, type TrainingSettings } from './trainingSettings'

const props = defineProps<{ disabled: boolean }>()
const current = computed(() => client.get<TrainingSettings>('profile', trainingSettingsId))
const savedSeconds = computed(() => exerciseChangeRestSeconds(current.value?.data))
const draft = ref<number | string>()
const busy = ref(false)
const error = ref('')
const notice = ref('')
const helpId = useId()

useUpdateGuard(() => busy.value ? 'busy' : draft.value !== undefined ? 'draft' : undefined)

async function save() {
  if (busy.value || props.disabled || draft.value === undefined) return
  const seconds = asNumber(draft.value)
  if (!validExerciseChangeRestSeconds(seconds)) {
    error.value = '请输入有效的整数秒数，0 表示关闭。'
    return
  }
  const userId = client.state.session?.userId
  if (!userId) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const record = current.value
    const data: TrainingSettings = { ...record?.data, exerciseChangeRestSeconds: seconds }
    await client.saveMany([{ kind: 'profile', id: trainingSettingsId, data, expected: record?.data }], userId)
    draft.value = undefined
    notice.value = '换动作休息已保存。'
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="stack exercise-change-settings" @submit.prevent="save">
    <label class="field">换动作休息（秒）
      <input :value="draft ?? savedSeconds" type="number" inputmode="numeric" min="0" step="1" required
        :disabled="disabled || busy" :aria-describedby="helpId"
        @input="draft = ($event.target as HTMLInputElement).value; notice = ''" />
    </label>
    <p :id="helpId" class="section-subtitle">下次换动作时自动计时。填 0 可关闭换动作倒计时。</p>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <p v-if="notice" class="success-text" role="status">{{ notice }}</p>
    <button type="submit" class="button secondary" :disabled="disabled || busy || draft === undefined">
      {{ busy ? '正在保存…' : '保存休息时长' }}
    </button>
  </form>
</template>

<style scoped>
.exercise-change-settings .field { max-inline-size: 12rem; }
.exercise-change-settings .button { justify-self: start; }
</style>
