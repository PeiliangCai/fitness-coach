<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type { CoursePlan } from '../../core/types'
import AppIcon from '../../ui/AppIcon.vue'
import { additionalCourseSide, courseStepTarget } from './coursePlan'
import { coursePreviewStats } from './planPresentation'

const props = defineProps<{ course: CoursePlan }>()
const sectionListId = useId()
const expanded = ref(new Set<string>())
const collapsible = computed(() => coursePreviewStats(props.course).collapsible)
const expandableSections = computed(() => props.course.sections.filter(({ steps }) => steps.length))
const allExpanded = computed(() => expandableSections.value.every(({ id }) => expanded.value.has(id)))

function toggle(id: string) {
  if (expanded.value.has(id)) expanded.value.delete(id)
  else expanded.value.add(id)
}

function toggleAll() {
  expanded.value = new Set(allExpanded.value ? [] : expandableSections.value.map(({ id }) => id))
}
</script>

<template>
  <div class="course-preview">
    <div v-if="collapsible && expandableSections.length > 1" class="preview-toolbar">
      <h4>训练内容</h4>
      <button type="button" class="button ghost preview-toggle" :aria-controls="sectionListId"
        @click="toggleAll">{{ allExpanded ? '收起全部' : '展开全部步骤' }}</button>
    </div>
    <ol :id="sectionListId" class="preview-sections" aria-label="课程分段">
      <li v-for="(section, index) in course.sections" :key="section.id" class="preview-section"
        :class="{ 'preview-section-collapsible': collapsible }">
        <button v-if="collapsible && section.steps.length" type="button" class="preview-section-toggle"
          :aria-expanded="expanded.has(section.id)"
          :aria-controls="expanded.has(section.id) ? `${sectionListId}-${index}` : undefined" @click="toggle(section.id)">
          <strong>{{ section.title }}</strong>
          <span>{{ section.steps.length }} 步</span>
          <AppIcon name="chevron-right" />
        </button>
        <strong v-else class="preview-section-title">{{ section.title }}</strong>
        <ol v-if="section.steps.length && (!collapsible || expanded.has(section.id))" :id="`${sectionListId}-${index}`"
          class="preview-steps" :aria-label="section.title">
          <li v-for="step in section.steps" :key="step.id" class="preview-step" :class="{ 'preview-rest': step.kind === 'rest' }">
            <template v-if="step.kind === 'rest'">
              <span>休息</span>
              <span>{{ courseStepTarget(step) }}</span>
            </template>
            <template v-else>
              <strong>{{ step.name }}</strong>
              <div class="preview-target">
                <span>{{ courseStepTarget(step) }}</span>
                <span v-if="additionalCourseSide(step)">{{ additionalCourseSide(step) }}</span>
                <span v-if="step.weightKg != null">{{ step.weightKg }} kg</span>
              </div>
            </template>
          </li>
        </ol>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.course-preview, .preview-sections, .preview-steps { display: grid; gap: var(--space-8); margin: 0; padding: 0; list-style: none; }
.preview-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-4) var(--space-8); }
.preview-toggle { margin-inline-end: calc(-1 * var(--space-8)); padding-inline: var(--space-8); }
.preview-section { display: grid; gap: var(--space-8); min-inline-size: 0; overflow-wrap: anywhere; }
.preview-section-title { color: var(--teal); }
.preview-section-collapsible { border: 1px solid var(--line-strong); border-radius: .75rem; background: var(--white); }
.preview-section-collapsible .preview-section-title { padding: var(--space-12); }
.preview-section-collapsible .preview-steps { padding: 0 var(--space-8) var(--space-8); }
.preview-section-toggle {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, auto) auto;
  align-items: center;
  gap: var(--space-8);
  min-block-size: var(--touch-target);
  padding: var(--space-8) var(--space-12);
  border: 0;
  border-radius: inherit;
  background: var(--white);
  color: var(--ink);
  text-align: start;
}
.preview-section-toggle span { color: var(--muted); font-size: .875rem; }
.preview-section-toggle .app-icon { inline-size: 1.125rem; block-size: 1.125rem; color: var(--teal); }
.preview-section-toggle[aria-expanded="true"] { background: var(--teal-soft); }
.preview-section-toggle[aria-expanded="true"] .app-icon { rotate: 90deg; }
.preview-section-toggle:active { background: var(--teal-pressed); }
.preview-step {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, auto);
  gap: var(--space-8);
  align-items: baseline;
  min-width: 0;
  border-radius: .45rem;
  padding: var(--space-8) var(--space-12);
  background: var(--surface-tint);
}
.preview-target { display: flex; flex-wrap: wrap; justify-content: end; gap: .15rem .65rem; }
.preview-rest { background: transparent; }
.preview-target, .preview-rest { color: var(--muted); font-size: .85rem; font-variant-numeric: tabular-nums; }
@media (max-width: 22rem) {
  .preview-step:not(.preview-rest) { grid-template-columns: 1fr; }
  .preview-target { justify-content: start; }
}
</style>
