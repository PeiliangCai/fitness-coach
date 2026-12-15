<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import type { PlanDay, PlanTemplate } from '../records/types'
import PlanDayHeading from './PlanDayHeading.vue'
import PlanDayNavigation from './PlanDayNavigation.vue'
import PlanDayPreview from './PlanDayPreview.vue'
import { planRounds } from './planSchedule'
import { isLongPlanDay, planDayDetails, retainedDayIndex, type PlanPreviewProgress } from './planPresentation'

const props = withDefaults(defineProps<{
  template: PlanTemplate
  showName?: boolean
  progress?: PlanPreviewProgress
  retainedDay?: PlanDay
}>(), { showName: true })

const id = useId()
const dayId = `${id}-day`
const headingId = `${id}-day-heading`
const navigation = ref<HTMLElement>()
const selectedIndex = ref(props.progress?.currentDayIndex ?? 0)
const retained = computed(() => props.progress?.retainedDay ?? props.retainedDay)
const day = computed(() => selectedIndex.value === retainedDayIndex ? retained.value : props.template.days[selectedIndex.value])
const nextDay = computed(() => props.template.days[selectedIndex.value + 1])
const rounds = computed(() => planRounds(props.template))
const showBackToDays = computed(() => props.template.days.length > 1 || Boolean(retained.value))

watch([() => props.template, () => props.progress?.currentDayIndex], ([, index]) => { selectedIndex.value = index ?? 0 })

function backToDays() {
  const target = navigation.value?.querySelector<HTMLElement>('button[aria-pressed="true"], select')
  target?.focus()
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

async function returnToCurrentDay() {
  if (!props.progress) return
  selectedIndex.value = props.progress.currentDayIndex
  await nextTick()
  backToDays()
}
</script>

<template>
  <div class="stack template-preview">
    <h2 v-if="showName">{{ template.name }}</h2>
    <p v-if="rounds > 1" class="section-subtitle">
      每轮 {{ template.days.length }} 天 · 共 {{ rounds }} 轮（{{ template.days.length * rounds }} 天）
      <template v-if="progress?.currentRound"> · 当前第 {{ progress.currentRound }} 轮</template>
    </p>
    <div v-if="showBackToDays" ref="navigation" class="stack">
      <PlanDayNavigation v-model="selectedIndex" :days="template.days" :retained-day="retained"
        :current-day-index="progress?.currentDayIndex" :controls="dayId">
        <template #action>
          <button v-if="progress" type="button" class="button ghost current-day"
            :disabled="selectedIndex === progress.currentDayIndex" @click="returnToCurrentDay">回到当前日</button>
        </template>
      </PlanDayNavigation>
    </div>
    <section v-if="day" :id="dayId" :key="selectedIndex" class="stack" :aria-labelledby="headingId">
      <PlanDayHeading :index="selectedIndex" :title="day.title" :heading-id="headingId" :rest="day.type === 'rest'">
        <template v-if="selectedIndex === progress?.currentDayIndex">当前进度 · </template>{{ planDayDetails(day) }}
      </PlanDayHeading>
      <p v-if="selectedIndex === retainedDayIndex" class="section-subtitle">完成这一天后，从新安排的第 1 天开始。</p>
      <div v-if="day.type === 'rest'" class="rest-day-note">
        <p>本日没有训练安排。</p>
        <p v-if="nextDay" class="section-subtitle">下一天 · 第 {{ selectedIndex + 2 }} 天 · {{ nextDay.title }}</p>
      </div>
      <PlanDayPreview v-else :day="day" />
      <button v-if="showBackToDays && isLongPlanDay(day)"
        type="button" class="button ghost back-to-days" @click="backToDays">回到选天</button>
    </section>
    <p class="sr-only" role="status">{{ day ? `${selectedIndex === retainedDayIndex ? '保留日' : `第 ${selectedIndex + 1} 天`} · ${day.title}` : '' }}</p>
  </div>
</template>

<style scoped>
.template-preview { min-inline-size: 0; }
.template-preview h2 { overflow-wrap: anywhere; }
.current-day { margin-inline-end: calc(-1 * var(--space-8)); padding-inline: var(--space-8); }
.current-day:disabled { color: var(--muted); opacity: 1; }
.back-to-days { justify-self: start; }
.rest-day-note { padding: var(--space-12); border: 1px solid var(--line); border-radius: .75rem; overflow-wrap: anywhere; }
</style>
