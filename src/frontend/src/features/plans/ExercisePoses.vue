<script setup lang="ts">
import { ref } from 'vue'
import type { CatalogExercise } from './exerciseCatalog'

defineProps<{ exercise: CatalogExercise }>()
const labels = ['起始姿势', '发力姿势'] as const
const unavailable = ref(new Set<string>())
</script>

<template>
  <div v-if="exercise.images" class="pose-pair" :class="{ 'pose-single': exercise.images.length === 1 }">
    <figure v-for="(image, index) in exercise.images" :key="image">
      <img v-if="!unavailable.has(image)" :src="image" :alt="exercise.name + ' · ' + (exercise.poseLabels?.[index] ?? labels[index])"
        loading="lazy" decoding="async" @error="unavailable.add(image)" />
      <p v-else class="pose-unavailable">图片暂时无法显示</p>
      <figcaption>{{ exercise.poseLabels?.[index] ?? labels[index] }}</figcaption>
    </figure>
  </div>
  <p v-if="exercise.cues" class="exercise-cues">{{ exercise.cues }}</p>
</template>

<style scoped>
.pose-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-8); }
.pose-single { grid-template-columns: minmax(0, 24rem); }
.pose-pair figure { min-inline-size: 0; margin: 0; }
.pose-pair img, .pose-unavailable {
  inline-size: 100%;
  aspect-ratio: 1;
  border: 1px solid var(--line);
  border-radius: .5rem;
}
.pose-pair img { display: block; object-fit: contain; background: #fff; }
.pose-single img { aspect-ratio: 4 / 3; }
.pose-unavailable {
  display: grid;
  align-content: center;
  padding: var(--space-8);
  background: var(--surface-tint);
  text-align: center;
  color: var(--muted);
}
.pose-pair figcaption { padding-block-start: var(--space-4); text-align: center; color: var(--muted); }
.exercise-cues { overflow-wrap: anywhere; line-height: 1.5; }
</style>
