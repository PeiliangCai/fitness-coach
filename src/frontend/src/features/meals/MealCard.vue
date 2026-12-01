<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { client } from '../../core/client'
import type { MealData } from '../../core/types'
import NutritionRanges from '../../ui/NutritionRanges.vue'
import { isMealRanges } from '../records/nutrition'
import { profileId, type Profile } from '../records/types'
import { errorMessage } from '../records/validation'
import { mealLabel } from './mealTypes'

const props = defineProps<{ id: string; meal: MealData }>()
const emit = defineEmits<{ edit: []; wallet: [] }>()
const choices = ref<Record<string, string>>({})
const busy = ref(false)
const error = ref('')
const consent = computed(() => client.get<Profile>('profile', profileId)?.data.aiConsent === true)

const stateLabel = computed(() => ({
  pending: !consent.value ? '待开启云端 AI' : client.state.online ? '等待估算' : '离线保存',
  estimated: '已估算',
  needs_answers: '待确认',
  quota: '额度不足',
  error: '估算待重试',
})[props.meal.status])

const estimate = computed(() => {
  if (!(props.meal.status === 'estimated' || props.meal.status === 'needs_answers')) return undefined
  const value = props.meal.estimate
  return value && isMealRanges(value.ranges) ? value : undefined
})
const questions = computed(() => props.meal.status === 'needs_answers' ? estimate.value?.questions ?? [] : [])
const allAnswered = computed(() => questions.value.every(({ id }) => Boolean(choices.value[id])))

watch([() => props.meal.revision, () => props.meal.status], () => {
  choices.value = Object.fromEntries(questions.value.map(({ id }) => [id, props.meal.answers?.[id] ?? '']))
  error.value = ''
}, { immediate: true })

function withUnknown(options: string[]) {
  return options.includes('不清楚') ? options : [...options, '不清楚']
}

async function submit(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="card meal-card">
    <div class="section-head">
      <div class="meal-heading"><h2>{{ mealLabel(meal.mealType) }}</h2><span class="badge" role="status">{{ stateLabel }}</span></div>
      <button type="button" class="button ghost" :aria-label="'修改' + mealLabel(meal.mealType)" @click="emit('edit')">修改</button>
    </div>
    <table class="meal-record" :aria-label="mealLabel(meal.mealType) + '已记录食物'">
      <thead><tr><th scope="col">食物或饮品</th><th scope="col">份量</th><th scope="col">备注</th></tr></thead>
      <tbody>
        <tr v-for="(row, index) in meal.rows" :key="index">
          <td>{{ row.food }}</td><td>{{ row.amount || '—' }}</td><td>{{ row.note || '—' }}</td>
        </tr>
      </tbody>
    </table>

    <template v-if="estimate">
      <div class="section-head">
        <h3>{{ meal.status === 'needs_answers' ? '本餐初步估算' : '本餐估算' }}</h3>
      </div>
      <NutritionRanges :ranges="estimate.ranges" />
      <details v-if="estimate.assumptions?.length" class="assumptions">
        <summary>估算依据</summary>
        <ul><li v-for="(assumption, index) in estimate.assumptions" :key="index">{{ assumption }}</li></ul>
      </details>
    </template>

    <form v-if="questions.length" class="inset stack" aria-label="确认餐食细节"
      @submit.prevent="submit(() => client.answerMeal(id, { ...choices }))">
      <h3>确认本餐细节</h3>
      <label v-for="question in questions" :key="question.id" class="field">
        {{ question.prompt }}
        <select v-model="choices[question.id]" required>
          <option value="" disabled>选择一项</option>
          <option v-for="option in withUnknown(question.options)" :key="option" :value="option">{{ option }}</option>
        </select>
      </label>
      <button type="submit" class="button solid" :disabled="busy || !allAnswered">{{ busy ? '正在保存…' : '一次提交选项' }}</button>
    </form>

    <div v-if="meal.status === 'quota' || meal.status === 'error'" class="stack-tight">
      <p class="section-subtitle">
        {{ meal.status === 'quota' ? '本餐已保存。额度可用时可继续估算。' : (meal.error || '本餐已保存，可重试估算。') }}
      </p>
      <div class="actions">
        <button type="button" class="button secondary" :disabled="busy" @click="submit(() => client.retryMeal(id))">
          {{ busy ? '正在重试…' : '重试估算' }}
        </button>
        <button v-if="meal.status === 'quota'" type="button" class="button ghost" @click="emit('wallet')">查看 AI 额度</button>
      </div>
    </div>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.meal-heading { display: flex; align-items: center; gap: 8px; }
.meal-record { width: 100%; table-layout: fixed; border-spacing: 0; text-align: start; font-size: .81rem; }
.meal-record :is(th, td) { padding: 8px 6px; text-align: start; vertical-align: top; overflow-wrap: anywhere; white-space: pre-wrap; }
.meal-record :is(th, td):nth-child(2) { width: 23%; }
.meal-record th { background: #f0f4eb; color: var(--green); }
.meal-record th:first-child { border-start-start-radius: 7px; }
.meal-record th:last-child { border-start-end-radius: 7px; }
.meal-record td { border-bottom: 1px solid var(--line); }
.assumptions { color: var(--muted); font-size: .82rem; }
.assumptions summary { cursor: pointer; padding: 6px 0; font-weight: 700; }
.assumptions ul { margin: 3px 0; padding-inline-start: 20px; }
</style>
