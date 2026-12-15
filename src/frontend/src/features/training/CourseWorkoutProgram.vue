<script setup lang="ts">
import { computed, onActivated, onMounted, onUnmounted, ref, shallowRef, useId, watch } from 'vue'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { courseStepName, courseStepTarget } from '../plans/coursePlan'
import { courseProgramSections, courseProgramStart, visibleCourseSteps } from './courseProgram'
import type { courseSteps } from './courseWorkout'

const props = defineProps<{
  program: ReturnType<typeof courseSteps>
  currentIndex?: number
  complete: boolean
  visible: boolean
  resultText: (index: number) => string
}>()

const id = useId()
const scroller = ref<HTMLDivElement>()
const sections = computed(() => courseProgramSections(props.program))
const clippedLabels = shallowRef(new Set<number>())
const details = shallowRef<{ name: string; section?: string; trigger: HTMLElement }>()
let sizeObserver: ResizeObserver | undefined
let revealPending = true

function revealCurrent() {
  revealPending = true
  const list = scroller.value
  if (!props.visible || !list || !list.clientHeight) return
  if (props.currentIndex === undefined) {
    list.scrollTop = 0
  } else {
    const first = courseProgramStart(props.program.length, props.currentIndex)
    const row = list.querySelector<HTMLElement>(`[data-step-index="${first}"]`)
    if (!row) return
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top
  }
  revealPending = false
}

function measureLabels() {
  const list = scroller.value
  if (!props.visible || props.complete || !list?.clientHeight) return
  const clipped = new Set<number>()
  for (const row of list.querySelectorAll<HTMLElement>('[data-step-index]')) {
    const name = row.querySelector<HTMLElement>('.course-step-name')
    const section = row.querySelector<HTMLElement>('.course-step-section-label')
    if ((name && name.scrollHeight > name.clientHeight + 1) || (section && section.scrollWidth > section.clientWidth + 1)) {
      clipped.add(Number(row.dataset.stepIndex))
    }
  }
  clippedLabels.value = clipped
}

function showDetails(index: number, section: string | undefined, event: MouseEvent) {
  const trigger = event.currentTarget
  const step = props.program[index]?.step
  if (clippedLabels.value.has(index) && step && trigger instanceof HTMLElement) {
    details.value = { name: courseStepName(step), section, trigger }
  }
}

watch([() => props.currentIndex, () => props.visible], () => {
  revealCurrent()
  measureLabels()
}, { flush: 'post' })
watch(() => props.visible, (visible) => { if (!visible) details.value = undefined })
onMounted(() => {
  revealCurrent()
  if (!scroller.value) return
  sizeObserver = new ResizeObserver(() => {
    if (revealPending) revealCurrent()
    measureLabels()
  })
  sizeObserver.observe(scroller.value)
  void document.fonts.ready.then(measureLabels)
})
onUnmounted(() => sizeObserver?.disconnect())
onActivated(revealCurrent)
</script>

<template>
  <section v-if="sections.length" class="card course-program" :class="{ 'course-program-active': !complete }">
    <h2 :id="id">{{ complete ? '跟练记录' : '本次训练内容' }}</h2>
    <div ref="scroller" class="course-program-scroll" tabindex="0" role="region" :aria-labelledby="id"
      :style="{ '--course-visible-steps': visibleCourseSteps }">
      <div v-for="section in sections" :key="section.sectionIndex" class="course-program-section" :data-tone="section.sectionIndex % 7">
        <h3 v-if="complete">{{ section.title }}</h3>
        <ol class="course-step-list" role="list" :start="section.steps[0].index + 1">
          <li v-for="({ index, step }, sectionRow) in section.steps" :key="step.id" class="course-step-line"
            :data-step-index="index" :aria-current="currentIndex === index ? 'step' : undefined">
            <AppIcon class="course-step-icon" :name="resultText(index) ? 'check' : step.kind === 'rest' ? 'clock' : 'training'" />
            <component :is="!complete && clippedLabels.has(index) ? 'button' : 'div'" class="course-step-description"
              :type="!complete && clippedLabels.has(index) ? 'button' : undefined"
              :aria-haspopup="!complete && clippedLabels.has(index) ? 'dialog' : undefined"
              @click="showDetails(index, sectionRow === 0 ? section.title : undefined, $event)">
              <span v-if="(!complete && sectionRow === 0) || currentIndex === index" class="course-step-labels">
                <span v-if="!complete && sectionRow === 0" class="course-step-section-label">
                  <span class="sr-only">分段 </span>{{ section.title }}
                </span>
                <span v-if="currentIndex === index" class="course-current-label">当前项</span>
              </span>
              <strong class="course-step-name">{{ courseStepName(step) }}</strong>
            </component>
            <span class="course-step-value section-subtitle">
              <template v-if="resultText(index)"><span class="sr-only">已完成，实测 </span>{{ resultText(index) }}</template>
              <template v-else>{{ courseStepTarget(step) }}</template>
            </span>
          </li>
        </ol>
      </div>
    </div>
    <BottomSheet :open="!!details" title="完整步骤名称" :heading-id="id + '-step'"
      :return-focus="details?.trigger" @close="details = undefined">
      <p v-if="details?.section" class="section-subtitle">{{ details.section }}</p>
      <p v-if="details" class="course-step-full-name">{{ details.name }}</p>
    </BottomSheet>
  </section>
