<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { client, newId } from '../../core/client'
import type { MealData, MealDetailAnswer, MealInput } from '../../core/types'
import { useUpdateGuard } from '../../platform/updates'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import CloudAiConsent from '../coach/CloudAiConsent.vue'
import { moveDate } from '../records/localDate'
import { addRanges, isMealRanges } from '../records/nutrition'
import { profileId, type Profile } from '../records/types'
import MealCard from './MealCard.vue'
import MealEditor from './MealEditor.vue'
import MealReview from './MealReview.vue'
import MealNutritionSummary from './MealNutritionSummary.vue'
import { loadMealDraft, mealContentsChanged, saveMealDraft, type MealEditorContents, type MealEditorDraft } from './mealDrafts'
import { collectMealDetails } from './mealReview'
import { mealTypes } from './mealTypes'

const props = withDefaults(defineProps<{ today: string; visible?: boolean }>(), { visible: true })
const emit = defineEmits<{ coach: []; wallet: [] }>()

const userId = client.state.session?.userId ?? ''
const resetGeneration = client.state.resetGeneration
const currentAccount = () => client.state.session?.userId === userId && client.state.resetGeneration === resetGeneration
function restoreDraft() {
  const draft = loadMealDraft(userId)
  if (draft && draft.draftId && client.state.savedMealDrafts.get(draft.id) === draft.draftId) {
    saveMealDraft(userId)
    return undefined
  }
  if (draft && !draft.draftId && !draft.existing) {
    const recorded = client.get<MealData>('meal', draft.id)?.data
    if (recorded && recorded.date === draft.input.date && recorded.mealType === draft.input.mealType &&
      recorded.rows.length === draft.input.rows.length && recorded.rows.every(({ food, amount, note }, index) => {
        const row = draft.input.rows[index]
        return food === row.food && amount === row.amount && note === row.note
      })) {
      const savedDetails = collectMealDetails(recorded.rows, recorded.reviewDetails ?? recorded.confirmation?.details ?? [], false)
      const draftDetails = collectMealDetails(draft.input.rows, draft.details ?? [], false)
      if (savedDetails.length === draftDetails.length && savedDetails.every(({ rowIndex, kind, answer }, index) => {
        const detail = draftDetails[index]
        return rowIndex === detail.rowIndex && kind === detail.kind && answer === detail.answer
      })) {
        saveMealDraft(userId)
        return undefined
      }
    }
  }
  return draft
}
const savedDraft = restoreDraft()
const savedMeal = savedDraft?.existing ? client.get<MealData>('meal', savedDraft.id)?.data : undefined
const selectedDate = ref(savedDraft?.input.date || props.today)
const dateLabel = computed(() => {
  const [year, month, day] = selectedDate.value.split('-').map(Number)
  return `${year}年${month}月${day}日`
})
const editing = ref<MealEditorDraft | undefined>(savedDraft && {
  ...savedDraft,
  baseRevision: savedDraft.baseRevision ?? savedMeal?.revision ?? 0,
  baseline: savedDraft.baseline ?? (savedMeal && (savedDraft.baseRevision ?? savedMeal.revision) === savedMeal.revision
    ? mealContents(savedMeal) : undefined),
})
const editorHeading = ref<HTMLElement>()
const addMeal = ref<HTMLButtonElement>()
const exitTrigger = ref<HTMLButtonElement>()
const discardOpen = ref(false)
let editorTrigger: HTMLButtonElement | undefined
const busy = ref(false)
const notice = ref('')
const error = ref('')
const draftUnavailable = ref(false)
useUpdateGuard(() => busy.value ? 'busy' : draftUnavailable.value ? 'draft' : undefined)
const profile = computed(() => client.get<Profile>('profile', profileId)?.data)
const target = computed(() => {
  const ranges = profile.value?.nutritionTarget?.ranges
  return isMealRanges(ranges) ? ranges : undefined
})
const meals = computed(() => client.list<MealData>('meal')
  .filter(({ data }) => data.date === selectedDate.value)
  .sort((a, b) => mealTypes.findIndex(({ value }) => value === a.data.mealType)
    - mealTypes.findIndex(({ value }) => value === b.data.mealType)))
const estimating = computed(() => meals.value.some(({ data }) =>
  data.status === 'pending' || data.status === 'confirmed_pending'))

