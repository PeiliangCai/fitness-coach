<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, useId } from 'vue'
import { newId } from '../../core/client'
import type { CourseActionStep, CoursePlan, CourseSection, CourseSide, CourseStep } from '../../core/types'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { courseSideLabels, courseStepTarget, isCourseAction, parseCourseStep } from './coursePlan'
import ExercisePicker from './ExercisePicker.vue'
import { coursePreviewStats } from './planPresentation'

const course = defineModel<CoursePlan>({ required: true })
const activeSection = ref(coursePreviewStats(course.value).collapsible ? undefined : course.value.sections[0]?.id)
const activeStep = ref<string>()
const validationVisible = ref(false)
const announcement = ref('')
const id = useId()
const libraryId = useId()
const addSectionButton = ref<HTMLButtonElement>()
const library = shallowRef<{ step: CourseActionStep; trigger: HTMLButtonElement }>()
const previousChoices = reactive(new Map<string, Pick<CourseActionStep, 'name' | 'catalogId'>>())
const sections = computed(() => course.value.sections)

function invalidSection(section: CourseSection) { return !section.title.trim() || [...section.title.trim()].length > 300 }

function revealInvalidStep() {
  validationVisible.value = true
  const section = sections.value.find((entry) => invalidSection(entry) || entry.steps.some((step) => !parseCourseStep(step)))
  if (section) {
    activeSection.value = section.id
    activeStep.value = section.steps.find((step) => !parseCourseStep(step))?.id
  }
}

defineExpose({ revealInvalidStep })

function sectionButtonId(section: CourseSection) { return `${id}-section-${encodeURIComponent(section.id)}` }
function stepButtonId(step: CourseStep) { return `${id}-step-${encodeURIComponent(step.id)}` }
function focus(id: string) { void nextTick(() => document.getElementById(id)?.focus()) }

function toggleSection(section: CourseSection) {
  activeSection.value = activeSection.value === section.id ? undefined : section.id
  activeStep.value = undefined
}

function addSection() {
  const section: CourseSection = { id: newId(), title: `第 ${sections.value.length + 1} 段`, steps: [] }
  sections.value.push(section)
  activeSection.value = section.id
  activeStep.value = undefined
  focus(sectionButtonId(section))
}

function moveSection(index: number, direction: number) {
  const [section] = sections.value.splice(index, 1)
  if (!section) return
  sections.value.splice(index + direction, 0, section)
  announcement.value = `已将「${section.title}」移到第 ${index + direction + 1} 段。`
  focus(sectionButtonId(section))
}

function removeSection(index: number) {
  const [section] = sections.value.splice(index, 1)
  if (!section) return
  for (const step of section.steps) previousChoices.delete(step.id)
  const next = sections.value[index] ?? sections.value[index - 1]
  activeStep.value = undefined
  activeSection.value = next?.id
  announcement.value = `已移除「${section.title}」。`
  if (next) focus(sectionButtonId(next))
  else void nextTick(() => addSectionButton.value?.focus())
}

function addStep(section: CourseSection, kind: 'open' | 'rest') {
  const id = newId()
  const step = kind === 'open' ? { id, kind, name: '' } : { id, kind, seconds: 0 }
  section.steps.push(step)
  activeStep.value = step.id
  focus(`${stepButtonId(step)}-input`)
}

function stepName(step: CourseStep) {
  return isCourseAction(step) ? step.name || '待命名动作' : '休息'
}

function stepTarget(step: CourseStep) {
  if (step.kind === 'reps' && !step.reps) return '填写次数'
  if ('seconds' in step && !step.seconds) return '填写秒数'
  return courseStepTarget(step)
}

function moveStep(section: CourseSection, index: number, direction: number) {
  const [step] = section.steps.splice(index, 1)
  if (!step) return
  section.steps.splice(index + direction, 0, step)
  announcement.value = `已将「${stepName(step)}」移到本段第 ${index + direction + 1} 步。`
  focus(stepButtonId(step))
}

function moveStepToSection(section: CourseSection, index: number, event: Event) {
  const target = sections.value.find(({ id }) => id === (event.target as HTMLSelectElement).value)
  if (!target || target === section) return
  const [step] = section.steps.splice(index, 1)
  if (!step) return
  target.steps.push(step)
  activeSection.value = target.id
  announcement.value = `已将「${stepName(step)}」移到「${target.title}」。`
  focus(stepButtonId(step))
}

function removeStep(section: CourseSection, index: number) {
  const [step] = section.steps.splice(index, 1)
  if (!step) return
  previousChoices.delete(step.id)
  activeStep.value = undefined
  announcement.value = `已移除「${stepName(step)}」。`
  const next = section.steps[index] ?? section.steps[index - 1]
  focus(next ? stepButtonId(next) : `${sectionButtonId(section)}-add`)
}

