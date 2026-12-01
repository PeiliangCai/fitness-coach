<script setup lang="ts">
import { ref } from 'vue'
import { newId } from '../../core/client'
import type { MealData, MealInput, MealRow } from '../../core/types'
import { mealTypes } from './mealTypes'

const props = defineProps<{ date: string; today: string; meal?: MealData; busy?: boolean }>()
const emit = defineEmits<{ save: [input: MealInput]; cancel: [] }>()

function blankRow() {
  return { id: newId(), food: '', amount: '', note: '' }
}

const date = ref(props.meal?.date ?? props.date)
const type = ref(props.meal?.mealType ?? 'lunch')
const rows = ref(props.meal?.rows.map((row) => ({ id: newId(), ...row })) ?? [blankRow()])
const error = ref('')

function submit() {
  error.value = ''
  const mealRows: MealRow[] = rows.value
    .map(({ food, amount, note }) => ({ food, amount, note }))
    .filter(({ food, amount, note }) => food.trim() || amount.trim() || note.trim())
  if (!mealRows.length || mealRows.some(({ food }) => !food.trim())) {
    error.value = '请为每个已填写的项目注明食物或饮品。'
    return
  }
  emit('save', { date: date.value, mealType: type.value, rows: mealRows })
}
</script>

<template>
  <form class="stack" @submit.prevent="submit">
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

    <div class="meal-input" :class="{ 'meal-input-single': rows.length === 1 }" role="group" aria-label="这餐吃了什么">
      <div class="meal-edit-row meal-edit-heading" aria-hidden="true">
        <span>食物 / 饮品</span><span>约吃了多少</span><span>备注</span><span></span>
      </div>
      <div v-for="(row, index) in rows" :key="row.id" class="meal-edit-row">
        <textarea v-model="row.food" rows="2" placeholder="例如 豆奶" :aria-label="'第 ' + (index + 1) + ' 行食物或饮品'"></textarea>
        <textarea v-model="row.amount" rows="2" placeholder="半瓶" :aria-label="'第 ' + (index + 1) + ' 行约吃了多少'"></textarea>
        <textarea v-model="row.note" rows="2" placeholder="可填包装、做法" :aria-label="'第 ' + (index + 1) + ' 行备注'"></textarea>
        <button v-if="rows.length > 1" type="button" class="button ghost danger remove-row"
          :aria-label="'移除第 ' + (index + 1) + ' 行'" @click="rows.splice(index, 1)">×</button>
      </div>
    </div>

    <button type="button" class="button secondary" @click="rows.push(blankRow())">＋ 添加食物</button>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <p v-else class="section-subtitle">{{ meal ? '保存修订后，按更新后的整餐估算。' : '原话先存到本机。开启云端 AI 后，会在联网时自动估算。' }}</p>
    <div class="actions actions-fill">
      <button type="submit" class="button solid" :disabled="busy">{{ busy ? '正在保存…' : '保存餐食' }}</button>
      <button type="button" class="button secondary" :disabled="busy" @click="emit('cancel')">取消</button>
    </div>
  </form>
</template>

<style scoped>
.meal-input { display: grid; gap: 6px; }
.meal-edit-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, .85fr) minmax(0, 1.18fr) 42px; gap: 5px; align-items: start; }
.meal-input-single .meal-edit-row { grid-template-columns: minmax(0, 1fr) minmax(0, .85fr) minmax(0, 1.18fr); }
.meal-input-single .meal-edit-heading > span:last-child { display: none; }
.meal-edit-heading { font-size: .7rem; font-weight: 750; color: var(--muted); }
.meal-input textarea { padding: 7px; }
.remove-row { width: 42px; position: relative; padding: 0; font-size: 1.35rem; }
</style>
