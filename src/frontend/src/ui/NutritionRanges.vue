<script setup lang="ts">
import type { MealRanges } from '../core/types'
import { formatRange, nutrientLabels } from '../features/records/nutrition'

defineProps<{ ranges?: MealRanges; target?: MealRanges }>()
</script>

<template>
  <dl class="nutrient-grid">
    <div v-for="{ key, label, unit } in nutrientLabels" :key="key">
      <dt>{{ label }}</dt>
      <dd v-if="ranges"><strong>{{ formatRange(ranges[key]) }}</strong> <span>{{ unit }}</span></dd>
      <dd v-else class="muted">—</dd>
      <dd v-if="target" class="nutrient-target">目标 {{ formatRange(target[key]) }} {{ unit }}</dd>
    </div>
  </dl>
</template>
