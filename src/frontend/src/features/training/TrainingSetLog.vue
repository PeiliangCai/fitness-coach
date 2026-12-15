<script setup lang="ts">
import { courseSideLabels } from '../plans/coursePlan'
import { displayDate } from '../records/localDate'
import type { SetLogEntry } from './trainingTiming'
import { setIntervalParts } from './workoutResults'

defineProps<{ records: readonly SetLogEntry[]; date: string }>()

function durationLabel(seconds: number | undefined) {
  return seconds === undefined ? '未计时' : setIntervalParts(seconds).join(' ')
}
</script>

<template>
  <ol class="set-log" role="list" aria-label="实练记录">
    <li v-for="({ set, timing }, index) in records" :key="index" class="set-log-row">
      <div class="set-values">
        <template v-if="set.course">
          <span v-if="set.course.side">{{ courseSideLabels[set.course.side] }}</span>
          <strong>{{ set.course.kind === 'reps' ? `${set.reps} 次` : set.course.kind === 'duration' ? '限时动作' : '开放计时' }}</strong>
          <span v-if="set.weightKg !== null">{{ set.weightKg }} kg</span>
        </template>
        <template v-else>
          <span>第 {{ index + 1 }} 组</span>
          <strong>{{ set.weightKg > 0 ? `${set.weightKg} kg × ${set.reps}` : `${set.reps} 次` }}</strong>
        </template>
      </div>
      <dl class="set-timing">
        <div>
          <dt>{{ set.course ? '动作用时' : '本组用时' }}</dt>
          <dd>{{ durationLabel(timing?.durationSeconds) }}</dd>
        </div>
        <div v-if="!set.course">
          <dt>组前</dt>
          <dd>{{ timing?.firstInSession ? '本场首组' : durationLabel(timing?.intervalSeconds) }}</dd>
        </div>
      </dl>
      <small v-if="set.date !== date || set.manual" class="set-note">
        <time :datetime="set.date">{{ displayDate(set.date) }}</time>{{ set.manual ? ' · 补记' : '' }}
      </small>
    </li>
  </ol>
</template>

<style scoped>
.set-log { display: grid; gap: var(--space-4); margin: 0; padding: 0; list-style: none; }
.set-log-row {
  display: grid;
  gap: var(--space-4);
  min-inline-size: 0;
  padding: var(--space-8) var(--space-12);
  border-radius: .5rem;
  background: var(--surface-tint);
  color: var(--muted);
  font-size: .875rem;
  font-variant-numeric: lining-nums tabular-nums;
  overflow-wrap: anywhere;
}
.set-values, .set-timing, .set-timing > div { display: flex; flex-wrap: wrap; align-items: baseline; min-inline-size: 0; }
.set-values, .set-timing { gap: .12rem var(--space-12); }
.set-values strong, .set-timing dd { color: var(--ink); }
.set-timing { font-size: .8125rem; }
.set-timing > div { column-gap: .3em; }
.set-note { font-size: .75rem; }
</style>
