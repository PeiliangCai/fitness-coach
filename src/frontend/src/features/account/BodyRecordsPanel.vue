<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '../../ui/AppIcon.vue'
import { measurementDateLabel, positiveMeasurement, recentWeightTrend, type MeasurementRecord } from '../records/measurements'
import type { Measurement } from '../records/types'

const props = defineProps<{
  records: readonly MeasurementRecord[]
  weight?: Measurement
  height?: number
  today: string
  busy: boolean
  draft: boolean
}>()
const emit = defineEmits<{
  height: [event: Event]
  record: [entry: MeasurementRecord | undefined, event: Event]
}>()
const trend = computed(() => recentWeightTrend(props.records, props.today))
</script>

<template>
  <div class="body-records" data-feedback-activity="body_records">
    <section class="measurements-current" aria-label="当前身体数值">
      <div class="measurement-card weight-card">
        <h3>最近体重</h3>
        <p v-if="weight" class="metric-value">{{ weight.weightKg }} <span>kg</span></p>
        <p v-else class="metric-empty">待记录</p>
        <time v-if="weight" class="section-subtitle" :datetime="weight.date">{{ measurementDateLabel(weight.date) }}</time>
      </div>
      <div class="measurement-card">
        <h3>身高</h3>
        <p v-if="positiveMeasurement(height)" class="metric-value">{{ height }} <span>cm</span></p>
        <p v-else class="metric-empty">待记录</p>
        <button id="measurement-profile-entry" type="button" class="button ghost height-edit" :disabled="busy"
          @click="emit('height', $event)"><AppIcon name="edit" />编辑身高</button>
      </div>
    </section>
    <button id="measurement-new-entry" type="button" class="button primary record-action" :disabled="busy"
      @click="emit('record', undefined, $event)">
      <AppIcon name="file-plus" />
      {{ draft ? '继续编辑体重' : '记录体重' }}
    </button>

    <section v-if="trend" class="weight-trend" aria-labelledby="body-trend-heading">
      <header class="trend-heading">
        <h3 id="body-trend-heading">体重趋势</h3>
        <p class="section-subtitle">最近 {{ trend.points.length }} 次 · kg</p>
      </header>
      <svg class="trend-chart" viewBox="0 0 300 92" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <path class="trend-grid" d="M10 10H290 M10 46H290 M10 82H290" />
        <polyline class="trend-line" :points="trend.points.map(({ x, y }) => x + ',' + y).join(' ')" />
        <g class="trend-points">
          <circle v-for="({ x, y }, index) in trend.points" :key="index" :cx="x" :cy="y" r="3" />
        </g>
      </svg>
      <dl class="trend-dates">
        <div>
          <dt><time :datetime="trend.first.date">{{ measurementDateLabel(trend.first.date) }}</time></dt>
          <dd>{{ trend.first.weightKg }} kg</dd>
        </div>
        <div>
          <dt><time :datetime="trend.last.date">{{ measurementDateLabel(trend.last.date) }}</time></dt>
          <dd>{{ trend.last.weightKg }} kg</dd>
        </div>
      </dl>
    </section>

    <section class="measurements-history" aria-labelledby="body-history-heading">
      <h3 id="body-history-heading">历史记录</h3>
      <ul v-if="records.length" class="panel-list">
        <li v-for="entry in records" :key="entry.id" class="measurement-row">
          <div class="measurement-summary">
            <time v-if="entry.data.date" :datetime="entry.data.date" class="measurement-date">{{ measurementDateLabel(entry.data.date) }}</time>
            <p v-else class="measurement-date">日期待补充</p>
            <p v-if="positiveMeasurement(entry.data.weightKg)" class="history-value">{{ entry.data.weightKg }} <span>kg</span></p>
            <p v-else class="section-subtitle">体重待补充</p>
            <p v-if="entry.data.note" class="section-subtitle measurement-note">{{ entry.data.note }}</p>
          </div>
          <button :id="'measurement-edit-' + entry.id" type="button" class="button ghost history-edit"
            :aria-label="'编辑' + measurementDateLabel(entry.data.date) + '的体重'" :disabled="busy"
            @click="emit('record', entry, $event)">编辑</button>
        </li>
      </ul>
      <p v-else class="section-subtitle">记录体重后，可在这里查看和编辑。</p>
    </section>
  </div>
</template>

<style scoped>
.body-records { display: grid; gap: var(--space-24); min-inline-size: 0; overflow-wrap: anywhere; }
.measurements-current {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 7.5rem), 1fr));
  gap: var(--space-12);
  padding-block: var(--space-4) 0;
}
.measurement-card {
  display: grid;
  align-content: start;
  justify-items: start;
  gap: var(--space-4);
  min-inline-size: 0;
}
.weight-card .metric-value { color: var(--teal); }
.measurement-card h3 { color: var(--muted); font-size: .9375rem; font-weight: 700; }
.metric-value, .history-value { font-family: var(--font-numeric); font-weight: 600; font-variant-numeric: tabular-nums; }
.metric-value { font-size: clamp(2rem, calc(1.25rem + 5vw), 3rem); line-height: 1.05; }
.metric-value span, .history-value span { color: var(--muted); font-family: var(--font-body); font-weight: 600; font-size: .875rem; }
.metric-empty { font-size: 1.125rem; font-weight: 700; }
.height-edit { justify-self: start; margin: 0 calc(-1 * var(--space-8)); padding-inline: var(--space-8); }
.height-edit .app-icon { inline-size: 1rem; block-size: 1rem; }
.record-action { justify-self: start; margin-block-start: calc(-1 * var(--space-12)); }
.weight-trend {
  display: grid;
  gap: var(--space-12);
}
.trend-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--space-4) var(--space-8); }
.trend-chart { inline-size: 100%; block-size: clamp(4.75rem, 19vw, 6rem); display: block; }
.trend-grid { fill: none; stroke: var(--line); stroke-width: 1; vector-effect: non-scaling-stroke; }
.trend-line { fill: none; stroke: var(--teal); stroke-linecap: round; stroke-linejoin: round; stroke-width: 2; vector-effect: non-scaling-stroke; }
.trend-points { fill: var(--teal); }
.trend-dates {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-8);
  margin: 0;
  font-size: .875rem;
}
.trend-dates div:last-child { text-align: end; }
.trend-dates dt { color: var(--muted); }
.trend-dates dd { margin: 0; font-variant-numeric: tabular-nums; }
.measurements-history { display: grid; gap: var(--space-8); }
.measurements-history ul { margin: 0; padding: 0; list-style: none; }
.measurement-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-8);
  padding-block: var(--space-8);
}
.measurement-row + .measurement-row { border-block-start: 1px solid var(--line-subtle); }
.measurement-summary { flex: 1 1 8rem; min-inline-size: 0; }
.measurement-date { color: var(--muted); font-size: .875rem; }
.history-value { font-size: 1.5rem; }
.measurement-note { white-space: pre-wrap; }
.history-edit { padding-inline: var(--space-8); }
@media (max-width: 32rem) {
  .record-action { justify-self: stretch; }
}
</style>
