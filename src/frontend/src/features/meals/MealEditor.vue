<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { newId } from '../../core/client'
import type { MealInput } from '../../core/types'
import { hasMealRowContent } from './mealDrafts'
import { mealTypes } from './mealTypes'

const props = defineProps<{
  date: string
  today: string
  draft?: MealInput
  busy?: boolean
  saveError?: string
}>()
const emit = defineEmits<{ save: [input: MealInput]; change: [input: MealInput] }>()

function blankRow() {
  return { id: newId(), food: '', amount: '', note: '' }
}

const initial = props.draft
const date = ref(initial?.date ?? props.date)
const type = ref(initial?.mealType ?? 'lunch')
const rows = ref(initial?.rows.length ? initial.rows.map((row) => ({ id: newId(), ...row })) : [blankRow()])
const invalidFood = ref('')

watch([date, type, rows], () => {
  emit('change', {
    date: date.value, mealType: type.value, rows: rows.value.map(({ food, amount, note }) => ({ food, amount, note })),
  })
}, { deep: true, flush: 'sync' })

async function focusFood(id: string) {
  await nextTick()
  document.getElementById('meal-food-' + id)?.focus()
}

function addRow() {
  const row = blankRow()
  rows.value.push(row)
  void focusFood(row.id)
}

function removeRow(index: number) {
  const [removed] = rows.value.splice(index, 1)
  if (invalidFood.value === removed?.id) invalidFood.value = ''
  const neighbor = rows.value[Math.min(index, rows.value.length - 1)]
  if (neighbor) void focusFood(neighbor.id)
}

function submit() {
  if (props.busy) return
  const filledRows = rows.value.filter(hasMealRowContent)
  const missingFood = filledRows.find(({ food }) => !food.trim()) ?? (filledRows.length ? undefined : rows.value[0])
  if (missingFood) {
    invalidFood.value = missingFood.id
    void focusFood(missingFood.id)
    return
  }
  invalidFood.value = ''
  const mealRows = filledRows.map(({ food, amount, note }) => ({ food, amount, note }))
  emit('save', { date: date.value, mealType: type.value, rows: mealRows })
}
</script>

<template>
  <form class="meal-form" aria-labelledby="meal-editor-heading" @submit.prevent="submit">
    <fieldset class="meal-form-fields" :disabled="busy">
      <div class="field-grid">
        <label class="field">日期
          <input v-model="date" type="date" :max="today" required />
        </label>
        <label class="field">餐次
          <select v-model="type">
            <option v-for="mealType in mealTypes" :key="mealType.value" :value="mealType.value">{{ mealType.label }}</option>
          </select>
        </label>
      </div>

      <div v-for="(row, index) in rows" :key="row.id" class="meal-fields" role="group" :aria-label="'第 ' + (index + 1) + ' 项食物'">
        <div class="food-field">
          <label class="field">食物或饮品
            <textarea :id="'meal-food-' + row.id" v-model="row.food" rows="1" maxlength="300" placeholder="例如 豆奶"
              :aria-invalid="invalidFood === row.id || undefined"
              :aria-describedby="invalidFood === row.id ? 'meal-food-error' : undefined"
              @input="invalidFood === row.id && (invalidFood = '')"></textarea>
          </label>
          <span v-if="invalidFood === row.id" id="meal-food-error" class="error-text" role="alert">请输入食物或饮品名称。</span>
        </div>
        <label class="field"><span>大致份量 <small>可选</small></span>
          <textarea v-model="row.amount" rows="1" maxlength="300" placeholder="例如 半瓶"></textarea>
        </label>
        <label class="field notes-field"><span>备注 <small>可选</small></span>
          <textarea v-model="row.note" rows="2" maxlength="3000" placeholder="例如 包装规格、做法"></textarea>
        </label>
        <button v-if="rows.length > 1" type="button" class="button ghost danger remove-row"
          :aria-label="'移除第 ' + (index + 1) + ' 项食物'" @click="removeRow(index)">移除此项</button>
      </div>

      <button v-if="rows.length < 30" type="button" class="button ghost add-food" @click="addRow">
        <span aria-hidden="true">＋</span>添加食物
      </button>
    </fieldset>

    <p v-if="saveError" class="error-text" role="alert">{{ saveError }}</p>
    <div class="actions actions-fill">
      <button type="submit" class="button primary" :disabled="busy">核对细节</button>
    </div>
  </form>
</template>

<style scoped>
.meal-form, .meal-form-fields { display: grid; gap: var(--space-12); }
.meal-form-fields { margin: 0; min-width: 0; padding: 0; border: 0; }
.meal-fields {
  display: grid;
  gap: var(--space-12);
  align-items: start;
  padding: clamp(.75rem, 4vw, 1rem);
  border-radius: var(--radius);
  background: var(--white);
}
.meal-fields .field { gap: var(--space-4); }
.meal-fields small { color: var(--muted); font-size: .8125rem; }
.meal-fields textarea { max-block-size: 11rem; resize: none; field-sizing: content; background: var(--page); }
.meal-fields .notes-field textarea { min-block-size: max(var(--touch-target), 3.75rem); }
.food-field { display: grid; min-width: 0; gap: .25rem; }
.remove-row { justify-self: end; }
.add-food { justify-self: start; padding-inline: var(--space-8); }
@media (min-width: 36rem) {
  .meal-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .notes-field, .remove-row { grid-column: 1 / -1; }
}
</style>
