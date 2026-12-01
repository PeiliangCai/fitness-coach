<script setup lang="ts">
import { computed } from 'vue'
import { displayDate, moveDate } from '../records/localDate'
import type { Workout } from '../records/types'

const props = defineProps<{
  today: string
  workouts: { id: string; data: Workout }[]
}>()
const emit = defineEmits<{ workout: [id: string] }>()

const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const week = computed(() => {
  const weekday = new Date(props.today + 'T12:00:00').getDay()
  const monday = moveDate(props.today, -((weekday + 6) % 7))
  const counts = new Map<string, number>()
  let latest: { id: string; date: string; time: string } | undefined

  for (const { id, data } of props.workouts) {
    for (const exercise of data.exercises) {
      for (const set of exercise.actualSets) {
        if (set.date < monday || set.date > props.today) continue
        counts.set(set.date, (counts.get(set.date) ?? 0) + 1)
        const time = set.completedAt ?? set.startedAt ?? ''
        if (!latest || set.date > latest.date || (set.date === latest.date && time > latest.time)) {
          latest = { id, date: set.date, time }
        }
      }
    }
  }

  const days = weekdays.map((label, index) => {
    const date = moveDate(monday, index)
    return { date, label, sets: counts.get(date) ?? 0 }
  })
  return {
    days,
    trainedDays: counts.size,
    sets: days.reduce((sum, day) => sum + day.sets, 0),
    latest,
  }
})
</script>

<template>
  <section class="card week-card" aria-labelledby="week-activity-heading">
    <div class="section-head">
      <div class="stack-tight">
        <h2 id="week-activity-heading">本周训练</h2>
        <p class="section-subtitle">
          {{ week.sets ? '已练 ' + week.trainedDays + ' 天 · ' + week.sets + ' 组' : '本周还没有已记录组次' }}
        </p>
      </div>
      <button v-if="week.latest" type="button" class="button ghost" @click="emit('workout', week.latest.id)">查看最近记录</button>
    </div>
    <ul class="week-days" aria-label="本周每天已记录组次">
      <li v-for="day in week.days" :key="day.date" :class="{ 'week-today': day.date === today, 'week-trained': day.sets }"
        :aria-label="displayDate(day.date, true) + ' ' + day.sets + ' 组'">
        <span aria-hidden="true">{{ day.label }}</span>
        <span class="week-day-mark" aria-hidden="true">{{ day.sets || '·' }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.week-card { gap: 12px; }
.week-days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; padding: 0; margin: 0; list-style: none; }
.week-days li { display: grid; justify-items: center; gap: 4px; color: var(--muted); font-size: .75rem; }
.week-day-mark { display: grid; place-items: center; min-width: 26px; height: 26px; padding-inline: 2px; border-radius: 8px; background: var(--surface-tint); font-weight: 750; font-variant-numeric: tabular-nums; }
.week-today .week-day-mark { outline: 1px solid var(--green); outline-offset: 1px; }
.week-trained .week-day-mark { background: var(--green); color: var(--white); }
</style>
