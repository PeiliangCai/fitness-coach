<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from 'vue'
import { appName } from '../../core/brand'
import { client, newId } from '../../core/client'
import { useUpdateGuard } from '../../platform/updates'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { displayDate } from '../records/localDate'
import type { Plan, PlanDay, PlanTemplate, Workout } from '../records/types'
import { errorMessage } from '../records/validation'
import { isLongPlanPreview, planPreviewProgress, type PlanPreviewProgress } from './planPresentation'
import { planEditProgress, planRoundAt, planRounds, schedulePosition } from './planSchedule'
import { savePersonalPlan } from './planRecords'
import PlanEditor from './PlanEditor.vue'
import ScreenshotImport from './screenshot/ScreenshotImport.vue'
import TemplatePreview from './TemplatePreview.vue'

const props = defineProps<{ today: string; screenshot?: boolean }>()
const emit = defineEmits<{ back: [] }>()

const plans = computed(() => client.list<Plan>('plan')
  .slice().sort((a, b) => Number(b.data.active) - Number(a.data.active))
  .map((record) => ({ ...record, position: schedulePosition(record.id, record.data, client.list<Workout>('workout'), props.today) })))
const panel = ref<'list' | 'editor' | 'import' | 'screenshot'>(props.screenshot ? 'screenshot' : 'list')
const editor = ref<{
  id: string
  title: string
  initial?: PlanTemplate
  date: string
  lockedDays: number
  lockLength?: boolean
  lockStartDate?: boolean
  usedDayCount?: number
  initialDayIndex?: number
  activate: boolean
  imported: boolean
}>()
const heading = ref<HTMLHeadingElement>()
const code = ref('')
const importPreview = shallowRef<PlanTemplate>()
const preview = shallowRef<{ template: PlanTemplate; trigger?: HTMLElement; imported?: boolean; retainedDay?: PlanDay; progress?: PlanPreviewProgress }>()
const shareCode = ref('')
const sharePlan = ref('')
const shareInput = ref<HTMLInputElement>()
const shareTrigger = ref<HTMLElement>()
const copyNotice = ref('')
const activationNotice = ref('')
const actionMenu = shallowRef<{ id: string; trigger: HTMLButtonElement }>()
const actionPlan = computed(() => plans.value.find(({ id }) => id === actionMenu.value?.id))
const error = ref('')
const busy = ref(false)
useUpdateGuard(() => {
  if (busy.value) return 'busy'
  if ((panel.value === 'import' && code.value.trim()) || (panel.value === 'editor' && editor.value?.imported)) return 'draft'
})

function changePanel(next: typeof panel.value) {
  preview.value = undefined
  actionMenu.value = undefined
  panel.value = next
  error.value = ''
  activationNotice.value = ''
  window.scrollTo({ top: 0 })
  void nextTick(() => heading.value?.focus({ preventScroll: true }))
}

