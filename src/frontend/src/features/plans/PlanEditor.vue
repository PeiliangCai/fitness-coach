<script setup lang="ts">
import { computed, nextTick, ref, shallowReactive, shallowRef, useId } from 'vue'
import { newId } from '../../core/client'
import type { CoursePlan } from '../../core/types'
import { useUpdateGuard } from '../../platform/updates'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import type { Exercise, PlanDay, PlanTemplate } from '../records/types'
import CourseDayEditor from './CourseDayEditor.vue'
import ExercisePicker from './ExercisePicker.vue'
import PlanDayHeading from './PlanDayHeading.vue'
import PlanDayNavigation from './PlanDayNavigation.vue'
import { planDayDetails } from './planPresentation'
import { maxPlanRounds, planRounds } from './planSchedule'
import { parsePlanTemplate } from './template'

const props = withDefaults(defineProps<{
  template?: PlanTemplate
  startDate: string
  lockStartDate?: boolean
  lockedDayCount?: number
  lockLength?: boolean
  usedDayCount?: number
  initialDayIndex?: number
  submitLabel?: string
  busy?: boolean
}>(), {
  submitLabel: '保存并启用',
  lockedDayCount: 0,
  usedDayCount: 0,
})

const emit = defineEmits<{
  save: [template: PlanTemplate, startDate: string]
  cancel: []
}>()

function emptyExercise(): Exercise {
  return {
    id: newId(),
    name: '',
    sets: 3,
    repsMin: 8,
    repsMax: 12,
    weightKg: 0,
    restSeconds: 120,
    progression: '',
  }
}

type DayFormat = PlanDay['type'] | 'course'
const defaultTitles: Record<DayFormat, string> = { train: '训练日', course: '跟练日', rest: '休息日' }
const formatDrafts = new WeakMap<PlanDay, { exercises?: Exercise[]; course?: CoursePlan }>()

function dayFormat(day: PlanDay): DayFormat { return day.course ? 'course' : day.type }

function emptyCourse(): CoursePlan {
  return { sections: [{ id: newId(), title: '第 1 段', steps: [] }] }
}

function emptyDay(format: DayFormat): PlanDay {
  return {
    title: defaultTitles[format],
    type: format === 'rest' ? 'rest' : 'train',
    exercises: format === 'train' ? [emptyExercise()] : [],
    ...(format === 'course' ? { course: emptyCourse() } : {}),
  }
}

const name = ref(props.template?.name ?? '')
const start = ref(props.startDate)
const rounds = ref<number | string>(props.template ? planRounds(props.template) : 1)
const days = ref(props.template?.days.map((day) => ({
  ...day,
  exercises: day.exercises.map((exercise) => ({ ...exercise })),
  ...(day.course ? { course: { sections: day.course.sections.map((section) => ({
    ...section, steps: section.steps.map((step) => ({ ...step })),
  })) } } : {}),
})) ?? [emptyDay('train')])
const originalPlan = JSON.stringify([name.value, start.value, rounds.value, days.value])
useUpdateGuard(() => JSON.stringify([name.value, start.value, rounds.value, days.value]) !== originalPlan ? 'draft' : undefined)
const dayKeys = ref(days.value.map(() => newId()))
const selectedKey = ref(dayKeys.value[props.initialDayIndex ?? 0] ?? dayKeys.value[0])
const selectedIndex = computed({
  get: () => dayKeys.value.indexOf(selectedKey.value ?? ''),
  set: (index: number) => { selectedKey.value = dayKeys.value[index] },
})
const selectedDay = computed(() => days.value[selectedIndex.value])
const checkedDays = ref(new Set<string>())
const checkAllDays = ref(false)
const invalidDays = computed(() => days.value.map((day, index) =>
  (checkAllDays.value || checkedDays.value.has(dayKeys.value[index]!)) && !validDay(day)))
const error = ref('')
const errorSummary = ref<HTMLElement>()
const scheduleHeadingId = useId()
const selectedDayId = useId()
const selectedHeadingId = useId()
const roundsHelpId = useId()
const minimumRounds = computed(() => Math.max(1, Math.ceil(props.usedDayCount / days.value.length)))
const dayCount = computed(() => typeof rounds.value === 'number' && Number.isInteger(rounds.value)
  && rounds.value >= minimumRounds.value && rounds.value <= maxPlanRounds ? rounds.value * days.value.length : undefined)
