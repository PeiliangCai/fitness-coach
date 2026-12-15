<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { formatRange, nutrientLabels } from '../records/nutrition'
import type { NutritionTarget } from '../records/types'
import { nutritionProfileSummary, type NutritionProfileSnapshot } from './nutritionIntake'

const props = defineProps<{ target: NutritionTarget; profile?: NutritionProfileSnapshot }>()

const energyLabel = computed(() => props.target.energyEstimate === 'reference' ? '成人热量参考区间'
  : props.target.energyEstimate === 'personal' ? '个人热量起始区间' : '每日热量区间')
const macros = nutrientLabels.filter(({ key }) => key !== 'kcal')
const profileSummary = computed(() => props.profile ? nutritionProfileSummary(props.profile) : [])
const preview = computed(() => {
  if (props.target.summary) return props.target.summary
  const text = props.target.explanation.trim()
  if (text.length <= 100) return text
  const first = text.split(/(?<=[。！？])|\n/u).find((part) => part.trim())?.trim() ?? ''
  return first.length > 0 && first.length <= 100 ? first : text.slice(0, 95).trimEnd() + '…'
})
const showDetails = computed(() => props.target.explanation.trim() !== preview.value.trim())
const detailHeadingId = useId()
const detailOpen = ref(false)
const detailTrigger = ref<HTMLButtonElement>()
</script>

<template>
  <div class="nutrition-target">
    <dl class="nutrition-target-values" aria-label="每日热量和宏量营养素">
      <div class="nutrition-energy">
        <dt>{{ energyLabel }}</dt>
        <dd><strong>{{ formatRange(target.ranges.kcal) }}</strong> <span>千卡</span></dd>
      </div>
      <div v-for="{ key, label, unit } in macros" :key="key" class="nutrition-macro">
        <dt>{{ label }}</dt>
        <dd><strong>{{ formatRange(target.ranges[key]) }}</strong> <span>{{ unit }}</span></dd>
      </div>
    </dl>
    <p v-if="preview" class="nutrition-preview">{{ preview }}</p>
    <section v-if="target.basis?.length" class="nutrition-notes" aria-label="估算依据">
      <h4>估算依据</h4>
      <ul><li v-for="(point, index) in target.basis" :key="index">{{ point }}</li></ul>
    </section>
    <section v-if="target.adjustment" class="nutrition-notes" aria-label="如何调整">
      <h4>如何调整</h4>
      <p>{{ target.adjustment }}</p>
    </section>
    <button v-if="showDetails || profile" ref="detailTrigger" type="button" class="button ghost nutrition-detail-trigger"
      aria-haspopup="dialog" @click="detailOpen = true">查看详细说明</button>
    <BottomSheet :open="detailOpen" title="营养目标说明" :heading-id="detailHeadingId" :return-focus="detailTrigger"
      @close="detailOpen = false">
      <div class="nutrition-notes" data-feedback-activity="nutrition_draft">
        <p v-if="showDetails">{{ target.explanation }}</p>
        <template v-if="profile">
          <h3>本次身体资料</h3>
          <p v-if="profileSummary.length">{{ profileSummary.join(' · ') }}</p>
          <p v-else>已跳过补充，使用成人参考区间。</p>
        </template>
      </div>
    </BottomSheet>
  </div>
</template>

<style scoped>
.nutrition-target, .nutrition-notes { display: grid; min-inline-size: 0; gap: var(--space-8); overflow-wrap: anywhere; }
.nutrition-target { gap: var(--space-16); }
.nutrition-target-values {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-8);
  margin: 0;
}
.nutrition-energy, .nutrition-macro { display: grid; gap: var(--space-4); padding: var(--space-12); border-radius: .75rem; }
.nutrition-energy { grid-column: 1 / -1; background: var(--accent-soft); }
.nutrition-macro { align-content: start; padding-inline: var(--space-8); background: var(--surface-tint); }
.nutrition-target-values dt, .nutrition-target-values span { color: var(--muted); }
.nutrition-target-values dd { margin: 0; }
.nutrition-target-values strong { font-family: var(--font-numeric); font-weight: 600; font-variant-numeric: tabular-nums; }
.nutrition-energy strong { font-size: 2rem; line-height: 1; }
.nutrition-macro dd { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--space-4); }
.nutrition-macro dd span { font-size: .8125rem; }
.nutrition-macro strong { font-size: 1.25rem; line-height: 1.2; }
.nutrition-preview, .nutrition-notes p { white-space: pre-wrap; }
.nutrition-notes h3, .nutrition-notes h4 { margin: 0; font-size: 1rem; }
.nutrition-notes ul { display: grid; gap: var(--space-8); margin: 0; padding-inline-start: var(--space-24); }
.nutrition-detail-trigger { justify-self: start; }
@media (min-width: 28rem) { .nutrition-macro { padding-inline: var(--space-12); } }
</style>