function edit(id?: string, imported?: PlanTemplate) {
  const existing = id ? client.get<Plan>('plan', id)?.data : undefined
  const workouts = client.list<Workout>('workout')
  const progress = id && existing ? planEditProgress(id, existing, workouts, props.today) : undefined
  const previewProgress = existing && progress ? planPreviewProgress(existing, progress.position.cursor) : undefined
  editor.value = {
    id: id ?? newId(),
    title: existing ? '编辑计划' : imported ? '调整导入计划' : '新建计划',
    initial: imported ?? existing,
    date: existing?.startDate ?? props.today,
    lockedDays: progress?.lockedDays ?? 0,
    lockLength: progress?.lockLength,
    lockStartDate: progress?.lockStartDate,
    usedDayCount: progress?.used,
    initialDayIndex: previewProgress?.currentDayIndex,
    activate: existing?.active ?? true,
    imported: Boolean(imported),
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

async function setPlanEnabled(id: string, plan: Plan, active: boolean) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  activationNotice.value = ''
  try {
    const data = { ...plan, active, ...(active ? { activatedAt: new Date().toISOString() } : {}) }
    await client.saveMany([{ kind: 'plan', id, data, expected: plan }])
    activationNotice.value = `已${active ? '启用' : '暂停'}「${plan.name}」。`
    actionMenu.value = undefined
    window.scrollTo({ top: 0 })
    await nextTick()
    heading.value?.focus({ preventScroll: true })
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function fetchPreview(event: SubmitEvent) {
  if (busy.value) return
  const trigger = event.submitter instanceof HTMLElement ? event.submitter : undefined
  if (importPreview.value) {
    preview.value = { template: importPreview.value, trigger, imported: true }
    return
  }
  busy.value = true
  error.value = ''
  try {
    const template = await client.previewShare(code.value.trim())
    importPreview.value = template
    preview.value = { template, trigger, imported: true }
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

function showPreview(record: (typeof plans.value)[number], event: MouseEvent) {
  const { data, position } = record
  const retainedDay = position.cursor === (data.cycleStartCursor ?? 0) - 1 ? position.day : undefined
  const progress = planPreviewProgress(data, position.cursor)
  preview.value = { template: data, retainedDay, progress, trigger: event.currentTarget as HTMLButtonElement }
}

function showActions(id: string, event: MouseEvent) {
  error.value = ''
  actionMenu.value = { id, trigger: event.currentTarget as HTMLButtonElement }
}

async function share(id: string, name: string, event: MouseEvent) {
  if (busy.value) return
  shareTrigger.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  busy.value = true
  error.value = ''
  shareCode.value = ''
  copyNotice.value = ''
  try {
    const generated = await client.createShare(id)
    sharePlan.value = name
    shareCode.value = generated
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
  <div class="page plans-page">
    <header class="page-heading">
      <button class="button ghost back-button" type="button" :disabled="busy"
        @click="panel === 'list' ? emit('back') : changePanel('list')">
        <AppIcon name="chevron-left" /> {{ panel === 'list' ? '今日训练' : '训练计划' }}
      </button>
      <h1 ref="heading" tabindex="-1">{{ panel === 'screenshot' ? '截图导入' : panel === 'import' ? '导入计划' : panel === 'editor' ? editor?.title : '训练计划' }}</h1>
    </header>

    <template v-if="panel === 'editor' && editor">
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
      <PlanEditor :key="editor.id" :template="editor.initial" :start-date="editor.date"
        :lock-start-date="editor.lockStartDate" :locked-day-count="editor.lockedDays"
        :lock-length="editor.lockLength" :used-day-count="editor.usedDayCount" :initial-day-index="editor.initialDayIndex"
        :submit-label="editor.activate ? '保存并启用' : '保存计划'" :busy="busy"
        @save="save" @cancel="changePanel('list')" />
    </template>

    <ScreenshotImport v-else-if="panel === 'screenshot'" :today="today" @busy="busy = $event" @manual="edit()"
      @saved="(name) => { changePanel('list'); activationNotice = `已保存并启用「${name}」。` }" />

    <template v-else-if="panel === 'import'">
      <form class="card plan-import" aria-label="输入分享码" @submit.prevent="fetchPreview">
        <label class="field">分享码
          <input v-model="code" required autocomplete="off" autocapitalize="characters" spellcheck="false"
            placeholder="输入练友给你的分享码" :disabled="busy" @input="importPreview = undefined" />
        </label>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <button type="submit" class="button primary" aria-haspopup="dialog" :disabled="busy || !code.trim()">
          {{ busy ? '正在读取…' : '预览计划' }}
        </button>
      </form>
    </template>

    <template v-else>
      <div class="plans-create">
        <button type="button" class="button primary" :disabled="busy" @click="edit()">新建计划</button>
        <button type="button" class="button secondary" :disabled="busy" @click="changePanel('screenshot')">截图导入</button>
        <button type="button" class="button secondary" :disabled="busy" @click="changePanel('import')">输入分享码</button>
      </div>
      <p v-if="activationNotice" class="success-text" role="status">{{ activationNotice }}</p>
      <p v-if="error && !actionMenu" class="error-text" role="alert">{{ error }}</p>

      <section v-if="!plans.length" class="card empty">
        <h2>还没有训练计划</h2>
        <p class="muted">添加训练日和休息日，或导入练友的计划。</p>
      </section>

      <div v-else class="plans-library">
        <article v-for="record in plans" :key="record.id" class="card plan-item" :class="{ 'plan-item-current': record.data.active }">
          <header class="plan-identity">
            <div class="section-head">
              <h2>{{ record.data.name }}</h2>
              <span v-if="!record.position.day" class="section-subtitle">已完成</span>
              <span v-else-if="record.data.active" class="plan-enabled"><AppIcon name="check" /> 已启用</span>
              <span v-else class="section-subtitle">未启用</span>
            </div>
            <p class="plan-meta">
              <strong>{{ record.data.days.length }}</strong> 天 × {{ planRounds(record.data) }} 轮
              <template v-if="planRounds(record.data) > 1 && planRoundAt(record.data, record.position.cursor)">
                <span aria-hidden="true"> · </span>第 {{ planRoundAt(record.data, record.position.cursor) }} 轮
              </template>
              <span aria-hidden="true"> · </span>
              <time :datetime="record.data.startDate">{{ displayDate(record.data.startDate) }}</time>开始
            </p>
          </header>
          <div class="actions plan-actions">
            <button type="button" class="button secondary" aria-haspopup="dialog" :disabled="busy"
              @click="showPreview(record, $event)">查看训练安排 <AppIcon name="chevron-right" /></button>
            <button type="button" class="button ghost" :disabled="busy" @click="edit(record.id)">编辑</button>
            <button type="button" class="button ghost" :disabled="busy" aria-haspopup="dialog" :aria-label="`${record.data.name} · 更多操作`"
              @click="showActions(record.id, $event)">更多</button>
          </div>
        </article>
      </div>

      <BottomSheet :open="!!actionPlan" :title="actionPlan?.data.name ?? ''" heading-id="plan-actions-heading"
        :return-focus="actionMenu?.trigger" @close="actionMenu = undefined">
        <template v-if="actionPlan">
          <div class="actions actions-fill">
            <button v-if="actionPlan.position.day" type="button" class="button secondary" :disabled="busy"
              @click="setPlanEnabled(actionPlan.id, actionPlan.data, !actionPlan.data.active)">
              {{ actionPlan.data.active ? '暂停计划' : '启用计划' }}
            </button>
            <button type="button" class="button secondary" :disabled="busy" aria-haspopup="dialog"
              @click="share(actionPlan.id, actionPlan.data.name, $event)">生成分享码</button>
          </div>
          <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        </template>
      </BottomSheet>

      <BottomSheet :open="!!shareCode" title="训练分享码" heading-id="plan-share-heading"
        :return-focus="shareTrigger" @close="shareCode = ''">
        <p class="section-subtitle">在{{ appName }}输入分享码，即可预览或导入「{{ sharePlan }}」。</p>
        <label class="field">分享码
          <input ref="shareInput" :value="shareCode" class="share-code" readonly />
        </label>
        <button type="button" class="button primary" @click="copyCode">复制分享码</button>
        <p v-if="copyNotice" role="status" class="success-text">{{ copyNotice }}</p>
      </BottomSheet>
    </template>
    <BottomSheet :open="!!preview" :title="preview?.template.name ?? ''" heading-id="plan-preview-heading"
      :fill-height="preview ? isLongPlanPreview(preview.template, preview.retainedDay) : false"
      :return-focus="preview?.trigger" @close="preview = undefined">
      <template v-if="preview">
        <button v-if="preview.imported" type="button" class="button primary plan-preview-trigger"
          @click="edit(undefined, preview.template)">{{ preview.template.days.some((day) => day.course) ? '调整课程和日期并导入' : '调整重量和日期并导入' }}</button>
        <TemplatePreview :template="preview.template" :show-name="false" :progress="preview.progress" :retained-day="preview.retainedDay" />
      </template>
    </BottomSheet>
  </div>
</template>

<style scoped>
.plans-page { gap: var(--space-12); }
.plans-page h1 { font-size: clamp(1.65rem, 6vw, 2.5rem); overflow-wrap: anywhere; }
.back-button .app-icon, .plan-actions .app-icon { inline-size: 1rem; block-size: 1rem; }
.plans-create {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-8);
}
.plans-create .button { padding-inline: var(--space-4); overflow-wrap: anywhere; }
.plans-library { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; gap: .9rem; }
.plan-item { gap: var(--space-12); }
.plan-item-current { border-inline-start: 3px solid var(--teal); }
.plan-identity { display: grid; gap: .2rem; }
.plan-identity h2 { font-size: clamp(1.22rem, 5.3vw, 1.8rem); line-height: 1.2; }
.plan-enabled {
  display: flex;
  align-items: center;
  gap: .4rem;
  color: var(--teal);
  font-size: .83rem;
  font-weight: 720;
}
.plan-enabled .app-icon { inline-size: .9rem; block-size: .9rem; }
.plan-meta { color: var(--muted); font-size: .85rem; }
.plan-meta strong {
  color: var(--ink);
  font-family: var(--font-numeric, system-ui);
  font-size: 1.15rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.plan-preview-trigger { justify-self: start; }
.plan-actions { gap: .4rem .5rem; }
.plan-actions .button { padding-inline: var(--space-8); }
.share-code {
  font-family: var(--font-numeric, system-ui);
  font-size: 1.4rem;
  letter-spacing: .1em;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.plan-import .button { justify-self: start; }

@media (min-width: 43rem) {
  .plans-create { justify-content: start; grid-template-columns: repeat(3, minmax(9rem, 12rem)); }
}
</style>
