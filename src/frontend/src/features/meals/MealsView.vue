<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { client, newId } from '../../core/client'
import type { MealData, MealInput } from '../../core/types'
import NutritionRanges from '../../ui/NutritionRanges.vue'
import CloudAiConsent from '../coach/CloudAiConsent.vue'
import { displayDate, moveDate } from '../records/localDate'
import { addRanges, isMealRanges } from '../records/nutrition'
import { profileId, type Profile } from '../records/types'
import { errorMessage } from '../records/validation'
import MealCard from './MealCard.vue'
import MealEditor from './MealEditor.vue'
import { mealTypes } from './mealTypes'

const props = defineProps<{ today: string }>()
const emit = defineEmits<{ coach: []; wallet: [] }>()

const selectedDate = ref(props.today)
const editing = ref<{ id: string; meal?: MealData }>()
const editorHeading = ref<HTMLElement>()
const busy = ref(false)
const notice = ref('')
const error = ref('')
const profile = computed(() => client.get<Profile>('profile', profileId)?.data)
const target = computed(() => profile.value?.nutritionTarget)
const meals = computed(() => client.list<MealData>('meal')
  .filter(({ data }) => data.date === selectedDate.value)
  .sort((a, b) => mealTypes.findIndex(({ value }) => value === a.data.mealType)
    - mealTypes.findIndex(({ value }) => value === b.data.mealType)))

const estimates = computed(() => meals.value.flatMap(({ data }) => {
  const ranges = data.estimate?.ranges
  return (data.status === 'estimated' || data.status === 'needs_answers') && isMealRanges(ranges) ? [ranges] : []
}))
const total = computed(() => estimates.value.length ? addRanges(estimates.value) : undefined)

watch(() => props.today, (today, old) => {
  if (selectedDate.value === old && !editing.value) selectedDate.value = today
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

async function openEditor(id = newId(), meal?: MealData) {
  editing.value = { id, meal }
  notice.value = ''
  error.value = ''
  await nextTick()
  editorHeading.value?.focus()
  editorHeading.value?.scrollIntoView({ block: 'start' })
}

async function save(input: MealInput) {
  if (!editing.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await client.saveMeal(editing.value.id, input)
    selectedDate.value = input.date
    notice.value = '餐食已保存。'
    editing.value = undefined
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page">
    <div class="page-heading">
      <p class="page-date">{{ displayDate(selectedDate, true) }}</p>
      <h1>餐食记录</h1>
    </div>

    <section class="card" aria-label="每日餐食营养">
      <div class="section-head"><h2>当天营养</h2><span class="badge">{{ estimates.length }} / {{ meals.length }} 餐已估算</span></div>
      <div class="date-controls" aria-label="选择记录日期">
        <button type="button" class="button secondary" aria-label="前一天" :disabled="!!editing" @click="stepDay(-1)">‹</button>
        <label class="field">
          <input :value="selectedDate" type="date" :max="today" aria-label="餐食日期" required :disabled="!!editing"
            @change="setDate" />
        </label>
        <button type="button" class="button secondary" aria-label="后一天" :disabled="selectedDate >= today || !!editing" @click="stepDay(1)">›</button>
      </div>
      <NutritionRanges :ranges="total" :target="target?.ranges" />
      <p v-if="meals.some(({ data }) => data.status === 'needs_answers')" class="section-subtitle">累计包含待确认餐食的初步估算。</p>
      <div class="actions">
        <button type="button" class="button solid" :disabled="!!editing" @click="openEditor()">＋ 记一餐</button>
        <button type="button" class="button secondary" @click="emit('coach')">{{ target ? '调整每日营养目标' : '制定每日营养目标' }}</button>
      </div>
    </section>

    <section v-if="editing" class="card">
      <h2 ref="editorHeading" tabindex="-1" class="editor-heading">{{ editing.meal ? '修改餐食' : '这餐吃了什么' }}</h2>
      <MealEditor :key="editing.id" :date="selectedDate" :today="today" :meal="editing.meal" :busy="busy"
        @save="save" @cancel="editing = undefined" />
      <p v-if="error" role="alert" class="error-text">{{ error }}</p>
    </section>

    <p v-if="notice" role="status" class="success-text">{{ notice }}</p>
    <CloudAiConsent v-if="profile?.aiConsent !== true && meals.some(({ data }) => data.status === 'pending')" />
    <section v-if="!meals.length && !editing" class="card empty">
      <h2>这天还没有餐食记录</h2>
      <p class="muted">可以从食物、份量和备注记下第一餐。</p>
    </section>

    <MealCard v-for="entry in meals" :id="entry.id" :key="entry.id" :meal="entry.data"
      @edit="openEditor(entry.id, entry.data)" @wallet="emit('wallet')" />
  </div>
</template>

<style scoped>
.date-controls { display: grid; align-items: center; grid-template-columns: 45px minmax(0, 1fr) 45px; gap: 8px; }
.date-controls button { font-size: 1.2rem; }
.editor-heading { scroll-margin-top: 10px; }
</style>
