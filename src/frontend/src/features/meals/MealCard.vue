<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import { aiFailureText, mealFailure } from '../../core/aiFeedback'
import { client } from '../../core/client'
import type { MealData } from '../../core/types'
import { useUpdateGuard } from '../../platform/updates'
import BottomSheet from '../../ui/BottomSheet.vue'
import NutritionRanges from '../../ui/NutritionRanges.vue'
import { isMealRanges } from '../records/nutrition'
import { profileId, type Profile } from '../records/types'
import { loadMealAnswers, saveMealAnswers } from './mealDrafts'
import MealFoodList from './MealFoodList.vue'
import { mealDetailLabels, unknownMealDetail } from './mealReview'
import { mealLabel } from './mealTypes'

const props = withDefaults(defineProps<{ id: string; meal: MealData; visible?: boolean }>(), { visible: true })
const emit = defineEmits<{ edit: [trigger: HTMLButtonElement]; review: [trigger: HTMLButtonElement]; wallet: [] }>()
const userId = client.state.session?.userId ?? ''
const resetGeneration = client.state.resetGeneration
const currentAccount = () => client.state.session?.userId === userId && client.state.resetGeneration === resetGeneration
const choices = ref<Record<string, string>>({})
const busy = ref(false)
const heading = ref<HTMLElement>()
const error = ref('')
const answersNotSaved = ref(false)
const panelHeading = useId()
const panelLabels = { foods: '食物清单', confirmed: '已核对的细节', estimate: '估算依据', clarify: '确认本餐细节' }
type Panel = keyof typeof panelLabels
const panel = shallowRef<{ kind: Panel; trigger: HTMLElement }>()
const foodListLabel = computed(() => mealLabel(props.meal.mealType) + '已记录食物')
const foods = computed(() => props.meal.rows.map((row, index) => ({
  name: row.food, amount: shownAmount(index, row.amount), note: row.note,
})))
const previewFoodCount = 4
const compactFoodList = computed(() => foods.value.length > previewFoodCount || foods.value.some(({ note }) =>
  (note?.length ?? 0) > 45 || (note?.split('\n').length ?? 0) > 2))
const failed = computed(() => mealFailure(props.meal))
const consent = computed(() => client.get<Profile>('profile', profileId)?.data.aiConsent === true)
useUpdateGuard(() => busy.value ? 'busy' : answersNotSaved.value ? 'draft' : undefined)

const awaitsReview = computed(() => props.meal.status === 'awaiting_confirmation' ||
  (props.meal.status === 'pending' && !props.meal.confirmation && !props.meal.legacyEstimationAuthorized))
const pending = computed(() => props.meal.status === 'pending' || props.meal.status === 'confirmed_pending')
const quota = computed(() => props.meal.status === 'quota' || props.meal.status === 'confirmed_quota')
const pendingLabel = computed(() => !consent.value ? '待开启云端 AI'
  : client.state.online ? '已确认 · 等待估算' : '已确认 · 联网后估算')
const stateLabel = computed(() => ({
  awaiting_confirmation: '待核对细节',
  pending: awaitsReview.value ? '待核对细节' : pendingLabel.value,
  confirmed_pending: pendingLabel.value,
  estimated: '已估算',
  needs_answers: '待确认',
  quota: '额度不足',
  confirmed_quota: '额度不足',
  error: failed.value.reason === 'checking' ? '估算待确认' : '估算待重试',
})[props.meal.status])

const estimate = computed(() => {
  if (!(props.meal.status === 'estimated' || props.meal.status === 'needs_answers')) return undefined
  const value = props.meal.estimate
  return value && isMealRanges(value.ranges) ? value : undefined
})
const questions = computed(() => props.meal.status === 'needs_answers' ? estimate.value?.questions ?? [] : [])
const allAnswered = computed(() => questions.value.every(({ id }) => Boolean(choices.value[id])))

function restoreChoices() {
  const cached = loadMealAnswers(userId, props.id, props.meal.revision)
  choices.value = Object.fromEntries(questions.value.map(({ id }) => [id, cached?.[id] ?? props.meal.answers?.[id] ?? '']))
  answersNotSaved.value = false
}

watch([() => props.meal.revision, () => props.meal.status], () => {
  restoreChoices()
  error.value = ''
  if (panel.value?.kind === 'clarify' && !questions.value.length) panel.value = undefined
}, { immediate: true })

