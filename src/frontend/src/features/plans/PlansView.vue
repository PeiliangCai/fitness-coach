<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { client, newId } from '../../core/client'
import { displayDate } from '../records/localDate'
import type { Plan, PlanTemplate, Workout } from '../records/types'
import { errorMessage } from '../records/validation'
import { schedulePosition } from '../training/workout'
import { savePersonalPlan } from './planRecords'
import PlanEditor from './PlanEditor.vue'
import { parsePlanTemplate } from './template'
import TemplatePreview from './TemplatePreview.vue'

const props = defineProps<{ today: string }>()
const emit = defineEmits<{ back: [] }>()

const plans = computed(() => client.list<Plan>('plan')
  .slice().sort((a, b) => Number(b.data.active) - Number(a.data.active)))
const panel = ref<'list' | 'editor' | 'import'>('list')
const editor = ref<{ id: string; initial?: PlanTemplate; date: string; lockedDays: number; activate: boolean }>()
const code = ref('')
const preview = ref<PlanTemplate>()
const shareCode = ref('')
const sharePlan = ref('')
const shareInput = ref<HTMLInputElement>()
const copyNotice = ref('')
const error = ref('')
const busy = ref(false)

function changePanel(next: typeof panel.value) {
  panel.value = next
  error.value = ''
  window.scrollTo({ top: 0 })
}

function edit(id?: string, imported?: PlanTemplate) {
  const existing = id ? client.get<Plan>('plan', id)?.data : undefined
  const workouts = client.list<Workout>('workout')
  const position = id && existing ? schedulePosition(id, existing, workouts, props.today) : undefined
  const currentStarted = position?.day && workouts.some(({ data }) =>
    data.planId === id && data.planCursor === position.cursor && data.status === 'inProgress')
  const lockedDays = (position?.cursor ?? 0) + (currentStarted ? 1 : 0)
  editor.value = {
    id: id ?? newId(),
    initial: imported ?? existing,
    date: existing?.startDate ?? props.today,
    lockedDays,
    activate: existing?.active ?? true,
  }
  changePanel('editor')
}

async function save(template: PlanTemplate, startDate: string) {
  const draft = editor.value
  if (!draft || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await savePersonalPlan(draft.id, template, startDate, props.today, draft.activate)
    changePanel('list')
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function activate(id: string, plan: Plan) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await savePersonalPlan(id, { name: plan.name, days: plan.days }, plan.startDate, props.today, true)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function fetchPreview() {
  busy.value = true
  error.value = ''
  preview.value = undefined
  try {
    const template = parsePlanTemplate(await client.previewShare(code.value.trim()))
    if (!template) throw new Error('分享计划的内容无法读取。')
    preview.value = template
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function share(id: string, name: string) {
  busy.value = true
  error.value = ''
  shareCode.value = ''
  copyNotice.value = ''
  try {
    shareCode.value = await client.createShare(id)
    sharePlan.value = name
    await nextTick()
    shareInput.value?.focus()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function copyCode() {
  try {
    await navigator.clipboard.writeText(shareCode.value)
    copyNotice.value = '已复制分享码'
  } catch {
    shareInput.value?.select()
    copyNotice.value = '已选中分享码，可长按复制。'
  }
}
</script>

<template>
  <div class="page">
    <div class="page-heading">
      <button class="button ghost back-button" type="button" :disabled="busy"
        @click="panel === 'list' ? emit('back') : changePanel('list')">
        ‹ {{ panel === 'list' ? '今日训练' : '训练计划' }}
      </button>
      <h1>{{ panel === 'import' ? '导入计划' : panel === 'editor' ? '编辑计划' : '训练计划' }}</h1>
    </div>

    <section v-if="panel === 'editor' && editor" class="card" aria-label="计划编辑器">
      <PlanEditor :key="editor.id" :template="editor.initial" :start-date="editor.date"
        :lock-start-date="editor.lockedDays > 0" :locked-day-count="editor.lockedDays"
        :submit-label="editor.activate ? '保存并启用' : '保存计划'" :busy="busy"
        @save="save" @cancel="changePanel('list')" />
    </section>

    <template v-else-if="panel === 'import'">
      <form class="card" @submit.prevent="fetchPreview">
        <label class="field">分享码
          <input v-model="code" required autocomplete="off" autocapitalize="characters" placeholder="输入练友给你的分享码"
            @input="preview = undefined" />
        </label>
        <button type="submit" class="button solid" :disabled="busy || !code.trim()">预览计划</button>
      </form>
      <section v-if="preview" class="card" aria-label="待导入的训练计划">
        <TemplatePreview :template="preview" />
        <button type="button" class="button solid" @click="edit(undefined, preview)">调整重量和日期并导入</button>
      </section>
    </template>

    <template v-else>
      <div class="actions actions-fill">
        <button type="button" class="button solid" :disabled="busy" @click="edit()">＋ 新建计划</button>
        <button type="button" class="button secondary" :disabled="busy" @click="changePanel('import')">输入分享码</button>
      </div>
      <section v-if="shareCode" class="card" aria-label="训练分享码">
        <h2>{{ sharePlan }}的分享码</h2>
        <p class="section-subtitle">练友可预览并导入训练安排。</p>
        <label class="field">分享码
          <input ref="shareInput" :value="shareCode" class="share-code" readonly />
        </label>
        <div class="actions">
          <button type="button" class="button solid" @click="copyCode">复制分享码</button>
          <button type="button" class="button ghost" @click="shareCode = ''">收起</button>
        </div>
        <p v-if="copyNotice" role="status" class="success-text">{{ copyNotice }}</p>
      </section>
      <section v-if="!plans.length" class="card empty">
        <h2>还没有训练计划</h2>
        <p class="muted">添加你的训练日和休息日，或导入练友的计划。</p>
      </section>
      <section v-for="record in plans" :key="record.id" class="card">
        <div class="section-head">
          <h2>{{ record.data.name }}</h2>
          <span v-if="record.data.active" class="badge accent">进行中</span>
        </div>
        <p class="section-subtitle">{{ record.data.days.length }} 天安排 · {{ displayDate(record.data.startDate) }}开始</p>
        <details class="plan-details">
          <summary>查看训练安排</summary>
          <TemplatePreview :template="record.data" />
        </details>
        <div class="actions">
          <button type="button" class="button secondary" :disabled="busy" @click="edit(record.id)">编辑</button>
          <button type="button" class="button secondary" :disabled="busy" @click="share(record.id, record.data.name)">生成分享码</button>
          <button v-if="!record.data.active" type="button" class="button solid" :disabled="busy"
            @click="activate(record.id, record.data)">启用计划</button>
        </div>
      </section>
    </template>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.plan-details summary { padding: 9px 0; cursor: pointer; color: var(--green); font-size: .87rem; font-weight: 700; }
.share-code { font-size: 1.25rem; letter-spacing: .1em; font-weight: 800; }
</style>