function changeTarget(section: CourseSection, index: number, step: CourseActionStep, event: Event) {
  const kind = (event.target as HTMLSelectElement).value
  if (step.kind === kind) return
  const { id, name, catalogId, side, weightKg } = step
  const action = {
    id, name,
    ...(catalogId === undefined ? {} : { catalogId }),
    ...(side === undefined ? {} : { side }),
    ...(weightKg === undefined ? {} : { weightKg }),
  }
  if (kind === 'reps') section.steps[index] = { ...action, kind, reps: 0 }
  else if (kind === 'duration') section.steps[index] = { ...action, kind, seconds: 0 }
  else section.steps[index] = { ...action, kind: 'open' }
}

function changeSide(step: CourseActionStep, event: Event) {
  const side = (event.target as HTMLSelectElement).value as CourseSide | ''
  if (side) step.side = side
  else delete step.side
}

function changeName(step: CourseActionStep, event: Event) {
  step.name = (event.target as HTMLInputElement).value
  delete step.catalogId
  previousChoices.delete(step.id)
}

function openLibrary(step: CourseActionStep, event: MouseEvent) {
  library.value = { step, trigger: event.currentTarget as HTMLButtonElement }
}

function useCustomExercise() {
  const step = library.value?.step
  library.value = undefined
  if (step) focus(`${stepButtonId(step)}-input`)
}

function chooseExercise(name: string, catalogId: string) {
  const step = library.value?.step
  if (step && (step.name !== name || step.catalogId !== catalogId)) {
    previousChoices.set(step.id, { name: step.name, catalogId: step.catalogId })
    step.name = name
    step.catalogId = catalogId
    announcement.value = `已选择「${name}」。`
  }
  library.value = undefined
}

function undoChoice(step: CourseActionStep) {
  const previous = previousChoices.get(step.id)
  if (!previous) return
  step.name = previous.name
  if (previous.catalogId === undefined) delete step.catalogId
  else step.catalogId = previous.catalogId
  previousChoices.delete(step.id)
  announcement.value = '已撤销动作选择。'
  focus(`${stepButtonId(step)}-library`)
}
</script>