</template>

<style scoped>
.course-program {
  --course-teal: #216459;
  --course-plum: #775084;
  --course-blue: #315c88;
  --course-olive: #566118;
  --course-rose: #8e465e;
  min-inline-size: 0;
  gap: var(--space-8);
}
.course-program-active { container-type: inline-size; }
.course-program-scroll {
  position: relative;
  block-size: 12rem;
  block-size: clamp(10rem, 27svh, 13rem);
  overflow: auto;
  scrollbar-gutter: stable;
  padding: var(--space-4);
  overscroll-behavior-block: contain;
  border-radius: .5rem;
}
.course-program-scroll:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.course-program-active .course-program-scroll {
  --course-step-size: 4.5rem;
  block-size: auto;
  max-block-size: calc(var(--course-visible-steps) * var(--course-step-size));
  padding: 0;
  overflow-x: hidden;
  overflow-anchor: none;
  overscroll-behavior-y: contain;
  touch-action: pan-y pinch-zoom;
}
.course-program-section { --section-color: var(--course-teal); }
.course-program-section[data-tone="1"] { --section-color: var(--accent-dark); }
.course-program-section[data-tone="2"] { --section-color: var(--course-blue); }
.course-program-section[data-tone="3"] { --section-color: var(--course-plum); }
.course-program-section[data-tone="4"] { --section-color: var(--course-olive); }
.course-program-section[data-tone="5"] { --section-color: var(--warning); }
.course-program-section[data-tone="6"] { --section-color: var(--course-rose); }
.course-program-section + .course-program-section { margin-block-start: var(--space-8); }
.course-program-section h3 {
  border-inline-start: .2rem solid var(--section-color);
  padding: var(--space-4) var(--space-8);
  margin-block-end: var(--space-4);
  color: var(--section-color);
  font-size: .875rem;
  overflow-wrap: anywhere;
}
.course-step-list { display: grid; gap: var(--space-4); margin: 0; padding: 0; list-style: none; }
.course-step-line {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) fit-content(40%);
  align-items: center;
  gap: var(--space-8);
  padding: var(--space-8);
  border: 1px solid transparent;
  border-radius: .45rem;
  font-size: .95rem;
  overflow-wrap: anywhere;
}
.course-step-line[aria-current] { border-color: var(--accent-dark); background: var(--accent-soft); }
.course-step-description { display: grid; gap: var(--space-4); min-inline-size: 0; }
.course-current-label { color: var(--accent-dark); font-size: .8125rem; font-weight: 750; }
.course-step-icon { color: var(--muted); inline-size: 1rem; block-size: 1rem; }
.course-step-line[aria-current] .course-step-icon { color: var(--accent-dark); }
.course-step-value { text-align: end; }
.course-program-active .course-program-section { margin-block-start: 0; }
.course-program-active .course-step-list { gap: 0; }
.course-program-active .course-step-line {
  block-size: var(--course-step-size);
  grid-template-areas: "icon description value";
  grid-template-columns: auto minmax(0, 1fr) fit-content(36%);
  padding-block: var(--space-4);
  border-block-end-color: var(--line);
  line-height: 1.25;
}
.course-program-active .course-step-line[aria-current] { border-block-end-color: var(--accent-dark); }
.course-program-active .course-step-icon { grid-area: icon; }
.course-program-active .course-step-description { grid-area: description; align-self: stretch; align-content: center; }
.course-program-active .course-step-value { grid-area: value; }
.course-program-active .course-step-name {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.course-step-labels { display: flex; align-items: center; gap: var(--space-8); min-inline-size: 0; }
.course-step-labels .course-current-label { flex: none; }
.course-step-section-label {
  min-inline-size: 0;
  border-inline-start: .18rem solid var(--section-color);
  padding-inline-start: var(--space-4);
  color: var(--section-color);
  font-size: .8125rem;
  font-weight: 750;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
button.course-step-description {
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  text-align: start;
}
button.course-step-description .course-step-name { text-decoration: underline dotted; text-underline-offset: .15em; }
button.course-step-description:focus-visible { outline-offset: -2px; }
.course-step-full-name { overflow-wrap: anywhere; }
@media (max-width: 360px) {
  .course-program:not(.course-program-active) .course-step-line {
    grid-template-columns: auto minmax(0, 1fr);
    column-gap: var(--space-8);
    row-gap: var(--space-4);
  }
  .course-program:not(.course-program-active) .course-step-value { grid-column: 2; text-align: start; }
}
@container (max-width: 17rem) {
  .course-program-active .course-program-scroll { --course-step-size: 6.25rem; }
  .course-program-active .course-step-line {
    grid-template-areas: "icon description" ". value";
    grid-template-columns: auto minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto;
    gap: var(--space-4) var(--space-8);
  }
  .course-program-active .course-step-value { text-align: start; }
}
@media (prefers-color-scheme: dark) {
  .course-program {
    --course-teal: #99d8ca;
    --course-plum: #d7aade;
    --course-blue: #a5c9ee;
    --course-olive: #cad78d;
    --course-rose: #f1aec0;
  }
}
</style>
