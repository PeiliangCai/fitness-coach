<script setup lang="ts">
import type { MealRanges } from '../../core/types'
import AppIcon from '../../ui/AppIcon.vue'
import { formatRange, nutrientLabels } from '../records/nutrition'

const props = defineProps<{
  intake?: MealRanges
  target?: MealRanges
  previousDay: boolean
  meals: number
  estimated: number
  preliminary: number
  unestimated: number
  failed: number
}>()
defineEmits<{ coach: [] }>()

const macros = nutrientLabels.filter(({ key }) => key !== 'kcal')

function band(range: [number, number]) {
  const limit = Math.max(props.intake?.kcal[1] ?? 0, props.target?.kcal[1] ?? 0) || 1
  return {
    '--range-start': (range[0] / limit * 100) + '%',
    '--range-span': ((range[1] - range[0]) / limit * 100) + '%',
  }
}
</script>

<template>
  <section class="nutrition-summary" aria-labelledby="daily-nutrition-heading">
    <div class="nutrition-hero">
      <header class="nutrition-header">
        <h2 id="daily-nutrition-heading">当天营养</h2>
        <button type="button" class="button ghost nutrition-goal" @click="$emit('coach')">
          {{ target ? '调整营养目标' : '制定营养目标' }}<AppIcon name="chevron-right" />
        </button>
      </header>

      <div class="energy-grid">
        <div class="energy-label"><span>热量</span><small>千卡</small></div>
        <dl class="energy-intake">
          <dt>已估算摄入</dt>
          <dd v-if="intake">{{ formatRange(intake.kcal) }}</dd>
          <dd v-else class="missing-value"><span class="sr-only">暂无可用估算</span><span aria-hidden="true">—</span></dd>
        </dl>
        <dl class="energy-target">
          <dt>{{ previousDay ? '当前每日目标' : '每日目标' }}</dt>
          <dd v-if="target">{{ formatRange(target.kcal) }}</dd>
          <dd v-else class="missing-value"><span class="sr-only">暂无目标</span><span aria-hidden="true">—</span></dd>
        </dl>
      </div>
      <div v-if="intake" class="energy-meter" aria-hidden="true">
        <div class="energy-lane"><span class="energy-band intake-band" :style="band(intake.kcal)"></span></div>
        <div v-if="target" class="energy-lane"><span class="energy-band target-band" :style="band(target.kcal)"></span></div>
      </div>

      <div v-if="estimated || unestimated || failed || !target" class="nutrition-coverage">
        <p v-if="estimated">已计入 {{ estimated }} / {{ meals }} 餐<span v-if="preliminary">，含 {{ preliminary }} 餐初步估算</span></p>
        <p v-if="unestimated || failed">
          <span v-if="unestimated">{{ unestimated }} 餐尚未估算</span><span v-if="unestimated && failed">，</span><span v-if="failed">{{ failed }} 餐未能完成估算</span>
        </p>
        <p v-if="!target">还未设置每日目标</p>
      </div>
    </div>

    <div class="nutrition-macros">
      <table class="nutrition-table" aria-label="营养素摄入估算与目标对比">
        <colgroup><col class="nutrient-column" /><col /><col /></colgroup>
        <thead class="sr-only"><tr><th scope="col">营养素</th><th scope="col">已估算摄入</th><th scope="col">每日目标</th></tr></thead>
        <tbody>
          <tr v-for="{ key, label, unit } in macros" :key="key">
            <th scope="row">{{ label }}</th>
            <td class="intake-value">
              <template v-if="intake"><strong>{{ formatRange(intake[key]) }}</strong> <small>{{ unit }}</small></template>
              <span v-else class="missing-value"><span class="sr-only">暂无可用估算</span><span aria-hidden="true">—</span></span>
            </td>
            <td>
              <template v-if="target"><strong>{{ formatRange(target[key]) }}</strong> <small>{{ unit }}</small></template>
              <span v-else class="missing-value"><span class="sr-only">暂无目标</span><span aria-hidden="true">—</span></span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.nutrition-summary {
  --nutrition-gutter: clamp(.75rem, 4.2vw, 1.5rem);
  --nutrient-column: 21%;
  container-type: inline-size;
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
.nutrition-hero {
  --meter-intake: var(--accent-on-dark);
  --meter-target: #bfd7cb;
  --meter-surface: #1c2d2b;
  --meter-shadow: #172221;
  display: grid;
  gap: var(--space-12);
  min-inline-size: 0;
  padding: var(--space-8) var(--nutrition-gutter) var(--space-16);
  border-radius: var(--radius) var(--radius) 0 0;
  color: var(--on-dark);
  background: var(--dark-panel);
  background: radial-gradient(ellipse at 90% -35%, #64877a4d, transparent 65%),
    linear-gradient(145deg, var(--meter-surface), var(--meter-shadow) 95%);
}
.nutrition-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0 var(--space-8);
}
.nutrition-header h2 { font-size: clamp(1.125rem, 4.8vw, 1.4rem); }
.nutrition-header .nutrition-goal {
  margin-inline-end: -.375rem;
  padding-inline: .375rem;
  color: var(--on-dark);
  font-weight: 650;
  text-align: start;
}
.nutrition-header .nutrition-goal:active { background: #ffffff1a; }
.nutrition-goal .app-icon { flex: none; inline-size: 1rem; block-size: 1rem; color: var(--meter-intake); }
.nutrition-goal:focus-visible { outline-color: var(--meter-intake); }
.energy-grid { display: grid; grid-template-columns: var(--nutrient-column) repeat(2, minmax(0, 1fr)); align-items: end; }
.energy-label { display: grid; align-content: center; gap: .125rem; align-self: stretch; padding-inline-end: .35rem; }
.energy-label span { font-size: .875rem; font-weight: 750; }
.energy-label small { color: var(--on-dark-muted); font-size: .75rem; }
.energy-grid dl { display: grid; min-inline-size: 0; gap: .2rem; padding-inline-end: .25rem; }
.energy-grid dt { color: var(--on-dark-muted); font-size: .8125rem; font-weight: 650; }
.energy-grid dt::before {
  display: inline-block;
  inline-size: .6rem;
  block-size: .35rem;
  margin-inline-end: .3rem;
  border-radius: 1px;
  vertical-align: .1em;
  content: "";
}
.energy-grid .energy-intake dt::before { background: var(--meter-intake); }
.energy-grid .energy-target dt::before { border: 1px solid var(--meter-target); }
.energy-grid dd, .nutrition-table strong, .missing-value {
  font-family: var(--font-numeric);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}
.energy-grid dd { font-size: clamp(1.5rem, 6.8vw, 2.25rem); letter-spacing: -.025em; }
.energy-grid .energy-intake dd { color: var(--meter-intake); }
.energy-grid .missing-value { color: var(--on-dark-muted); font-weight: 500; }
.energy-meter {
  display: grid;
  gap: 3px;
  padding-block: 2px;
  border-radius: 2px;
  background: repeating-linear-gradient(to right, #ffffff1f 0 1px, transparent 1px 12.5%) #0d17155e;
}
.energy-lane { position: relative; block-size: 5px; }
.energy-band {
  position: absolute;
  inset-block: 0;
  inset-inline-start: min(var(--range-start), calc(100% - 2px));
  inline-size: max(2px, var(--range-span));
  border-radius: 1px;
}
.intake-band { background: var(--meter-intake); }
.target-band { border: 1px solid var(--meter-target); }
.nutrition-coverage {
  display: flex;
  flex-wrap: wrap;
  gap: .25rem .85rem;
  color: var(--on-dark-muted);
  font-size: .8125rem;
}
.nutrition-macros {
  padding: var(--space-4) var(--nutrition-gutter);
  border-radius: 0 0 var(--radius) var(--radius);
  background: var(--white);
}
.nutrition-table { table-layout: fixed; border-collapse: collapse; inline-size: 100%; }
.nutrition-table .nutrient-column { inline-size: var(--nutrient-column); }
.nutrition-table :is(th, td) { padding: .45rem .25rem .45rem 0; text-align: start; }
.nutrition-table tr + tr :is(th, td) { border-block-start: 1px solid var(--line-subtle); }
.nutrition-table th { font-size: .875rem; font-weight: 700; }
.nutrition-table .intake-value strong { color: var(--accent); }
.nutrition-table strong { font-size: clamp(1.125rem, 4.8vw, 1.375rem); }
.nutrition-table small, .nutrition-table .missing-value { color: var(--muted); font-size: .8rem; }
@container (inline-size < 17rem) {
  .energy-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-4); }
  .energy-label { display: flex; align-items: baseline; gap: .35rem; grid-column: 1 / -1; }
}
</style>