<template>
  <section class="course-editor" :aria-labelledby="`${id}-heading`">
    <h3 :id="`${id}-heading`">课程分段</h3>
    <ol class="course-sections">
      <li v-for="(section, sectionIndex) in sections" :key="section.id" class="course-section">
        <button :id="sectionButtonId(section)" type="button" class="course-row"
          :aria-expanded="activeSection === section.id"
          :aria-controls="activeSection === section.id ? `${sectionButtonId(section)}-content` : undefined"
          @click="toggleSection(section)">
          <strong>{{ section.title || '待命名分段' }}</strong>
          <span>
            <span v-if="validationVisible && (invalidSection(section) || section.steps.some((step) => !parseCourseStep(step)))"
              class="course-row-error">需检查 · </span>{{ section.steps.length }} 步
          </span>
          <AppIcon name="arrow-right" />
        </button>
        <div v-if="activeSection === section.id" :id="`${sectionButtonId(section)}-content`" class="course-section-content">
          <label class="field">分段名称
            <input v-model="section.title" required maxlength="300" />
          </label>
          <div class="actions course-reorder">
            <button v-if="sections.length > 1" type="button" class="button ghost" :disabled="sectionIndex === 0"
              @click="moveSection(sectionIndex, -1)">上移分段</button>
            <button v-if="sections.length > 1" type="button" class="button ghost" :disabled="sectionIndex === sections.length - 1"
              @click="moveSection(sectionIndex, 1)">下移分段</button>
            <button type="button" class="button ghost danger" @click="removeSection(sectionIndex)">移除分段</button>
          </div>
          <ol v-if="section.steps.length" class="course-steps">
            <li v-for="(step, stepIndex) in section.steps" :key="step.id" class="course-step">
              <button :id="stepButtonId(step)" type="button" class="course-row"
                :aria-expanded="activeStep === step.id"
                :aria-controls="activeStep === step.id ? `${stepButtonId(step)}-content` : undefined"
                @click="activeStep = activeStep === step.id ? undefined : step.id">
                <strong>{{ stepName(step) }}</strong>
                <span>
                  <span v-if="validationVisible && !parseCourseStep(step)" class="course-row-error">需检查 · </span>{{ stepTarget(step) }}
                  <template v-if="isCourseAction(step) && step.side"> · {{ courseSideLabels[step.side] }}</template>
                  <template v-if="isCourseAction(step) && step.weightKg != null"> · {{ step.weightKg }} kg</template>
                </span>
                <AppIcon name="arrow-right" />
              </button>
              <div v-if="activeStep === step.id" :id="`${stepButtonId(step)}-content`" class="course-step-content">
                <template v-if="isCourseAction(step)">
                  <label class="field">动作名称
                    <input :id="`${stepButtonId(step)}-input`" :value="step.name" required maxlength="300"
                      placeholder="例如 交替侧弓步" @input="changeName(step, $event)" />
                  </label>
                  <div class="actions">
                    <button :id="`${stepButtonId(step)}-library`" type="button" class="button secondary"
                      aria-haspopup="dialog" @click="openLibrary(step, $event)">从动作库选择</button>
                    <button v-if="previousChoices.has(step.id)" type="button" class="button ghost"
                      @click="undoChoice(step)">撤销选取</button>
                  </div>
                  <div class="field-grid course-target-fields">
                    <label class="field">目标方式
                      <select :value="step.kind" @change="changeTarget(section, stepIndex, step, $event)">
                        <option value="open">自由完成</option>
                        <option value="reps">按次数</option>
                        <option value="duration">按时间</option>
                      </select>
                    </label>
                    <label v-if="step.kind === 'reps'" class="field">次数（次）
                      <input :value="step.reps || ''" type="number" inputmode="numeric" required min="1" step="1"
                        @input="step.reps = ($event.target as HTMLInputElement).valueAsNumber || 0" />
                    </label>
                    <label v-else-if="step.kind === 'duration'" class="field">时长（秒）
                      <input :value="step.seconds || ''" type="number" inputmode="numeric" required min="1" step="1"
                        @input="step.seconds = ($event.target as HTMLInputElement).valueAsNumber || 0" />
                    </label>
                    <label class="field">侧别
                      <select :value="step.side ?? ''" @change="changeSide(step, $event)">
                        <option value="">未指定</option>
                        <option v-for="(label, side) in courseSideLabels" :key="side" :value="side">{{ label }}</option>
                      </select>
                    </label>
                    <label class="field">目标重量（kg）
                      <input :value="step.weightKg ?? ''" type="number" inputmode="decimal" min="0" step="any"
                        placeholder="可留空" @input="step.weightKg = ($event.target as HTMLInputElement).value === ''
                          ? null : ($event.target as HTMLInputElement).valueAsNumber" />
                    </label>
                  </div>
                </template>
                <label v-else class="field">休息（秒）
                  <input :id="`${stepButtonId(step)}-input`" :value="step.seconds || ''" type="number" inputmode="numeric"
                    required min="1" step="1" @input="step.seconds = ($event.target as HTMLInputElement).valueAsNumber || 0" />
                </label>
                <label v-if="sections.length > 1" class="field">所属分段
                  <select :value="section.id" @change="moveStepToSection(section, stepIndex, $event)">
                    <option v-for="entry in sections" :key="entry.id" :value="entry.id">{{ entry.title || '待命名分段' }}</option>
                  </select>
                </label>
                <div class="actions course-reorder">
                  <button v-if="section.steps.length > 1" type="button" class="button ghost" :disabled="stepIndex === 0"
                    @click="moveStep(section, stepIndex, -1)">上移</button>
                  <button v-if="section.steps.length > 1" type="button" class="button ghost" :disabled="stepIndex === section.steps.length - 1"
                    @click="moveStep(section, stepIndex, 1)">下移</button>
                  <button type="button" class="button ghost danger" @click="removeStep(section, stepIndex)">移除这一步</button>
                </div>
              </div>
            </li>
          </ol>
          <div class="actions">
            <button :id="`${sectionButtonId(section)}-add`" type="button" class="button secondary"
              @click="addStep(section, 'open')">＋ 动作</button>
            <button type="button" class="button secondary" @click="addStep(section, 'rest')">＋ 休息</button>
          </div>
        </div>
      </li>
    </ol>
    <button ref="addSectionButton" type="button" class="button secondary course-add-section" @click="addSection">＋ 添加分段</button>
    <p class="sr-only" role="status">{{ announcement }}</p>
  </section>

  <BottomSheet :open="!!library" title="动作库" :heading-id="libraryId" :return-focus="library?.trigger" @close="library = undefined">
    <ExercisePicker v-if="library" :current-name="library.step.name" :current-catalog-id="library.step.catalogId"
      :suggest-for="library.step.name" @choose="chooseExercise" @manual="useCustomExercise" />
  </BottomSheet>
</template>

<style scoped>
.course-editor, .course-section-content, .course-step-content { display: grid; gap: var(--space-8); min-width: 0; }
.course-sections, .course-steps { display: grid; gap: var(--space-8); padding: 0; margin: 0; list-style: none; }
.course-section, .course-step { min-width: 0; border: 1px solid var(--line); border-radius: var(--radius); }
.course-section { background: var(--white); }
.course-step { background: var(--surface-tint); }
.course-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, auto) auto;
  align-items: center;
  gap: var(--space-8);
  width: 100%;
  min-height: var(--touch-target, 3rem);
  padding: var(--space-8) var(--space-12);
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: var(--ink);
  cursor: pointer;
  text-align: start;
}
.course-row strong, .course-row span { overflow-wrap: anywhere; }
.course-row span, .course-row .app-icon { color: var(--muted); }
.course-row span { font-size: .85rem; text-align: end; }
.course-row .course-row-error { color: var(--danger); }
.course-row .app-icon { inline-size: 1.125rem; block-size: 1.125rem; }
.course-row[aria-expanded="true"] .app-icon { rotate: 90deg; }
.course-row[aria-expanded="true"], .course-row:active { background: var(--teal-soft); }
.course-section-content, .course-step-content { padding: 0 var(--space-12) var(--space-12); }
.course-target-fields { grid-template-columns: repeat(auto-fit, minmax(min(100%, 7.5rem), 1fr)); }
.course-reorder { gap: var(--space-8); }
.course-reorder .button { padding-inline: var(--space-8); }
.course-add-section { justify-self: start; }
</style>