watch(() => props.visible, (visible) => {
  if (!visible) panel.value = undefined
})

function openPanel(kind: Panel, event: MouseEvent) {
  panel.value = { kind, trigger: event.currentTarget as HTMLElement }
  error.value = ''
}

function closePanel() {
  if (!busy.value) panel.value = undefined
}

function withUnknown(options: string[]) {
  return options.includes('不清楚') ? options : [...options, '不清楚']
}

function shownAmount(index: number, original: string) {
  if (original) return original
  const answer = props.meal.confirmation?.details.find(({ rowIndex, kind }) => rowIndex === index && kind === 'portion')?.answer
  return answer === unknownMealDetail ? '' : answer
}

function saveChoices() {
  if (!currentAccount()) return
  answersNotSaved.value = !saveMealAnswers(userId, props.id, props.meal.revision, { ...choices.value })
}

function cancelChoices() {
  restoreChoices()
  closePanel()
}

async function submit(action: () => Promise<void>, failureText: string) {
  if (busy.value || !currentAccount()) return
  busy.value = true
  error.value = ''
  try {
    await action()
    await nextTick()
    heading.value?.focus({ preventScroll: true })
  } catch {
    error.value = failureText
  } finally {
    busy.value = false
  }
}

function submitAnswers() {
  return submit(async () => {
    await client.answerMeal(props.id, { ...choices.value })
    if (!currentAccount()) return
    saveMealAnswers(userId, props.id, props.meal.revision)
    answersNotSaved.value = false
    panel.value = undefined
  }, '暂时无法保存答案。你的选择已保留，请重试。')
}

function retryEstimate() {
  return submit(async () => {
    if (!pending.value) await client.retryMeal(props.id)
    if (client.state.online && consent.value) await client.sync()
  }, '暂时无法重试。原来的餐食还在，请稍后再试。')
}
</script>