const dayHeadingId = useId()
const dayFormId = useId()
const libraryId = useId()
const dayEditor = shallowRef<{ key: string; trigger?: HTMLElement }>()
const dayIndex = computed(() => dayKeys.value.indexOf(dayEditor.value?.key ?? ''))
const editingDay = computed(() => days.value[dayIndex.value])
const dayError = ref('')
const dayErrorSummary = ref<HTMLElement>()
const courseEditor = ref<InstanceType<typeof CourseDayEditor>>()
const editSelectedButton = ref<HTMLButtonElement>()
const addTrainingDay = ref<HTMLButtonElement>()
const library = shallowRef<{ exercise: Exercise; trigger: HTMLButtonElement }>()
const previousNames = shallowReactive(new WeakMap<Exercise, string>())
const announcement = ref('')

function openLibrary(exercise: Exercise, event: MouseEvent) {
  if (!(event.currentTarget instanceof HTMLButtonElement)) return
  library.value = { exercise, trigger: event.currentTarget }
}

function closeLibrary() {
  library.value = undefined
}

function exerciseNameId(exercise: Exercise) {
  return `${dayHeadingId}-${exercise.id}-name`
}

function useCustomExercise() {
  const exercise = library.value?.exercise
  closeLibrary()
  if (exercise) void nextTick(() => document.getElementById(exerciseNameId(exercise))?.focus({ preventScroll: true }))
}

function chooseExercise(name: string) {
  const exercise = library.value?.exercise
  if (!exercise) return
  if (exercise.name !== name) {
    previousNames.set(exercise, exercise.name)
    exercise.name = name
    announcement.value = '已选择' + name + '。'
  }
  closeLibrary()
}

async function undoExerciseChoice(exercise: Exercise, event: MouseEvent) {
  const previous = previousNames.get(exercise)
  if (previous === undefined) return
  const trigger = (event.currentTarget as HTMLButtonElement).previousElementSibling
  previousNames.delete(exercise)
  exercise.name = previous
  announcement.value = '已撤销动作选择。'
  await nextTick()
  if (trigger instanceof HTMLButtonElement) trigger.focus({ preventScroll: true })
}

function openDay(key: string, trigger?: HTMLElement) {
  dayError.value = ''
  selectedKey.value = key
  dayEditor.value = { key, trigger }
}

function closeDay() {
  closeLibrary()
  if (dayEditor.value && editingDay.value) checkedDays.value.add(dayEditor.value.key)
  dayEditor.value = undefined
}

function validDay(day: PlanDay) {
  return Boolean(parsePlanTemplate({ name: '计划日程', days: [day] }))
}

function dayValidationError(day?: PlanDay) {
  if (!day?.title.trim()) return '请填写日程名称。'
  return day?.course ? '请填写分段和动作名称。跟练日至少需要一个动作，次数和秒数须为正整数。'
    : '请填写日程名称和训练动作。训练日需要至少一个有效动作，次数上限须不小于下限。'
}

async function finishDay() {
  if (!editingDay.value || !validDay(editingDay.value)) {
    dayError.value = dayValidationError(editingDay.value)
    await nextTick()
    courseEditor.value?.revealInvalidStep()
    dayErrorSummary.value?.focus()
    return
  }
  closeDay()
}

function addDay(format: DayFormat, event: MouseEvent) {
  const key = newId()
  days.value.push(emptyDay(format))
  dayKeys.value.push(key)
  openDay(key, event.currentTarget as HTMLElement)
}

function removeDay() {
  const index = dayIndex.value
  if (index < props.lockedDayCount || props.lockLength || days.value.length <= 1) return
  const removedKey = dayKeys.value[index]!
  const nextKey = dayKeys.value[index + 1] ?? dayKeys.value[index - 1]
  closeDay()
  days.value.splice(index, 1)
  dayKeys.value.splice(index, 1)
  checkedDays.value.delete(removedKey)
  selectedKey.value = nextKey
  void nextTick(() => (editSelectedButton.value ?? document.getElementById(selectedHeadingId) ?? addTrainingDay.value)?.focus())
}

function changeFormat(day: PlanDay, event: Event) {
  const format = (event.target as HTMLSelectElement).value as DayFormat
  const previous = dayFormat(day)
  if (previous === format) return
  const drafts = formatDrafts.get(day) ?? {}
  if (day.course) drafts.course = day.course
  if (previous === 'train') drafts.exercises = day.exercises
  formatDrafts.set(day, drafts)

  if (day.title === defaultTitles[previous]) day.title = defaultTitles[format]
  day.type = format === 'rest' ? 'rest' : 'train'
  day.exercises = format === 'train' ? drafts.exercises ?? [emptyExercise()] : []
  if (format === 'course') day.course = drafts.course ?? emptyCourse()
  else delete day.course
  dayError.value = ''
}

