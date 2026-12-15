<script setup lang="ts">
import { computed } from 'vue'
import { formatRunDistance, runPace } from './runRecords'
import type { RunSplit } from './runMetrics'

const props = defineProps<{ splits: RunSplit[] }>()
const unknownPace = runPace()
const rows = computed(() => props.splits.map(({ meters, durationMs }, index) => {
  const pace = runPace(durationMs, meters)
  const { amount, unit } = formatRunDistance(meters)
  return {
    distance: unit === '米' ? `末段 ${amount} ${unit}` : `${index + 1} ${unit}`,
    pace,
    seconds: pace === unknownPace ? 0 : Math.round(durationMs / meters),
  }
}))
const scaleSeconds = computed(() => {
  const valid = rows.value.filter(row => row.seconds > 0)
  if (valid.length < 2) return 0
  return Math.ceil(Math.max(...valid.map(row => row.seconds)) / 60) * 60
})
</script>

<template>
  <section v-if="rows.length" class="splits" aria-label="每公里配速">
    <div class="section-head">
      <h3>每公里配速</h3>
      <span class="section-subtitle">分/公里</span>
    </div>
    <ol :class="{ 'with-bars': scaleSeconds > 0 }" role="list">
      <li v-for="(row, index) in rows" :key="index">
        <span>{{ row.distance }}</span>
        <span v-if="scaleSeconds" class="bar-slot" aria-hidden="true">
          <span v-if="row.seconds" class="bar">
            <span :style="{ width: (row.seconds / scaleSeconds * 100) + '%' }"></span>
          </span>
        </span>
        <strong>{{ row.pace }}</strong>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.splits { display: grid; gap: var(--space-8); min-inline-size: 0; }
h3 { font-size: 1rem; }
ol { display: grid; list-style: none; padding: 0; margin: 0; }
li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--space-8);
  align-items: center;
  min-block-size: 2rem;
  padding-block: var(--space-4);
  font-size: .875rem;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}
li + li { border-block-start: 1px solid var(--line-subtle); }
.with-bars li { grid-template-columns: minmax(0, 6.25em) minmax(0, 1fr) 5.25ch; }
li strong { justify-self: end; font-weight: 750; white-space: nowrap; }
.bar, .bar > span { display: block; block-size: .375rem; border-radius: 1rem; }
.bar { background: var(--teal-soft); }
.bar > span { background: var(--teal); }
</style>
