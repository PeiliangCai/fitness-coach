<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { ApiError } from '../../core/api'
import { client } from '../../core/client'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { isLongPlanPreview, planPreviewProgress, type PlanPreviewProgress } from '../plans/planPresentation'
import { planRounds, schedulePosition } from '../plans/planSchedule'
import { parsePlanTemplate } from '../plans/template'
import TemplatePreview from '../plans/TemplatePreview.vue'
import { displayDate } from '../records/localDate'
import type { Plan, Workout } from '../records/types'
import { errorMessage } from '../records/validation'
import type { CoachPlanImportSelection } from './coachPlanImport'
import { identifyPlanShare, type PlanClipboardResult } from './planShareCode'

type PlanSourcePreview = CoachPlanImportSelection & { progress?: PlanPreviewProgress }

const props = defineProps<{
  open: boolean
  today: string
  trigger?: HTMLElement
  initialCode?: string
  detectionSupported: boolean
  detectionEnabled: boolean
  paste: (options?: { enable?: boolean }) => Promise<PlanClipboardResult>
}>()
const emit = defineEmits<{ close: []; disableDetection: []; choose: [selection: CoachPlanImportSelection] }>()

const plans = computed(() => client.list<Plan>('plan')
  .slice().sort((a, b) => Number(b.data.active) - Number(a.data.active) || b.data.startDate.localeCompare(a.data.startDate)))
const mode = ref<'personal' | 'share'>('personal')
const text = ref('')
const codeInput = ref<HTMLTextAreaElement>()
const sheet = ref<InstanceType<typeof BottomSheet>>()
const selected = shallowRef<PlanSourcePreview>()
const showDetails = ref(false)
const selectedRounds = computed(() => selected.value ? planRounds(selected.value.template) : 1)
const fillPlanPreview = computed(() => {
  const preview = selected.value
  return showDetails.value && Boolean(preview && isLongPlanPreview(preview.template, preview.progress?.retainedDay))
})
const loadingId = ref<number>()
const pasting = ref(false)
const error = ref('')
const notice = ref('')
const parsed = computed(() => identifyPlanShare(text.value, true))
let sequence = 0

watch(() => props.open, (open) => {
  sequence += 1
  loadingId.value = undefined
  pasting.value = false
  selected.value = undefined
  showDetails.value = false
  error.value = ''
  notice.value = ''
  text.value = open ? props.initialCode ?? '' : ''
  mode.value = text.value || !plans.value.length ? 'share' : 'personal'
})

function switchMode(value: typeof mode.value) {
  sequence += 1
  mode.value = value
  selected.value = undefined
  showDetails.value = false
  loadingId.value = undefined
  pasting.value = false
  error.value = ''
  notice.value = ''
}

async function showSelection(selection: PlanSourcePreview) {
  selected.value = selection
  await nextTick()
  if (props.open && selected.value === selection) sheet.value?.focusContent()
}

function choosePersonal(id: string) {
  const plan = client.get<Plan>('plan', id)?.data
  const template = parsePlanTemplate(plan)
  if (!plan || !template) {
    error.value = '这份计划暂时无法读取。请在「管理计划」检查训练安排。'
    return
  }
  error.value = ''
  const { cursor } = schedulePosition(id, plan, client.list<Workout>('workout'), props.today)
  void showSelection({ template, personal: { id, startDate: plan.startDate }, progress: planPreviewProgress(plan, cursor) })
}

async function previewShare() {
  if (loadingId.value !== undefined) return
  const { code, ambiguous } = parsed.value
  error.value = ''
  notice.value = ''
  if (!code) {
    error.value = ambiguous ? '识别到多个分享码。请留一个分享码再查找。' : '请输入 10 位训练分享码。'
    codeInput.value?.focus()
    return
  }
  if (!client.state.online) {
    error.value = '连上网络后可以查找分享码。已保存的计划可直接导入。'
    return
  }
  const attempt = ++sequence
  loadingId.value = attempt
  try {
    const template = await client.previewShare(code)
    if (props.open && attempt === sequence) await showSelection({ template })
  } catch (failure) {
    if (!props.open || attempt !== sequence) return
    error.value = failure instanceof ApiError && failure.code === 'SHARE_NOT_FOUND'
      ? '找不到这份计划。请检查分享码，或向分享者索取新码。'
      : errorMessage(failure)
  } finally {
    if (loadingId.value === attempt) loadingId.value = undefined
  }
}

async function pasteCode(enable = false) {
  if (pasting.value) return
  pasting.value = true
  notice.value = ''
  error.value = ''
  const attempt = sequence
  const result = await props.paste({ enable })
  if (!props.open || attempt !== sequence) return
  pasting.value = false
  if (result.code) {
    text.value = result.code
    notice.value = '已识别剪贴板里的训练分享码。'
  } else if (result.ambiguous) {
    notice.value = '剪贴板里有多个分享码。请长按输入框并粘贴你要查找的那一个。'
  } else if (result.blocked) {
    notice.value = '系统未提供剪贴板内容。你可以长按输入框粘贴，或手动输入。'
  } else {
    notice.value = enable ? '已开启自动识别。复制训练分享码后返回教练即可查看。' : '剪贴板里未识别到训练分享码。'
  }
}
</script>

