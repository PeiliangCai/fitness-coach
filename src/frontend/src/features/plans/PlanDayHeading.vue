<script setup lang="ts">
defineProps<{ index: number; title: string; rest?: boolean; headingId?: string }>()
</script>

<template>
  <header class="plan-day-banner" :class="{ 'plan-day-rest': rest }">
    <h3 :id="headingId" class="plan-day-heading" tabindex="-1">
      <span v-if="index >= 0" class="plan-day-ordinal">第 <strong>{{ index + 1 }}</strong> 天</span>
      <span v-else class="plan-day-ordinal">保留日</span>
      <span class="plan-day-name">{{ title }}</span>
    </h3>
    <p v-if="$slots.default" class="plan-day-meta"><slot /></p>
  </header>
</template>

<style scoped>
.plan-day-banner {
  display: grid;
  gap: var(--space-4);
  min-inline-size: 0;
  padding: var(--space-12);
  border-inline-start: 3px solid var(--teal);
  border-radius: .75rem;
  background: var(--teal-soft);
}
.plan-day-rest { border-inline-start-color: var(--line-strong); background: var(--surface-tint); }
.plan-day-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-4) var(--space-12); min-inline-size: 0; }
.plan-day-ordinal { color: var(--accent-dark); white-space: nowrap; font-size: 1rem; font-weight: 750; }
.plan-day-ordinal strong { font: 600 clamp(2rem, calc(1.5rem + 2.5vw), 2.75rem)/1 var(--font-numeric); font-variant-numeric: tabular-nums; }
.plan-day-rest .plan-day-ordinal { color: var(--teal); }
.plan-day-name { flex: 1 1 9rem; min-inline-size: 0; font-size: 1.25rem; line-height: 1.35; overflow-wrap: anywhere; }
.plan-day-meta { color: var(--muted); font-size: .875rem; overflow-wrap: anywhere; }
</style>