const estimates = computed(() => meals.value.flatMap(({ data }) => {
  const ranges = data.estimate?.ranges
  return (data.status === 'estimated' || data.status === 'needs_answers') && isMealRanges(ranges) ? [ranges] : []
}))
const total = computed(() => estimates.value.length ? addRanges(estimates.value) : undefined)
const preliminary = computed(() => meals.value.filter(({ data }) => data.status === 'needs_answers' && isMealRanges(data.estimate?.ranges)).length)
const failed = computed(() => meals.value.filter(({ data }) => ['error', 'quota', 'confirmed_quota'].includes(data.status)).length)
const unestimated = computed(() => meals.value.length - estimates.value.length - failed.value)
const showMealConsent = computed(() => profile.value?.aiConsent !== true && meals.value.some(({ data }) =>
  (data.confirmation || data.legacyEstimationAuthorized) && ['pending', 'confirmed_pending', 'error', 'quota', 'confirmed_quota'].includes(data.status)))

watch(() => props.today, (today, old) => {
  if (selectedDate.value === old && !editing.value) selectedDate.value = today
})
watch(() => props.visible, (visible) => {
  if (!visible) discardOpen.value = false
})

function stepDay(step: number) {
  const next = moveDate(selectedDate.value, step)
  if (next <= props.today) {
    selectedDate.value = next
    notice.value = ''
  }
}

function setDate(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.value && input.value <= props.today) selectedDate.value = input.value
  else input.value = selectedDate.value
  notice.value = ''
}

function openDatePicker(event: MouseEvent) {
  const input = event.currentTarget as HTMLInputElement
  if (!input.showPicker) return
  try {
    input.showPicker()
    event.preventDefault()
  } catch {
    // The input's own picker remains available on WebViews without showPicker support.
  }
}

function mealContents(meal: MealData): MealEditorContents {
  return {
    input: { date: meal.date, mealType: meal.mealType, rows: meal.rows.map(({ food, amount, note }) => ({
      food, amount: amount ?? '', note: note ?? '',
    })) },
    details: meal.reviewDetails ?? meal.confirmation?.details,
  }
}

async function openEditor(trigger: HTMLButtonElement, id = newId(), meal?: MealData, reviewing = false) {
  if (!currentAccount()) return
  editorTrigger = trigger
  const baseline = meal ? mealContents(meal) : { input: { date: selectedDate.value, mealType: 'lunch', rows: [] } }
  editing.value = {
    ...baseline, baseline, id, existing: Boolean(meal), draftId: newId(), baseRevision: meal?.revision ?? 0, reviewing,
    reviewedRows: meal ? baseline.input.rows : undefined,
  }
  notice.value = ''
  error.value = ''
  if (reviewing) persistDraft()
  await focusEditor()
}

async function focusEditor() {
  await nextTick()
  if (!props.visible || !currentAccount()) return
  window.scrollTo({ top: 0 })
  editorHeading.value?.focus({ preventScroll: true })
}

function requestEditorExit() {
  const draft = editing.value
  if (!draft || busy.value || !currentAccount()) return
  if (!draft.baseline || mealContentsChanged(draft, draft.baseline)) discardOpen.value = true
  else void cancelEditor()
}

async function cancelEditor() {
  if (busy.value || !currentAccount()) return
  discardOpen.value = false
  saveMealDraft(userId)
  draftUnavailable.value = false
  editing.value = undefined
  await nextTick()
  const trigger = editorTrigger ?? addMeal.value
  trigger?.focus()
  editorTrigger = undefined
}

function persistDraft() {
  if (!editing.value || !currentAccount()) return
  editing.value.draftId ??= newId()
  draftUnavailable.value = !saveMealDraft(userId, editing.value)
}

function saveDraft(input: MealInput) {
  if (!editing.value) return
  editing.value.input = input
  persistDraft()
}

async function preview(input: MealInput) {
  const entry = editing.value
  if (!entry) return
  entry.details = (entry.details ?? []).filter(({ rowIndex }) => {
    const before = entry.reviewedRows?.[rowIndex]
    const after = input.rows[rowIndex]
    return before && after && before.food === after.food && before.amount === after.amount && before.note === after.note
  })
  entry.input = input
  entry.reviewedRows = input.rows
  entry.reviewing = true
  error.value = ''
  persistDraft()
  await focusEditor()
}

