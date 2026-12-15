<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { bundledExerciseCatalog } from '../plans/bundledExerciseCatalog'
import { displayDate, moveDate } from '../records/localDate'
import type { Plan, Workout } from '../records/types'
import { displayTrainingDayTitle, formatTrainingAreas, uniqueTrainingAreas } from './trainingAreas'
import TrainingDaySessions from './TrainingDaySessions.vue'
import WeekPlanPreview from './WeekPlanPreview.vue'
import WeekProgressGauge from './WeekProgressGauge.vue'
import { projectedPlanStart, projectWeekPlan, summarizeTrainingWeek, trainingWeekStart, type CalendarLeave } from './weekActivity'
import { setIntervalParts } from './workoutResults'

const props = defineProps<{
  today: string
  visible: boolean
  tabActive: boolean
  workouts: readonly { id: string; data: Workout }[]
  leaves: readonly CalendarLeave[]
  plans: readonly { id: string; data: Plan; position: { cursor: number; scheduledDate: string; day?: Plan['days'][number] } }[]
}>()
const emit = defineEmits<{ workout: [id: string] }>()

const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const statusLabels = { trained: '已练', planned: '计划', leave: '请假', rest: '休息', unrecorded: '无记录', unplanned: '未安排' }
const sourceLabels = { plan: '计划训练', free: '自由训练', manual: '补记训练' }
const phaseLabels = { main: '主练', warmup: '热身', cooldown: '拉伸' }
const currentWeek = computed(() => trainingWeekStart(props.today))
const viewedWeek = ref(currentWeek.value)
const lastDate = computed(() => moveDate(viewedWeek.value, 6))
const crossesYear = computed(() => viewedWeek.value.slice(0, 4) !== lastDate.value.slice(0, 4))
const weekNumber = computed(() => {
  const thursday = moveDate(viewedWeek.value, 3)
  const yearStart = thursday.slice(0, 4) + '-01-01'
  return Math.ceil(((Date.parse(thursday) - Date.parse(yearStart)) / 86_400_000 + 1) / 7)
})
const isCurrentWeek = computed(() => viewedWeek.value === currentWeek.value)
const schedule = computed(() => props.plans.flatMap(({ id, data, position }) =>
  projectWeekPlan(data, position, props.today, viewedWeek.value, id),
))
const week = computed(() => summarizeTrainingWeek(props.today, props.workouts, schedule.value, bundledExerciseCatalog, viewedWeek.value, props.leaves))
type WeekDay = (typeof week.value.days)[number]
const upcomingWeek = computed(() => {
  const next = props.plans.flatMap(({ position }) => position.day ? [projectedPlanStart(position, props.today)] : [])
    .filter((date) => date > lastDate.value).sort()[0]
  if (next) return trainingWeekStart(next)
})
const selectedDate = ref<string>()
const trigger = ref<HTMLElement>()
const selectedDay = computed(() => week.value.days.find(({ date }) => date === selectedDate.value))
const weekTitle = computed(() => isCurrentWeek.value ? '本周训练' : '训练日历')
const timing = computed(() => {
  const { todaySeconds } = week.value
  if (todaySeconds === undefined) return []
  const hours = Math.floor(todaySeconds / 3600)
  const minutes = Math.floor(todaySeconds / 60) % 60
  const seconds = todaySeconds % 60
  return [
    { value: hours, unit: '小时' },
    { value: minutes, unit: '分' },
    { value: seconds, unit: '秒' },
  ].filter(({ value, unit }) => value > 0 || (todaySeconds === 0 && unit === '秒'))
})
watch(() => props.visible, (visible) => {
  if (!visible) selectedDate.value = undefined
})
watch(currentWeek, returnToCurrentWeek)
watch(() => props.tabActive, (active) => {
  if (active) returnToCurrentWeek()
})

function switchWeek(monday: string) {
  if (viewedWeek.value === monday) return
  selectedDate.value = undefined
  viewedWeek.value = monday
}

function returnToCurrentWeek() {
  switchWeek(currentWeek.value)
}

function fullDate(date: string, includeWeekday = false) {
  return date.slice(0, 4) + '年' + displayDate(date, includeWeekday)
}

function briefDate(date: string, includeYear = false) {
  return (includeYear ? date.slice(0, 4) + '.' : '') + date.slice(5).replace('-', '.')
}

function dayAreaLabel(day: WeekDay) {
  if (!day.phases.includes('main') && day.phases.length) return day.phases.map((phase) => phaseLabels[phase]).join(' + ')
  return formatTrainingAreas(day.areas) || day.title || '部位未识别'
}

