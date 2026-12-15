<script setup lang="ts">
defineProps<{
  foods: { name: string; amount?: string; note?: string }[]
  label: string
  compact?: boolean
}>()
</script>

<template>
  <ul class="food-list" :class="{ 'food-list-compact': compact }" :aria-label="label">
    <li v-for="(food, index) in foods" :key="index">
      <strong>{{ food.name }}</strong>
      <span v-if="food.amount" class="food-amount">{{ food.amount }}</span>
      <p v-if="food.note" class="food-note">{{ food.note }}</p>
    </li>
  </ul>
</template>

<style scoped>
.food-list { display: grid; gap: .5rem; padding: 0; margin: 0; list-style: none; }
.food-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  min-width: 0;
  gap: .25rem .75rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.food-list strong { flex: 1 1 8rem; min-width: 0; font-weight: 650; }
.food-amount { min-width: 0; color: var(--ink); }
.food-note { flex: 1 1 100%; color: var(--muted); font-size: .875rem; }
.food-list-compact .food-note {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
</style>