async function editAgain() {
  if (!editing.value || busy.value) return
  editing.value.reviewing = false
  error.value = ''
  persistDraft()
  await focusEditor()
}

function changeDetails(answers: MealDetailAnswer[]) {
  if (!editing.value) return
  editing.value.details = answers
  persistDraft()
}

async function save(confirm: boolean) {
  const entry = editing.value
  if (!entry?.reviewing || busy.value || !currentAccount()) return
  const { input } = entry
  const details = collectMealDetails(input.rows, entry.details ?? [], confirm)
  if (confirm) {
    const task = ['meal', 'basic', {
      mealId: entry.id, revision: (entry.baseRevision ?? 0) + 1,
      mealType: input.mealType, rows: input.rows, confirmation: { details },
    }]
    if (new TextEncoder().encode(JSON.stringify(task)).length > 65_536) {
      error.value = '这餐的文字超过估算容量。可以缩短备注后估算，或先保存原文。'
      return
    }
  }
  busy.value = true
  error.value = ''
  try {
    const context = { expectedRevision: entry.baseRevision, userId, draftId: entry.draftId ??= newId(), resetGeneration }
    if (confirm) await client.confirmMeal(entry.id, input, { details }, context)
    else await client.saveMeal(entry.id, input, details, context)
    if (!currentAccount()) return
    saveMealDraft(userId)
    draftUnavailable.value = false
    selectedDate.value = input.date
    notice.value = confirm ? '这餐已确认，估算进度会显示在餐食记录中。' : '餐食已保存。你可以稍后核对并估算。'
    editing.value = undefined
    await nextTick()
    document.getElementById('meal-heading-' + entry.id)?.focus()
    editorTrigger = undefined
  } catch {
    persistDraft()
    error.value = '餐食暂时无法保存。原文已保留。若已在其他页面更新，请返回查看最新记录。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page meals-page" :data-feedback-activity="estimating ? 'meal_estimate' : 'idle'">
    <section v-if="editing" class="editor-panel" :data-feedback-activity="editing.reviewing ? 'meal_review' : 'meal_edit'"
      aria-labelledby="meal-editor-heading">
      <header class="editor-header">
        <button v-if="editing.reviewing" type="button" class="button ghost editor-back" :disabled="busy" @click="editAgain">
          <AppIcon name="chevron-left" /> 返回修改
        </button>
        <button v-else ref="exitTrigger" type="button" class="button ghost editor-back" :disabled="busy" @click="requestEditorExit">
          <AppIcon name="chevron-left" /> 返回餐食记录
        </button>
        <h1 id="meal-editor-heading" ref="editorHeading" tabindex="-1">{{ editing.reviewing ? '核对本餐' : editing.existing ? '修改餐食' : '添加餐食' }}</h1>
      </header>
      <p v-if="draftUnavailable" class="error-text" role="status">这份草稿暂时只留在页面上。请保存餐食后再离开应用。</p>
      <MealReview v-if="editing.reviewing" :input="editing.input" :details="editing.details ?? []" :busy="busy"
        :error="error" @change="changeDetails" @confirm="save(true)" @save="save(false)" />
      <MealEditor v-else :key="editing.id" :date="selectedDate" :today="today" :busy="busy"
        :draft="editing.input" :save-error="error" @save="preview" @change="saveDraft" />
    </section>

    <div v-show="!editing" class="meal-overview">
      <header class="meals-header">
        <h1>餐食记录</h1>
        <button ref="addMeal" type="button" class="button primary add-meal" @click="openEditor($event.currentTarget as HTMLButtonElement)">
          <span class="meal-plus" aria-hidden="true"></span>记一餐
        </button>
      </header>
      <div class="date-controls" role="group" aria-label="选择记录日期">
        <button type="button" class="button ghost day-step" aria-label="前一天" @click="stepDay(-1)">
          <span class="day-arrow previous" aria-hidden="true"></span>
        </button>
        <label class="field date-field">
          <span class="date-preview" aria-hidden="true">
            <AppIcon name="calendar" />
            <time :datetime="selectedDate">{{ dateLabel }}</time>
          </span>
          <input class="date-picker" :value="selectedDate" type="date" :max="today" aria-label="餐食日期" required
            @change="setDate" @click="openDatePicker" />
        </label>
        <button type="button" class="button ghost day-step" aria-label="后一天" :disabled="selectedDate >= today" @click="stepDay(1)">
          <span class="day-arrow" aria-hidden="true"></span>
        </button>
      </div>

      <MealNutritionSummary :intake="total" :target="target" :previous-day="selectedDate !== today"
        :meals="meals.length" :estimated="estimates.length" :preliminary="preliminary" :unestimated="unestimated" :failed="failed"
        @coach="emit('coach')" />

      <div class="meal-log">
        <h2>当日餐食</h2>

        <p v-if="notice" role="status" class="success-text">{{ notice }}</p>
        <CloudAiConsent v-if="showMealConsent" />
        <p v-if="!meals.length" class="meal-empty"><AppIcon name="meals" />这天还没有餐食记录。</p>

        <MealCard v-for="entry in meals" :id="entry.id" :key="entry.id" :meal="entry.data" :visible="visible && !editing"
          @edit="openEditor($event, entry.id, entry.data)" @review="openEditor($event, entry.id, entry.data, true)" @wallet="emit('wallet')" />
      </div>
    </div>
    <BottomSheet :open="visible && discardOpen" title="放弃未保存的修改？" heading-id="meal-discard-heading"
      :return-focus="exitTrigger" centered @close="discardOpen = false">
      <p class="section-subtitle">这次修改还没有保存。</p>
      <div class="actions actions-fill">
        <button type="button" class="button primary" @click="discardOpen = false">继续编辑</button>
        <button type="button" class="button ghost danger" @click="cancelEditor">放弃修改</button>
      </div>
    </BottomSheet>
  </div>
</template>

<style scoped>
.meals-page, .meal-overview { display: grid; gap: var(--space-16); min-inline-size: 0; }
.meals-page h1 { font-size: clamp(1.8rem, 7.3vw, 2.8rem); overflow-wrap: anywhere; }
.meals-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-8) var(--space-12);
}
.add-meal { border-radius: .75rem; }
.meal-plus {
  display: grid;
  place-items: center;
  inline-size: 1rem;
  block-size: 1rem;
}
.meal-plus::before, .meal-plus::after {
  grid-area: 1 / 1;
  inline-size: .75rem;
  block-size: 2px;
  border-radius: 2px;
  background: currentColor;
  content: "";
}
.meal-plus::after { transform: rotate(90deg); }
.date-controls {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-4);
  border-radius: .75rem;
  background: var(--surface-tint);
}
.day-step { padding: 0; }
.day-arrow {
  width: .55rem;
  height: .55rem;
  border: solid currentColor;
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(-45deg);
}
.day-arrow.previous { transform: rotate(135deg); }
.date-field { position: relative; cursor: pointer; }
.date-preview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--space-4) var(--space-8);
  min-height: var(--touch-target);
  padding: var(--space-4);
  color: var(--teal);
  font-size: 1rem;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.date-preview .app-icon { inline-size: 1.125rem; block-size: 1.125rem; }
.date-preview time { min-width: 0; text-wrap: balance; }
.date-picker { position: absolute; inset: 0; height: 100%; opacity: 0; cursor: pointer; }
.date-picker::-webkit-calendar-picker-indicator { position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; opacity: 0; cursor: pointer; }
.date-picker:focus-visible { opacity: 1; }
.date-picker:focus-visible::-webkit-calendar-picker-indicator { position: static; width: 1rem; height: 1rem; opacity: 1; }
.meal-log { display: grid; gap: var(--space-12); padding-block-start: var(--space-4); }
.meal-empty {
  display: flex;
  align-items: center;
  gap: var(--space-8);
  min-height: 3.5rem;
  padding: var(--space-8) 0;
  color: var(--muted);
}
.meal-empty .app-icon { flex: none; color: var(--teal); }
.editor-panel, .editor-header { display: grid; gap: var(--space-12); min-inline-size: 0; }
.editor-header { gap: var(--space-4); }
.editor-back { justify-self: start; margin-inline-start: -.5rem; padding-inline: .5rem; }
.editor-back .app-icon { inline-size: 1rem; block-size: 1rem; }
</style>