function plannedAreaLabel(day: WeekDay) {
  if (day.status !== 'trained') return ''
  const plannedAreas = uniqueTrainingAreas(day.schedules.flatMap(({ areas }) => areas))
  if (!plannedAreas.length || (plannedAreas.length === day.areas.length && plannedAreas.every((area) => day.areas.includes(area)))) return ''
  return '计划 ' + formatTrainingAreas(plannedAreas)
}

function dayLabel(day: WeekDay) {
  const label = [fullDate(day.date, true), statusLabels[day.status]]
  if (day.exercises.length) label.push(dayAreaLabel(day))
  const planned = day.schedules.filter(({ type }) => type === 'train').length
  if (planned) label.push(`${planned} 场计划训练`)
  if (day.leaves.length && day.status !== 'leave') label.push('另有请假')
  if (day.schedules.some(({ type }) => type === 'rest') && day.status !== 'rest') label.push('有计划休息')
  return label.join('，')
}

function recordedLabel(day: WeekDay) {
  const steps = day.courseActions ?? 0
  const sets = (day.sets ?? 0) - steps
  return [sets ? `${sets} 组` : '', steps ? `${steps} 个跟练动作` : ''].filter(Boolean).join(' · ')
}

function openDay(date: string, button: HTMLElement) {
  trigger.value = button
  selectedDate.value = date
}

function openWorkout(id: string) {
  selectedDate.value = undefined
  emit('workout', id)
}
</script>

<template>
  <section class="card week-card" aria-labelledby="week-activity-heading">
    <header class="week-heading">
      <AppIcon name="activity" />
      <h2 id="week-activity-heading">{{ weekTitle }}</h2>
      <span class="week-index">第 {{ weekNumber }} 周</span>
    </header>

    <div class="week-navigation" role="group" aria-label="切换周">
      <button type="button" class="week-control" aria-label="上一周" @click="switchWeek(moveDate(viewedWeek, -7))">
        <AppIcon name="chevron-left" />
      </button>
      <p class="week-range" aria-live="polite" aria-atomic="true">
        <time :datetime="viewedWeek">
          <span aria-hidden="true">{{ briefDate(viewedWeek, crossesYear || viewedWeek.slice(0, 4) !== today.slice(0, 4)) }}</span>
          <span class="sr-only">{{ fullDate(viewedWeek) }}</span>
        </time>
        <span aria-hidden="true">–</span><span class="sr-only">至</span>
        <time :datetime="lastDate">
          <span aria-hidden="true">{{ briefDate(lastDate, crossesYear) }}</span>
          <span class="sr-only">{{ fullDate(lastDate) }}</span>
        </time>
      </p>
      <button type="button" class="week-control" aria-label="下一周" @click="switchWeek(moveDate(viewedWeek, 7))">
        <AppIcon name="chevron-right" />
      </button>
      <button type="button" class="week-control week-home" aria-label="回到本周" :aria-disabled="isCurrentWeek" @click="returnToCurrentWeek">
        {{ isCurrentWeek ? '本周' : '回本周' }}
      </button>
    </div>

    <WeekProgressGauge :completed="week.sessionProgress.completed" :planned="week.sessionProgress.planned" />

    <dl class="week-metrics">
      <div>
        <dt>实练天数</dt>
        <dd>{{ week.progress.trainedDays }}&nbsp;<span class="week-metric-unit">天</span></dd>
      </div>
      <div class="week-duration-metric">
        <dt>当天训练时长 <time v-if="!isCurrentWeek" :datetime="today">{{ briefDate(today) }}</time></dt>
        <dd>
          <span v-for="{ value, unit } in timing" :key="unit" class="week-duration-part">
            {{ value }}&nbsp;<span class="week-metric-unit">{{ unit }}</span>
          </span>
          <span v-if="!timing.length" class="week-metric-unit">未计时</span>
        </dd>
      </div>
    </dl>

    <ol class="week-days" role="list" aria-label="周一至周日的训练日历">
      <li v-for="(day, index) in week.days" :key="day.date">
        <button type="button" class="week-day" :data-status="day.status" :aria-current="day.date === today ? 'date' : undefined"
          :aria-label="dayLabel(day)" aria-haspopup="dialog" @click="openDay(day.date, $event.currentTarget as HTMLElement)">
          <span class="week-day-weekday">{{ weekdays[index] }}</span>
          <time class="week-day-number" :datetime="day.date">{{ Number(day.date.slice(-2)) }}</time>
          <span class="week-day-status"><span class="week-day-mark" aria-hidden="true"></span>{{ statusLabels[day.status] }}</span>
          <strong v-if="day.exercises.length" class="week-day-areas">{{ dayAreaLabel(day) }}</strong>
          <span v-if="plannedAreaLabel(day)" class="week-day-areas week-day-planned-areas">{{ plannedAreaLabel(day) }}</span>
          <span v-if="day.leaves.length && day.status !== 'leave'" class="week-day-status week-extra-leave">另有请假</span>
        </button>
      </li>
    </ol>

    <div v-if="week.latestId || upcomingWeek" class="week-actions">
      <button v-if="upcomingWeek" type="button" class="week-control week-action" @click="switchWeek(upcomingWeek)">查看下次安排</button>
      <button v-if="week.latestId" type="button" class="week-control week-action" @click="openWorkout(week.latestId)">查看最近记录</button>
    </div>

    <BottomSheet :open="visible && Boolean(selectedDay)" :title="selectedDay ? fullDate(selectedDay.date, true) : ''"
      heading-id="week-day-details-heading" :return-focus="trigger" @close="selectedDate = undefined">
      <template v-if="selectedDay">
        <p v-if="selectedDay.status === 'trained'">
          {{ recordedLabel(selectedDay) ? `已记录 ${recordedLabel(selectedDay)}` : '已练' }}<span v-if="selectedDay.sources?.length" class="section-subtitle">
            · {{ selectedDay.sources.map((source) => sourceLabels[source]).join('、') }}
          </span>
        </p>
        <p v-else-if="selectedDay.status === 'unrecorded' && !selectedDay.sessions.length">当天没有训练记录。</p>
        <p v-else-if="selectedDay.status === 'unplanned'">当天暂无训练安排。</p>
        <div v-for="entry in selectedDay.leaves" :key="entry.planId" class="week-leave-detail">
          <h3>请假 · {{ displayTrainingDayTitle(entry.title) }}</h3>
          <p class="section-subtitle">{{ entry.planName }} · 当次顺延至
            <time :datetime="entry.movedTo">{{ displayDate(entry.movedTo, true) }}</time>
          </p>
        </div>
        <p v-if="selectedDay.status === 'trained' || selectedDay.trainingSeconds !== undefined" class="week-day-duration">
          <span class="section-subtitle">训练时长</span>
          <strong>{{ selectedDay.trainingSeconds === undefined ? '未计时' : setIntervalParts(selectedDay.trainingSeconds).join(' ') }}</strong>
        </p>
        <TrainingDaySessions :key="selectedDay.date" :date="selectedDay.date" :sessions="selectedDay.sessions" @workout="openWorkout" />

        <div v-for="group in selectedDay.schedules" :key="group.key" class="week-exercise-group">
          <h3>{{ group.type === 'train' ? displayTrainingDayTitle(group.title) : group.title }}</h3>
          <p class="section-subtitle">
            {{ group.type === 'train' ? '计划训练' : '计划休息' }}<span v-if="group.planName"> · {{ group.planName }}</span>
            <span v-if="group.round"> · 第 {{ group.round }} 轮</span>
          </p>
          <WeekPlanPreview v-if="group.exercises.length" :day="group.day" :exercises="group.exercises" />
        </div>
      </template>
    </BottomSheet>
  </section>
