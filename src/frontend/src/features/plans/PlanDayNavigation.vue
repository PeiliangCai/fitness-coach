<script setup lang="ts">
import { computed, useId } from 'vue'
import AppIcon from '../../ui/AppIcon.vue'
import type { PlanDay } from '../records/types'
import { maxInlineDayChoices, planDayType, retainedDayIndex } from './planPresentation'

const selected = defineModel<number>({ required: true })
const props = defineProps<{
  days: readonly PlanDay[]
  retainedDay?: PlanDay
  currentDayIndex?: number
  lockedDayCount?: number
  invalidDays?: readonly boolean[]
  disabled?: boolean
  controls?: string
  labelledBy?: string
}>()

const labelId = useId()
const options = computed(() => {
  const entries = props.days.map((day, index) => ({ day, index }))
  return props.retainedDay ? [{ day: props.retainedDay, index: retainedDayIndex }, ...entries] : entries
})
const selectedPosition = computed(() => options.value.findIndex(({ index }) => index === selected.value))
const hasReviewDays = computed(() => props.invalidDays?.some(Boolean))

function label(day: PlanDay, index: number) {
  const number = index === retainedDayIndex ? '保留日' : `第 ${index + 1} 天`
  const current = index === props.currentDayIndex ? ' · 当前进度' : ''
  const locked = index >= 0 && index < (props.lockedDayCount ?? 0) ? ' · 已保留原安排' : ''
  const invalid = props.invalidDays?.[index] ? ' · 需检查' : ''
  return `${number} · ${day.title.trim() || planDayType(day) + '日'}${current}${locked}${invalid}`
}

function go(offset: number) {
  const option = options.value[selectedPosition.value + offset]
  if (option) selected.value = option.index
}
</script>

<template>
  <div v-if="options.length > 1 || hasReviewDays" class="day-navigation">
    <div v-if="options.length > 1 && (!labelledBy || hasReviewDays || $slots.action)" class="navigation-heading">
      <span v-if="!labelledBy" :id="labelId">选择日程</span>
      <span v-if="hasReviewDays" class="navigation-review"><AppIcon name="alert" /> 有日程需检查</span>
      <slot name="action" />
    </div>
    <div v-if="options.length > 1 && options.length <= maxInlineDayChoices" role="group"
      :aria-labelledby="labelledBy || labelId" class="day-buttons">
      <button v-for="{ day, index } in options" :key="index" type="button" class="day-button"
        :aria-label="label(day, index)" :aria-current="index === currentDayIndex ? 'step' : undefined"
        :aria-pressed="index === selected" :aria-controls="controls" :disabled="disabled" @click="selected = index">
        <span v-if="index === retainedDayIndex" class="day-short-label">保留日</span>
        <template v-else>
          <span class="day-button-number">{{ index + 1 }}</span>
          <span v-if="day.type === 'rest'" class="day-short-label">休</span>
        </template>
        <AppIcon v-if="invalidDays?.[index]" name="alert" class="day-review-icon" />
      </button>
    </div>
    <div v-else-if="options.length > maxInlineDayChoices" class="day-select">
      <button type="button" class="button secondary day-skip" aria-label="上一天"
        :aria-controls="controls" :disabled="disabled || selectedPosition <= 0" @click="go(-1)">
        <AppIcon name="chevron-left" />
      </button>
      <div class="field">
        <select :value="selected" :aria-labelledby="labelledBy || labelId" :aria-controls="controls" :disabled="disabled"
          @change="selected = Number(($event.target as HTMLSelectElement).value)">
          <option v-for="{ day, index } in options" :key="index" :value="index">{{ label(day, index) }}</option>
        </select>
      </div>
      <button type="button" class="button secondary day-skip" aria-label="下一天"
        :aria-controls="controls" :disabled="disabled || selectedPosition >= options.length - 1" @click="go(1)">
        <AppIcon name="chevron-right" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.day-navigation { display: grid; min-inline-size: 0; gap: var(--space-8); }
.navigation-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4) var(--space-12);
  color: var(--muted);
  font-size: .875rem;
  font-weight: 700;
}
.navigation-review { display: inline-flex; align-items: center; gap: var(--space-4); color: var(--danger); }
.navigation-review .app-icon, .day-review-icon { inline-size: 1rem; block-size: 1rem; flex: none; }
.day-buttons {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--touch-target)), 1fr));
  gap: var(--space-8);
}
.day-button {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  min-block-size: var(--touch-target);
  min-inline-size: 0;
  padding: var(--space-4);
  gap: var(--space-4);
  border: 1px solid var(--line-strong);
  border-radius: .625rem;
  background: var(--white);
  color: var(--ink);
}
.day-button[aria-pressed="true"] { border-color: var(--teal); background: var(--teal-soft); color: var(--teal); }
.day-button[aria-current="step"] { box-shadow: inset 0 -3px var(--accent-dark); }
.day-button:enabled:active { background: var(--teal-pressed); }
.day-button-number { font: 600 1.5rem/1 var(--font-numeric); font-variant-numeric: tabular-nums; }
.day-short-label { font-size: .82rem; font-weight: 700; }
.day-review-icon { color: var(--danger); }
.day-select { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--space-8); }
.day-select select { text-overflow: ellipsis; }
.day-skip { min-inline-size: var(--touch-target); padding: var(--space-4); }
</style>
