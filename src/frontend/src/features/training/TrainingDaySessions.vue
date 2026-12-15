<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '../../ui/AppIcon.vue'
import { displayDate, localDate } from '../records/localDate'
import type { TrainingHistorySession } from './trainingHistory'
import TrainingSetLog from './TrainingSetLog.vue'
import { setIntervalParts } from './workoutResults'

const props = defineProps<{ date: string; sessions: readonly TrainingHistorySession[] }>()
const emit = defineEmits<{ workout: [id: string] }>()

const minuteClock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const secondClock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const statusLabels = { active: '组次进行中', open: '未结束', paused: '已顺延', finished: '', untimed: '未计时' }

const cards = computed(() => {
  let number = 0
  return props.sessions.map((session) => {
    const { start, end } = session
    const index = start === undefined ? undefined : ++number
    const title = session.title.trim()
    const planName = session.planName?.trim()
    const heading = index ? `第 ${index} 次训练` : session.manual ? '补记训练' : title
    const includeSeconds = (start !== undefined && start % 60000 !== 0) || (end !== undefined && end % 60000 !== 0)
    return {
      session, heading, formatter: includeSeconds ? secondClock : minuteClock,
      title: title === heading || title === planName ? undefined : title,
      planName: planName === heading ? undefined : planName,
    }
  })
})

function displayTime(value: number, formatter: Intl.DateTimeFormat) {
  const date = new Date(value)
  const local = localDate(date)
  return (local === props.date ? '' : displayDate(local) + ' ') + formatter.format(date)
}

function durationLabel(seconds: number) {
  return setIntervalParts(seconds, '分钟').join(' ')
}
</script>

<template>
  <div v-if="cards.length" class="day-sessions">
    <section v-for="card in cards" :key="card.session.key" class="day-session">
      <header class="day-session-heading">
        <h3>{{ card.heading }}</h3>
        <span v-if="statusLabels[card.session.status]" class="section-subtitle">
          {{ card.session.course && card.session.status === 'active' ? '跟练进行中'
            : card.session.course && card.session.status === 'paused' ? '跟练已暂停' : statusLabels[card.session.status] }}
        </span>
      </header>
      <p v-if="card.title" class="section-subtitle">{{ card.title }}</p>
      <p v-if="card.planName || card.session.planRound" class="section-subtitle">
        {{ card.planName }}<span v-if="card.session.planRound">{{ card.planName ? ' · ' : '' }}第 {{ card.session.planRound }} 轮</span>
      </p>
      <p v-if="card.session.start !== undefined" class="day-session-time">
        <time :datetime="new Date(card.session.start).toISOString()">{{ displayTime(card.session.start, card.formatter) }}</time>
        <template v-if="card.session.end !== undefined">
          <span aria-hidden="true">–</span><span class="sr-only">至</span>
          <time :datetime="new Date(card.session.end).toISOString()">{{ displayTime(card.session.end, card.formatter) }}</time>
        </template>
        <span v-else class="section-subtitle">开始</span>
        <strong v-if="card.session.durationSeconds !== undefined" class="day-session-duration">{{ durationLabel(card.session.durationSeconds) }}</strong>
      </p>
      <ul v-if="card.session.exercises.length" class="session-exercises" role="list" aria-label="本次实练动作">
        <li v-for="exercise in card.session.exercises" :key="exercise.key">
          <details>
            <summary>
              <strong>{{ exercise.name }}</strong>
              <span class="section-subtitle">&nbsp;{{ exercise.area || '部位未识别' }} · {{ exercise.records.length }} {{ card.session.course ? '步' : '组' }}</span>
            </summary>
            <TrainingSetLog :records="exercise.records" :date="date" />
          </details>
        </li>
      </ul>
      <button type="button" class="button ghost day-record" :aria-label="cards.length > 1 ? `查看${card.heading}的记录` : undefined"
        @click="emit('workout', card.session.recordId)">查看训练记录 <AppIcon name="arrow-right" /></button>
    </section>
  </div>
</template>

<style scoped>
.day-sessions { display: grid; gap: var(--space-12); }
.day-session {
  display: grid;
  gap: var(--space-4);
  min-inline-size: 0;
  padding: var(--space-12);
  border: 1px solid var(--line);
  border-radius: .55rem;
  overflow-wrap: anywhere;
}
.day-session-heading, .day-session-time {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-8);
}
.day-session-time { font-size: .875rem; font-variant-numeric: lining-nums tabular-nums; }
.day-session-duration { color: var(--ink); }
.session-exercises { margin: 0; padding: 0; list-style: none; }
.session-exercises summary {
  min-block-size: var(--touch-target);
  min-inline-size: 0;
  padding-block: var(--space-12);
  color: var(--ink);
  cursor: pointer;
}
.session-exercises summary strong { margin-inline-start: .2em; }
.session-exercises li + li { border-block-start: 1px solid var(--line); }
.day-record { justify-self: start; padding-inline: var(--space-8); }
.day-record .app-icon { inline-size: 1rem; block-size: 1rem; }
</style>
