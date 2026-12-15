<script setup lang="ts">
import { computed } from 'vue'
import type { MealDetailAnswer, MealDetailKind, MealInput } from '../../core/types'
import { mealLabel } from './mealTypes'
import { mealDetailLabels, mealReviewQuestions, unknownMealDetail } from './mealReview'

const props = defineProps<{
  input: MealInput
  details: MealDetailAnswer[]
  busy: boolean
  error: string
}>()
const emit = defineEmits<{ change: [answers: MealDetailAnswer[]]; confirm: []; save: [] }>()

const review = computed(() => {
  const questions = mealReviewQuestions(props.input.rows)
  return props.input.rows.map((row, index) => ({ ...row, questions: questions.filter(({ rowIndex }) => rowIndex === index) }))
})

function selected(rowIndex: number, kind: MealDetailKind) {
  return props.details.find((item) => item.rowIndex === rowIndex && item.kind === kind)?.answer ?? ''
}

function setDetail(rowIndex: number, kind: MealDetailKind, answer: string) {
  const remaining = props.details.filter((item) => item.rowIndex !== rowIndex || item.kind !== kind)
  emit('change', answer ? [...remaining, { rowIndex, kind, answer }] : remaining)
}

function choosePreset(rowIndex: number, kind: MealDetailKind, event: Event) {
  const select = event.target as HTMLSelectElement
  setDetail(rowIndex, kind, select.value)
  select.value = ''
}
</script>

<template>
  <form class="meal-review" aria-labelledby="meal-editor-heading" @submit.prevent>
    <div class="review-intro">
      <p class="review-context"><time :datetime="input.date">{{ input.date }}</time> · {{ mealLabel(input.mealType) }}</p>
      <p class="section-subtitle">核对细节免费。可按记得的情况补充，留空时按「不清楚」估算。</p>
    </div>

    <fieldset class="review-fields" :disabled="busy">
      <section v-for="(row, index) in review" :key="index" class="review-item" :aria-labelledby="'review-food-' + index">
        <h3 :id="'review-food-' + index">{{ row.food }}</h3>
        <dl class="review-original">
          <div v-if="row.amount.trim()"><dt>已填份量</dt><dd>{{ row.amount }}</dd></div>
          <div v-if="row.note.trim()"><dt>已填备注</dt><dd>{{ row.note }}</dd></div>
        </dl>
        <div v-for="question in row.questions" :key="question.kind" class="review-question">
          <label class="field" :for="'review-' + index + '-' + question.kind">{{ question.label }}</label>
          <div class="answer-controls">
            <div class="field">
              <input :id="'review-' + index + '-' + question.kind" maxlength="300"
                :value="selected(index, question.kind)" :placeholder="question.example"
                @input="setDetail(index, question.kind, ($event.target as HTMLInputElement).value)" />
            </div>
            <div class="field answer-presets">
              <select :aria-label="row.food + '的' + mealDetailLabels[question.kind] + '常见选项'"
                @change="choosePreset(index, question.kind, $event)">
                <option value="" disabled selected>常见选项</option>
                <option v-for="preset in question.presets" :key="preset" :value="preset">{{ preset }}</option>
                <option :value="unknownMealDetail">{{ unknownMealDetail }}</option>
              </select>
            </div>
          </div>
        </div>
      </section>
    </fieldset>

    <div class="review-footer">
      <p class="section-subtitle">确认后，应用会在已开启云端 AI 且联网时提交一次整餐估算，沿用当前 AI 额度设置。</p>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
      <div class="review-actions">
        <button type="button" class="button primary" :disabled="busy" @click="emit('confirm')">确认并估算</button>
        <button type="button" class="button secondary" :disabled="busy" @click="emit('save')">仅保存</button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.meal-review, .review-fields, .review-footer { display: grid; gap: var(--space-12); min-width: 0; }
.review-intro { display: grid; gap: var(--space-8); }
.review-context { font-weight: 700; font-variant-numeric: tabular-nums; }
.review-fields { padding: 0; border: 0; margin: 0; }
.review-item {
  display: grid;
  gap: var(--space-12);
  padding: clamp(.75rem, 4vw, 1.25rem);
  background: var(--white);
  border-radius: var(--radius);
  overflow-wrap: anywhere;
}
.review-item h3 { font-size: 1.2rem; }
.review-original, .review-question { display: grid; gap: var(--space-4); }
.review-original:empty { display: none; }
.review-original div { display: flex; flex-wrap: wrap; gap: 0 var(--space-8); }
.review-original dt { color: var(--muted); font-size: .9rem; }
.review-original dd { min-width: 0; white-space: pre-wrap; }
.answer-controls { display: flex; flex-wrap: wrap; gap: var(--space-8); }
.answer-controls > .field:first-child { flex: 1 1 min(100%, 9rem); }
.answer-controls :is(input, select) { background: var(--page); }
.answer-presets select { width: 7rem; max-width: 100%; padding-inline: .625rem; }
.review-actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 7rem), 1fr));
  gap: var(--space-8);
}
</style>