<template>
  <BottomSheet ref="sheet" :open="open" :fill-height="fillPlanPreview" title="导入训练计划" heading-id="coach-plan-import-heading"
    :return-focus="trigger" @close="emit('close')">
    <template v-if="open">
      <div v-if="selected" class="stack plan-source-preview">
        <button class="button ghost plan-source-back" type="button" @click="switchMode(mode)">重新选择</button>
        <div class="stack">
          <h3>{{ selected.template.name }}</h3>
          <p class="section-subtitle">
            {{ selected.personal ? '我的计划' : '分享计划' }}
            <template v-if="!showDetails || selectedRounds === 1">
              · 每轮 {{ selected.template.days.length }} 天 · 共 {{ selectedRounds }} 轮
            </template>
          </p>
        </div>
        <div class="actions">
          <button type="button" class="button primary" @click="emit('choose', selected)">导入聊天</button>
          <button type="button" class="button secondary" :aria-expanded="showDetails"
            @click="showDetails = !showDetails">{{ showDetails ? '收起训练安排' : '查看原计划' }}</button>
        </div>
        <TemplatePreview v-if="showDetails" :template="selected.template" :progress="selected.progress" :show-name="false" />
      </div>
      <template v-else>
        <div class="plan-source-modes" role="group" aria-label="计划来源">
          <button class="button secondary" type="button" :aria-pressed="mode === 'personal'" @click="switchMode('personal')">
            我的计划
          </button>
          <button class="button secondary" type="button" :aria-pressed="mode === 'share'" @click="switchMode('share')">
            分享码
          </button>
        </div>
        <template v-if="mode === 'personal'">
          <ul v-if="plans.length" class="personal-plan-choices">
            <li v-for="{ id, data } in plans" :key="id">
              <button class="button secondary personal-plan-choice" type="button" @click="choosePersonal(id)">
                <span><strong>{{ data.name }}</strong>
                  <small>{{ data.active ? '已启用' : '已暂停' }} · {{ displayDate(data.startDate) }} 开始</small></span>
                <AppIcon name="arrow-right" />
              </button>
            </li>
          </ul>
          <p v-else class="section-subtitle">这里还没有已保存的训练计划。也可以使用分享码。</p>
        </template>
        <template v-else>
          <form class="stack share-source-form" aria-label="查找分享计划" @submit.prevent="previewShare">
            <label class="field" for="coach-plan-share-code">训练分享码
              <textarea id="coach-plan-share-code" ref="codeInput" v-model="text" rows="2" maxlength="4096"
                placeholder="输入分享码，或者粘贴包含分享码的文字" autocapitalize="characters"
                autocomplete="off" spellcheck="false" :readonly="loadingId !== undefined" @input="error = ''; notice = ''"></textarea>
            </label>
            <div class="actions">
              <button class="button primary" type="submit" :disabled="loadingId !== undefined || !text.trim()">
                {{ loadingId !== undefined ? '查找中…' : '查找计划' }}
              </button>
              <button class="button secondary" type="button" :disabled="pasting || loadingId !== undefined" @click="pasteCode()">
                粘贴分享码
              </button>
            </div>
          </form>
          <div v-if="detectionSupported" class="plan-detection-settings">
            <div>
              <strong>剪贴板自动识别</strong>
              <p>复制分享码后返回教练时，在这台设备上识别并提示导入。</p>
            </div>
            <button class="button ghost" type="button" :aria-label="detectionEnabled ? '关闭剪贴板自动识别' : '开启剪贴板自动识别'"
              :disabled="pasting || loadingId !== undefined"
              @click="detectionEnabled ? emit('disableDetection') : pasteCode(true)">
              {{ detectionEnabled ? '关闭' : '开启' }}
            </button>
          </div>
          <p v-if="notice" class="section-subtitle" role="status">{{ notice }}</p>
        </template>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
      </template>
    </template>
  </BottomSheet>
</template>

<style scoped>
.plan-source-modes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-8); }
.plan-source-modes .button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.personal-plan-choices { display: grid; gap: var(--space-8); padding: 0; margin: 0; list-style: none; }
.personal-plan-choice { display: flex; width: 100%; justify-content: space-between; text-align: start; }
.personal-plan-choice > span { display: grid; min-width: 0; gap: .15rem; overflow-wrap: anywhere; }
.personal-plan-choice small, .plan-detection-settings p { color: var(--muted); font-size: .82rem; line-height: 1.5; }
.plan-source-back { justify-self: start; }
.plan-source-preview h3 { overflow-wrap: anywhere; }
.share-source-form textarea { min-height: 4.5rem; resize: vertical; }
.plan-detection-settings {
  display: flex; justify-content: space-between; align-items: start; gap: var(--space-12);
  padding: var(--space-12); border-radius: var(--radius); background: var(--surface-tint);
}
</style>
