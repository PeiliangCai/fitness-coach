<script setup lang="ts">
import { ref } from 'vue'
import { newId } from '../../core/client'
import type { Exercise, PlanDay, PlanTemplate } from '../records/types'
import { parsePlanTemplate } from './template'

const props = withDefaults(defineProps<{
  template?: PlanTemplate
  startDate: string
  lockStartDate?: boolean
  lockedDayCount?: number
  submitLabel?: string
  busy?: boolean
}>(), {
  submitLabel: '保存并启用',
  lockedDayCount: 0,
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

function emptyDay(type: PlanDay['type']): PlanDay {
  return {
    title: type === 'train' ? '训练日' : '休息日',
    type,
    exercises: type === 'train' ? [emptyExercise()] : [],
  }
}

const name = ref(props.template?.name ?? '')
const start = ref(props.startDate)
const days = ref(props.template?.days.map((day) => ({
  ...day,
  exercises: day.exercises.map((exercise) => ({ ...exercise })),
})) ?? [emptyDay('train')])
const dayKeys = ref(days.value.map(() => newId()))
const error = ref('')

function addDay(type: PlanDay['type']) {
  days.value.push(emptyDay(type))
  dayKeys.value.push(newId())
}

function removeDay(index: number) {
  days.value.splice(index, 1)
  dayKeys.value.splice(index, 1)
}

function changeType(day: PlanDay) {
  if (day.type === 'train') {
    if (day.title === '休息日') day.title = '训练日'
    if (!day.exercises.length) day.exercises.push(emptyExercise())
  } else if (day.title === '训练日') {
    day.title = '休息日'
  }
}

function submit() {
  error.value = ''
  const template = parsePlanTemplate({ name: name.value.trim(), days: days.value })
  if (!template || !start.value) {
    error.value = '请填写计划名称和每天安排。训练日需要至少一个有效动作，次数上限须不小于下限。'
    return
  }
  emit('save', template, start.value)
}
</script>

<template>
  <form class="stack" @submit.prevent="submit">
    <div class="field-grid">
      <label class="field">计划名称
        <input v-model="name" required placeholder="例如 每周三练" />
      </label>
      <label class="field">开始日期
        <input v-model="start" class="control-date" type="date" required :disabled="lockStartDate" />
      </label>
      <p v-if="lockStartDate" class="section-subtitle field-span">开始训练后，可在训练页顺延后续日期。</p>
    </div>

    <fieldset v-for="(day, dayIndex) in days" :key="dayKeys[dayIndex]" class="plan-day"
      :disabled="busy || dayIndex < lockedDayCount">
      <legend>第 {{ dayIndex + 1 }} 天</legend>
      <p v-if="dayIndex < lockedDayCount" class="section-subtitle">{{ day.title }} · 已保留原安排</p>
      <template v-else>
      <div class="field-grid">
        <label class="field">名称
          <input v-model="day.title" required />
        </label>
        <label class="field">日程
          <select v-model="day.type" @change="changeType(day)">
            <option value="train">训练</option>
            <option value="rest">休息</option>
          </select>
        </label>
      </div>

      <template v-if="day.type === 'train'">
        <div v-for="(exercise, exerciseIndex) in day.exercises" :key="exercise.id" class="plan-exercise stack">
          <div class="section-head">
            <h3>动作 {{ exerciseIndex + 1 }}</h3>
            <button v-if="day.exercises.length > 1" type="button" class="button ghost danger"
              :aria-label="'移除动作 ' + (exerciseIndex + 1)" @click="day.exercises.splice(exerciseIndex, 1)">移除</button>
          </div>
          <div class="field-grid">
            <label class="field field-span">动作名称
              <input v-model="exercise.name" required placeholder="例如 哑铃卧推" />
            </label>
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
              <input v-model.number="exercise.repsMax" type="number" inputmode="numeric" required min="1" step="1" />
            </label>
            <label class="field">组间休息（秒）
              <input v-model.number="exercise.restSeconds" type="number" inputmode="numeric" required min="0" step="1" />
            </label>
            <label class="field field-span">进阶条件
              <textarea v-model="exercise.progression" rows="2" placeholder="例如 每组稳定达到 12 次后小幅加重"></textarea>
            </label>
          </div>
        </div>
        <button type="button" class="button secondary" @click="day.exercises.push(emptyExercise())">＋ 添加动作</button>
      </template>

      <button v-if="days.length > 1" type="button" class="button ghost danger"
        :aria-label="'移除第 ' + (dayIndex + 1) + ' 天'" @click="removeDay(dayIndex)">移除这一天</button>
      </template>
    </fieldset>

    <div class="actions">
      <button type="button" class="button secondary" @click="addDay('train')">＋ 训练日</button>
      <button type="button" class="button secondary" @click="addDay('rest')">＋ 休息日</button>
    </div>

    <p v-if="error" role="alert" class="error-text">{{ error }}</p>
    <div class="actions actions-fill">
      <button type="submit" class="button solid" :disabled="busy">{{ busy ? '正在保存…' : submitLabel }}</button>
      <button type="button" class="button secondary" :disabled="busy" @click="emit('cancel')">取消</button>
    </div>
  </form>
</template>

<style scoped>
.plan-day { display: grid; gap: 9px; min-width: 0; margin: 0; border: 1px solid var(--line); border-radius: 14px; padding: 10px; }
.plan-day legend { padding-inline: 7px; color: var(--green); font-weight: 750; font-size: .86rem; }
.plan-exercise { padding: 12px; background: #f4f7f0; border-radius: 11px; }
</style>