function submit() {
  error.value = ''
  checkAllDays.value = true
  const template = parsePlanTemplate({ name: name.value.trim(), days: days.value, repeatCount: rounds.value })
  if (dayCount.value === undefined) {
    error.value = `请输入 ${minimumRounds.value}–${maxPlanRounds} 轮。`
    void nextTick(() => errorSummary.value?.focus())
    return
  }
  if (!template || !start.value) {
    const invalidDay = invalidDays.value.findIndex(Boolean)
    if (invalidDay !== -1) selectedIndex.value = invalidDay
    error.value = invalidDay === -1 ? '请填写计划名称和开始日期。'
      : `请检查第 ${invalidDay + 1} 天的安排。${dayValidationError(days.value[invalidDay])}`
    void nextTick(() => errorSummary.value?.focus())
    return
  }
  emit('save', template, start.value)
}
</script>

<template>
  <form class="plan-editor" data-feedback-activity="plan_edit" aria-label="计划编辑器" @submit.prevent="submit">
    <div class="card field-grid plan-setup">
      <label class="field">计划名称
        <input v-model="name" required placeholder="例如 每周三练" :disabled="busy" />
      </label>
      <label class="field">开始日期
        <input v-model="start" class="control-date" type="date" required :disabled="busy || lockStartDate" />
      </label>
      <p v-if="lockStartDate" class="section-subtitle field-span">开始训练后，可在训练页顺延后续日期。</p>
      <label class="field field-span">循环轮数
        <input v-model.number="rounds" type="number" inputmode="numeric" required :min="minimumRounds"
          :max="maxPlanRounds" step="1" :disabled="busy" :aria-describedby="roundsHelpId" />
      </label>
      <p :id="roundsHelpId" class="section-subtitle field-span">
        可设 {{ minimumRounds }}–{{ maxPlanRounds }} 轮。每轮按下方顺序排入训练日与休息日。<template v-if="dayCount">共 {{ dayCount }} 天。</template>
      </p>
    </div>

    <section class="plan-days" :aria-labelledby="scheduleHeadingId">
      <div class="section-head">
        <h2 :id="scheduleHeadingId">计划日程</h2>
        <p class="section-subtitle">每轮 {{ days.length }} 天</p>
      </div>
      <PlanDayNavigation v-model="selectedIndex" :days="days" :current-day-index="initialDayIndex"
        :locked-day-count="lockedDayCount" :invalid-days="invalidDays" :controls="selectedDayId"
        :labelled-by="scheduleHeadingId" :disabled="busy" />
      <section v-if="selectedDay" :id="selectedDayId" class="plan-selected-day" :aria-labelledby="selectedHeadingId">
        <PlanDayHeading :index="selectedIndex" :title="selectedDay.title.trim() || defaultTitles[dayFormat(selectedDay)]"
          :rest="selectedDay.type === 'rest'" :heading-id="selectedHeadingId">
          <template v-if="selectedIndex < lockedDayCount">已保留原安排 · </template>{{ planDayDetails(selectedDay) }}
        </PlanDayHeading>
        <p v-if="invalidDays[selectedIndex]" class="error-text">第 {{ selectedIndex + 1 }} 天需检查。{{ dayValidationError(selectedDay) }}</p>
        <button v-if="selectedIndex >= lockedDayCount" ref="editSelectedButton" type="button" class="button secondary plan-edit-day"
          aria-haspopup="dialog" :disabled="busy" @click="openDay(selectedKey!, $event.currentTarget as HTMLElement)">
          <AppIcon name="edit" /> 编辑第 {{ selectedIndex + 1 }} 天
        </button>
      </section>

      <div v-if="!lockLength" class="actions">
        <button ref="addTrainingDay" type="button" class="button secondary" :disabled="busy" @click="addDay('train', $event)">＋ 训练日</button>
        <button type="button" class="button secondary" :disabled="busy" @click="addDay('course', $event)">＋ 跟练日</button>
        <button type="button" class="button secondary" :disabled="busy" @click="addDay('rest', $event)">＋ 休息日</button>
      </div>
    </section>

    <p v-if="error" ref="errorSummary" tabindex="-1" role="alert" class="error-text">{{ error }}</p>
    <div class="plan-editor-save">
      <button type="button" class="button secondary" :disabled="busy" @click="emit('cancel')">取消</button>
      <button type="submit" class="button primary" :disabled="busy">{{ busy ? '正在保存…' : submitLabel }}</button>
    </div>
  </form>

  <BottomSheet :open="!!editingDay" :title="`编辑第 ${dayIndex + 1} 天`" :heading-id="dayHeadingId"
    :return-focus="dayEditor?.trigger" @close="closeDay">
    <form v-if="editingDay" :id="dayFormId" class="plan-day-form" data-feedback-activity="plan_edit"
      :aria-labelledby="dayHeadingId" @submit.prevent="finishDay">
      <fieldset class="plan-day-fields" :disabled="busy">
        <div class="field-grid">
          <label class="field">名称
            <input v-model="editingDay.title" required />
          </label>
          <label class="field">日程
            <select :value="dayFormat(editingDay)" @change="changeFormat(editingDay, $event)">
              <option value="train">训练</option>
              <option value="course">跟练</option>
              <option value="rest">休息</option>
            </select>
          </label>
        </div>

        <p v-if="dayError" ref="dayErrorSummary" tabindex="-1" class="error-text" role="alert">{{ dayError }}</p>
        <CourseDayEditor v-if="editingDay.course" ref="courseEditor" v-model="editingDay.course" />
        <template v-else-if="editingDay.type === 'train'">
          <div v-for="(exercise, exerciseIndex) in editingDay.exercises" :key="exercise.id" class="plan-exercise stack">
            <div class="section-head">
              <h3>{{ exercise.name || '动作 ' + (exerciseIndex + 1) }}</h3>
              <button v-if="editingDay.exercises.length > 1" type="button" class="button ghost danger"
                :aria-label="'移除动作 ' + (exerciseIndex + 1)" @click="editingDay.exercises.splice(exerciseIndex, 1)">移除</button>
            </div>
            <div class="field-grid">
              <label class="field field-span">动作名称
                <input :id="exerciseNameId(exercise)" v-model="exercise.name" required placeholder="例如 哑铃卧推" @input="previousNames.delete(exercise)" />
              </label>
              <div class="field-span stack-tight">
                <div class="actions exercise-actions">
                  <button type="button" class="button secondary" aria-haspopup="dialog"
                    @click="openLibrary(exercise, $event)">从动作库选择</button>
                  <button v-if="previousNames.has(exercise)" type="button" class="button ghost"
                    @click="undoExerciseChoice(exercise, $event)">撤销选取</button>
                </div>
              </div>
              <label class="field">组数
                <input v-model.number="exercise.sets" type="number" inputmode="numeric" required min="1" step="1" />
              </label>
              <label class="field">目标重量（kg）
                <input v-model.number="exercise.weightKg" type="number" inputmode="decimal" required min="0" step="any" />
              </label>
              <label class="field">最低次数
                <input v-model.number="exercise.repsMin" type="number" inputmode="numeric" required min="1" step="1" />
              </label>
              <label class="field">最高次数
                <input v-model.number="exercise.repsMax" type="number" inputmode="numeric" required
                  :min="Math.max(1, exercise.repsMin || 1)" step="1" />
              </label>
              <label class="field">组间休息（秒）
                <input v-model.number="exercise.restSeconds" type="number" inputmode="numeric" required min="0" step="1" />
              </label>
              <label class="field field-span">进阶条件
                <textarea v-model="exercise.progression" rows="2" placeholder="例如 每组稳定达到 12 次后小幅加重"></textarea>
              </label>
            </div>
          </div>
        </template>

        <div v-if="dayFormat(editingDay) === 'train' || (!lockLength && days.length > 1)" class="actions plan-day-actions">
          <button v-if="dayFormat(editingDay) === 'train'" type="button" class="button secondary"
            @click="editingDay.exercises.push(emptyExercise())">＋ 添加动作</button>
          <button v-if="!lockLength && days.length > 1" type="button" class="button ghost danger"
            :aria-label="'移除第 ' + (dayIndex + 1) + ' 天'" @click="removeDay">移除这一天</button>
        </div>
      </fieldset>
      <p class="sr-only" role="status">{{ announcement }}</p>
    </form>
    <template #footer>
      <button type="submit" :form="dayFormId" class="button primary finish-day" :disabled="busy">完成编辑</button>
    </template>
  </BottomSheet>

  <BottomSheet :open="!!library" title="动作库" :heading-id="libraryId" :return-focus="library?.trigger" @close="closeLibrary">
    <ExercisePicker v-if="library" :current-name="library.exercise.name" @choose="chooseExercise" @manual="useCustomExercise" />
  </BottomSheet>
</template>

<style scoped>
.plan-editor { display: grid; gap: 1.25rem; min-width: 0; }
.plan-editor .field-grid, .plan-day-fields .field-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, max(8rem, 44%)), 1fr)); }
.plan-setup { margin: 0; }
.plan-days, .plan-selected-day { display: grid; gap: var(--space-12); min-inline-size: 0; }
.plan-edit-day { justify-self: start; }
.plan-day-form, .plan-day-fields { display: grid; min-width: 0; gap: .85rem; }
.plan-day-fields { padding: 0; border: 0; margin: 0; }
.finish-day { inline-size: 100%; }
.plan-exercise { padding: .8rem; background: var(--surface-tint); border-radius: .55rem; }
.plan-exercise h3 { overflow-wrap: anywhere; }
.exercise-actions { align-items: center; }
.plan-day-actions { justify-content: space-between; }
.plan-editor-save { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr)); gap: .55rem; }
</style>
