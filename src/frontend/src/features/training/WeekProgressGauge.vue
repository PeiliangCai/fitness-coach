<script setup lang="ts">
import { computed, useId } from 'vue'

const props = defineProps<{ completed: number; planned: number }>()
const gradientId = useId()
const centerX = 135
const centerY = 102
const radius = 74
const start = Math.PI * 5 / 6
const sweep = Math.PI * 4 / 3
const progress = computed(() => props.planned ? props.completed / props.planned : 0)
const description = computed(() => props.planned
  ? `计划训练 ${props.planned} 场，完成 ${props.completed} 场，达成率 ${Math.round(progress.value * 100)}%`
  : '所选周没有计划训练')
const two = (value: number) => String(value).padStart(2, '0')

function point(distance: number, angle: number) {
  return {
    x: centerX + Math.cos(angle) * distance,
    y: centerY + Math.sin(angle) * distance,
  }
}

function arc(distance: number, proportion = 1) {
  const from = point(distance, start)
  const angle = sweep * proportion
  const to = point(distance, start + angle)
  return `M ${from.x} ${from.y} A ${distance} ${distance} 0 ${angle > Math.PI ? 1 : 0} 1 ${to.x} ${to.y}`
}

const ticks = Array.from({ length: 21 }, (_, index) => {
  const angle = start + sweep * index / 20
  const major = index % 5 === 0
  return { from: point(radius + 2, angle), to: point(radius + (major ? 9 : 6), angle), major }
})
</script>

<template>
  <div class="week-gauge" role="img" :aria-label="description">
    <svg class="gauge-chart" viewBox="0 0 270 170" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient :id="gradientId" gradientUnits="userSpaceOnUse" x1="61" x2="209" y1="102" y2="102">
          <stop offset="0" stop-color="#66c9ba" />
          <stop offset=".55" stop-color="#b1e3bd" />
          <stop offset="1" stop-color="#f2c784" />
        </linearGradient>
      </defs>
      <g fill="none" stroke-linecap="round">
        <path :d="arc(radius - 22)" stroke="#304447" />
        <path :d="arc(radius - 9)" stroke="#263b3e" stroke-width="9" />
        <path v-if="progress > 0" class="gauge-progress" :d="arc(radius - 9, progress)"
          :stroke="`url(#${gradientId})`" stroke-width="9" />
      </g>
      <line v-for="(tick, index) in ticks" :key="index" :x1="tick.from.x" :y1="tick.from.y" :x2="tick.to.x" :y2="tick.to.y"
        :class="tick.major ? 'gauge-tick-major' : 'gauge-tick'" />
      <g class="gauge-labels">
        <text x="49" y="156">0%</text>
        <text :x="centerX" y="11">50%</text>
        <text x="223" y="156">100%</text>
      </g>
    </svg>
    <div class="gauge-readout" aria-hidden="true">
      <div v-if="planned" class="gauge-value"><strong>{{ two(completed) }}</strong><span>/</span><span>{{ two(planned) }}</span></div>
      <p v-else class="gauge-empty">无训练计划</p>
    </div>
    <p v-if="planned" class="gauge-caption" aria-hidden="true">完成 / 计划 <span>·</span> 场</p>
  </div>
</template>

<style scoped>
.week-gauge {
  position: relative;
  isolation: isolate;
  block-size: clamp(160px, 42vw, 180px);
  min-inline-size: 0;
}
.week-gauge::before {
  position: absolute;
  z-index: -1;
  inset: 7px;
  background:
    linear-gradient(#365556 1px, transparent 1px) center / 16px 16px,
    linear-gradient(90deg, #365556 1px, transparent 1px) center / 16px 16px;
  opacity: .2;
  mask-image: radial-gradient(ellipse, #000, transparent 73%);
  content: '';
}
.gauge-chart { display: block; inline-size: 100%; block-size: 100%; }
.gauge-tick { stroke: #608982; }
.gauge-tick-major { stroke: #eec591; stroke-width: 1.5; }
.gauge-labels {
  fill: #bdceca;
  font: 11px ui-monospace, monospace;
  text-anchor: middle;
}
.gauge-readout {
  position: absolute;
  inset-block-start: 54.5%;
  inset-inline-start: 50%;
  inline-size: max-content;
  transform: translate(-50%, -50%);
  color: #e1f4e8;
  text-align: center;
}
.gauge-value {
  display: flex;
  justify-content: center;
  align-items: baseline;
  gap: .3rem;
  font: 600 clamp(40px, 11.2vw, 50px)/.88 var(--font-numeric);
  font-variant-numeric: tabular-nums;
}
.gauge-value strong { font-weight: inherit; }
.gauge-value span { color: #a0beb8; font-size: .67em; }
.gauge-caption {
  position: absolute;
  inset: 75% 0 auto;
  transform: translateY(-50%);
  color: #bed2ce;
  font-size: .75rem;
  font-weight: 650;
  line-height: 1.35;
  text-align: center;
}
.gauge-caption span { margin-inline: .13em; color: #efc68a; }
.gauge-empty { font-size: .875rem; font-weight: 650; }
@container (max-width: 12rem) {
  .week-gauge { block-size: calc(160px + 1.65rem); padding-block-end: 1.65rem; }
  .gauge-readout { inset-block-start: 88px; }
  .gauge-caption { inset-block: auto .15rem; transform: none; }
}
</style>
