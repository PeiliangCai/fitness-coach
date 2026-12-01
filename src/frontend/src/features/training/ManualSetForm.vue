<script setup lang="ts">
import { ref } from 'vue'
import type { ActualSet } from '../records/types'
import { asNumber } from '../records/validation'

const props = defineProps<{ date: string; maxDate: string; busy?: boolean; newExercise?: boolean }>()
const emit = defineEmits<{ save: [set: ActualSet, name: string]; cancel: [] }>()

const date = ref(props.date)
const name = ref('')
const weight = ref<number | string>(0)
const reps = ref<number | string>('')
const rest = ref<number | string>('')
const error = ref('')

function submit() {
  const weightKg = asNumber(weight.value)
  const count = asNumber(reps.value)
  const actualRestSeconds = asNumber(rest.value)
  if (!date.value || (props.newExercise && !name.value.trim()) || weightKg === undefined || weightKg < 0
    || count === undefined || count < 0 || !Number.isInteger(count)
    || (actualRestSeconds !== undefined && (actualRestSeconds < 0 || !Number.isInteger(actualRestSeconds)))) {
    error.value = '请填入实际训练日期、重量和次数。'
    return
  }
  emit('save', {
    date: date.value,
    weightKg,
    reps: count,
    actualRestSeconds,
    manual: true,
  }, name.value.trim())
}
</script>

<template>
  <form class="stack" @submit.prevent="submit">
    <div class="field-grid">
      <label class="field">实际训练日期
        <input v-model="date" type="date" required :max="maxDate" />
      </label>
      <label v-if="newExercise" class="field">动作名称
        <input v-model="name" required placeholder="例如 杠铃划船" />
      </label>
      <label class="field">实际重量（kg）
        <input v-model.number="weight" type="number" inputmode="decimal" min="0" step="any" required />
      </label>
      <label class="field">实际次数
        <input v-model.number="reps" type="number" inputmode="numeric" min="0" step="1" required />
      </label>
      <label class="field">组前间歇（秒，可选）
        <input v-model.number="rest" type="number" inputmode="numeric" min="0" step="1" />
      </label>
    </div>
    <p v-if="error" role="alert" class="error-text">{{ error }}</p>
    <div class="actions">
      <button class="button solid" type="submit" :disabled="busy">保存补记</button>
      <button class="button secondary" type="button" :disabled="busy" @click="emit('cancel')">取消</button>
    </div>
  </form>
</template>