<template>
  <article class="meal-card" :aria-labelledby="'meal-heading-' + id">
    <header class="meal-card-header">
      <div>
        <h3 :id="'meal-heading-' + id" ref="heading" tabindex="-1">{{ mealLabel(meal.mealType) }}</h3>
        <p class="meal-state" :class="{ 'meal-attention': awaitsReview || meal.status === 'needs_answers' || quota || meal.status === 'error' }"
          role="status" aria-atomic="true"><span class="sr-only">{{ mealLabel(meal.mealType) }} </span>{{ stateLabel }}</p>
      </div>
      <button type="button" class="button ghost" :aria-label="'修改' + mealLabel(meal.mealType)" :disabled="busy"
        @click="emit('edit', $event.currentTarget as HTMLButtonElement)">修改</button>
    </header>
    <MealFoodList :foods="foods.slice(0, previewFoodCount)" :label="foodListLabel" :compact="compactFoodList" />
    <button v-if="compactFoodList" type="button" class="button ghost meal-panel-trigger" aria-haspopup="dialog"
      @click="openPanel('foods', $event)">查看{{ foods.length > previewFoodCount ? `全部 ${foods.length} 项食物` : '食物清单' }}</button>

    <button v-if="awaitsReview" type="button" class="button secondary review-meal" :disabled="busy"
      @click="emit('review', $event.currentTarget as HTMLButtonElement)">核对细节</button>

    <button v-if="meal.confirmation?.details.length" type="button" class="button ghost meal-panel-trigger"
      aria-haspopup="dialog" @click="openPanel('confirmed', $event)">已核对的细节</button>

    <div v-if="estimate" class="meal-estimate">
      <h4>{{ meal.status === 'needs_answers' ? '本餐初步估算' : '本餐估算' }}</h4>
      <NutritionRanges :ranges="estimate.ranges" />
      <button v-if="estimate.assumptions?.length" type="button" class="button ghost meal-panel-trigger"
        aria-haspopup="dialog" @click="openPanel('estimate', $event)">估算依据</button>
    </div>
    <button v-if="questions.length" type="button" class="button secondary meal-panel-trigger"
      aria-haspopup="dialog" :disabled="busy" @click="openPanel('clarify', $event)">确认本餐细节</button>

    <div v-if="quota || meal.status === 'error'" class="stack-tight">
      <p class="section-subtitle">
        {{ aiFailureText(failed, 'meal') }}
        <span v-if="failed.reference" class="meal-reference">参考号 {{ failed.reference }}</span>
      </p>
      <div class="actions">
        <button v-if="failed.reason !== 'input'" type="button" class="button secondary" :disabled="busy" @click="retryEstimate">
          {{ busy ? '正在处理…' : failed.reason === 'checking' ? '查询估算结果' : '重试估算' }}
        </button>
        <button v-if="quota" type="button" class="button ghost" @click="emit('wallet')">查看 AI 额度</button>
      </div>
    </div>
    <button v-if="pending && !awaitsReview && consent && client.state.online && client.state.syncError"
      type="button" class="button secondary estimate-retry" :disabled="busy" @click="retryEstimate">
      {{ busy ? '正在处理…' : '重试估算' }}
    </button>
    <p v-if="error && !panel" class="error-text" role="alert">{{ error }}</p>

    <BottomSheet :open="!!panel" :title="panel ? panelLabels[panel.kind] : ''" :heading-id="panelHeading"
      :return-focus="panel?.trigger" @close="closePanel">
      <MealFoodList v-if="panel?.kind === 'foods'" :foods="foods" :label="foodListLabel" />
      <ul v-else-if="panel?.kind === 'confirmed'" class="meal-detail-list" data-feedback-activity="meal_review">
        <li v-for="detail in meal.confirmation?.details" :key="detail.rowIndex + '-' + detail.kind">
          {{ meal.rows[detail.rowIndex]?.food }} · {{ mealDetailLabels[detail.kind] }} {{ detail.answer }}
        </li>
      </ul>
      <ul v-else-if="panel?.kind === 'estimate'" class="meal-detail-list" data-feedback-activity="meal_estimate">
        <li v-for="(assumption, index) in estimate?.assumptions" :key="index">{{ assumption }}</li>
      </ul>
      <form v-else-if="panel?.kind === 'clarify'" class="stack meal-clarification" data-feedback-activity="meal_review" :aria-labelledby="panelHeading"
        @submit.prevent="submitAnswers">
        <p class="section-subtitle">选完后可一起提交。记不清的选「不清楚」。</p>
        <label v-for="question in questions" :key="question.id" class="field">
          {{ question.prompt }}
          <select v-model="choices[question.id]" :disabled="busy" required @change="saveChoices">
            <option value="" disabled>选择一项</option>
            <option v-for="option in withUnknown(question.options)" :key="option" :value="option">{{ option }}</option>
          </select>
        </label>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <button type="submit" class="button primary" :disabled="busy || !allAnswered">
          {{ busy ? '正在保存…' : '提交并更新估算' }}
        </button>
        <button v-if="answersNotSaved" type="button" class="button ghost" :disabled="busy" @click="cancelChoices">取消编辑</button>
      </form>
    </BottomSheet>
  </article>
</template>

<style scoped>
.meal-card {
  display: grid;
  gap: var(--space-12);
  min-width: 0;
  padding: clamp(.75rem, 4vw, 1.25rem);
  border-radius: var(--radius);
  background: var(--white);
  overflow-wrap: anywhere;
}
.meal-card-header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .25rem .75rem; }
.meal-card-header .button { padding-inline: .5rem; }
.meal-card-header h3 { font-size: 1.25rem; }
.meal-state { margin-top: .125rem; color: var(--muted); font-size: .875rem; }
.meal-attention { color: var(--accent); font-weight: 700; }
.meal-estimate { display: grid; gap: .5rem; }
.meal-estimate :deep(.nutrient-grid) {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 7.25rem), 1fr));
  padding: .25rem;
  border: 0;
  border-radius: .75rem;
  background: var(--surface-tint);
}
.meal-estimate :deep(.nutrient-grid > div) { background: transparent; }
.meal-clarification { min-width: 0; overflow-wrap: anywhere; }
.meal-clarification .button, .estimate-retry, .review-meal, .meal-panel-trigger { justify-self: start; }
.meal-reference { display: block; font-variant-numeric: tabular-nums; }
.meal-detail-list { display: grid; gap: var(--space-8); margin: 0; padding-inline-start: var(--space-24); overflow-wrap: anywhere; white-space: pre-wrap; }
</style>