</template>

<style scoped>
.week-card {
  --week-inset: clamp(.75rem, 4vw, 1rem);
  --week-ink: #f1f6f2;
  --week-muted: #b5c7c4;
  --week-rule: #30474a;
  --week-teal: #8ed8c3;
  --week-amber: #f0ca92;
  container-type: inline-size;
  min-inline-size: 0;
  gap: var(--space-8);
  padding: var(--week-inset);
  border-color: var(--week-rule);
  color: var(--week-ink);
  background: radial-gradient(ellipse at 50% 37%, #1c3134, transparent 73%) #111b1e;
  color-scheme: dark;
}
.week-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-4) var(--space-8);
  min-inline-size: 0;
}
.week-heading h2 { font-size: 1.2rem; }
.week-heading > .app-icon { color: var(--week-teal); }
.week-index {
  margin-inline-start: auto;
  padding: 0 var(--space-8);
  border: 1px solid #426063;
  border-radius: .3rem;
  color: #c5ddd5;
  font-size: .75rem;
  font-weight: 650;
  line-height: 1.85;
  white-space: nowrap;
}
.week-navigation {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: var(--space-4);
  border-block-end: 1px solid var(--week-rule);
}
.week-range {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0 .45em;
  min-inline-size: 0;
  color: #d4e6e2;
  font-size: .875rem;
  font-weight: 650;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.week-control {
  display: grid;
  place-items: center;
  min-inline-size: 48px;
  min-block-size: var(--touch-target);
  padding: var(--space-4);
  border: 1px solid transparent;
  border-radius: .55rem;
  color: inherit;
  background: transparent;
}
.week-control .app-icon { inline-size: 1rem; block-size: 1rem; }
.week-home { font-size: .75rem; font-weight: 650; }
.week-control[aria-disabled='true'] { color: var(--week-muted); cursor: default; }
.week-control:focus-visible, .week-day:focus-visible { outline-color: var(--week-teal); outline-offset: -2px; }
.week-control:active:not([aria-disabled='true']), .week-day:active { background: #2b484b; }
.week-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border: 1px solid var(--week-rule);
  border-radius: .55rem;
  background: linear-gradient(var(--week-rule), var(--week-rule)) center / 1px 100% no-repeat #152326;
}
.week-metrics > div {
  display: grid;
  align-content: start;
  gap: var(--space-4);
  min-inline-size: 0;
  padding: var(--space-8);
  padding-inline: min(var(--space-8), 7%);
}
.week-metrics dt, .week-metric-unit { color: var(--week-muted); font: 400 .75rem/1.3 var(--font-body); }
.week-metrics dd {
  color: #e1f4e8;
  font: 600 1.45rem/1 var(--font-numeric);
  font-variant-numeric: tabular-nums;
}
.week-duration-metric dt time { white-space: nowrap; }
.week-duration-metric dd { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-4) .25em; }
.week-duration-part { white-space: nowrap; }
.week-days {
  margin: 0;
  padding: 0;
  list-style: none;
}
.week-days {
  --week-days-per-row: 4;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  margin-inline: calc(-1 * var(--week-inset));
}
.week-days li {
  display: grid;
  flex: 0 0 calc(100% / var(--week-days-per-row));
  min-inline-size: min(100%, 48px);
}
.week-day {
  --day-status: var(--week-muted);
  display: grid;
  align-content: start;
  justify-items: center;
  gap: .16rem;
  min-inline-size: 0;
  min-block-size: max(var(--touch-target), 4.55rem);
  padding: .38rem .13rem;
  border: 1px solid transparent;
  border-radius: .625rem;
  color: var(--week-ink);
  background: transparent;
  text-align: center;
  overflow-wrap: anywhere;
}
.week-day[aria-current='date'] { border-color: #6aa799; background: #203638; }
.week-day-weekday { color: var(--week-muted); font-size: .75rem; line-height: 1.2; }
.week-day-number { position: relative; font: 600 1.4rem/1 var(--font-numeric); font-variant-numeric: tabular-nums; }
.week-day[aria-current='date'] .week-day-number::after {
  position: absolute;
  inset: 0 -.37rem auto auto;
  inline-size: .25rem;
  block-size: .25rem;
  border-radius: 50%;
  background: var(--week-amber);
  content: '';
}
.week-day-status {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: min(.17rem, 4px);
  color: var(--day-status);
  font-size: .6875rem;
  line-height: 1.3;
  font-weight: 650;
}
.week-day-mark { flex: none; inline-size: .38rem; block-size: .38rem; color: inherit; }
[data-status='trained'] { --day-status: var(--week-teal); }
[data-status='trained'] .week-day-mark { border-radius: 50%; background: currentColor; }
[data-status='planned'] { --day-status: var(--week-amber); }
[data-status='planned'] .week-day-mark { border: 1px solid currentColor; transform: rotate(45deg); }
[data-status='leave'], .week-extra-leave { --day-status: #c3bcff; }
[data-status='leave'] .week-day-mark { border: 1px solid currentColor; border-radius: 50%; inline-size: .48rem; block-size: .48rem; }
[data-status='rest'] .week-day-mark { border-inline: 1px solid currentColor; }
[data-status='unrecorded'] .week-day-mark, [data-status='unplanned'] .week-day-mark { block-size: 1px; background: currentColor; }
.week-day-areas { font-size: .6875rem; line-height: 1.3; }
.week-day-planned-areas { color: var(--week-amber); }
.week-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: end;
  gap: .25rem;
  border-block-start: 1px solid var(--week-rule);
}
.week-action { padding-inline: var(--space-8); color: var(--week-teal); font-size: .8125rem; }
.week-exercise-group h3 { padding-block-start: var(--space-4); }
.week-leave-detail {
  display: grid;
  gap: var(--space-4);
  padding: var(--space-12);
  border-radius: var(--radius);
  background: var(--teal-soft);
  overflow-wrap: anywhere;
}
.week-leave-detail h3 { font-size: 1rem; color: var(--teal); }
.week-day-duration { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-4) var(--space-8); }
.week-day-duration strong { font-variant-numeric: tabular-nums; }
@supports (grid-template-rows: subgrid) {
  .week-metrics > div { grid-row: span 2; grid-template-rows: subgrid; }
  .week-metrics dt { align-self: end; }
}
@container (min-width: 22rem) {
  .week-days { --week-days-per-row: 7; }
}
@container (max-width: 16rem) {
  .week-navigation { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .week-range { grid-row-start: 1; grid-column: 1 / -1; }
}
@media (hover: hover) {
  .week-control:hover:not([aria-disabled='true']), .week-day:hover { border-color: #56807d; background: #203638; }
}
</style>
