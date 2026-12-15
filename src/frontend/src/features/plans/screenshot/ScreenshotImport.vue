<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { ApiError } from '../../../core/api'
import { aiFailure, canRestartAiRequest } from '../../../core/aiFeedback'
import { client, newId } from '../../../core/client'
import { useUpdateGuard } from '../../../platform/updates'
import CloudAiConsent from '../../coach/CloudAiConsent.vue'
import { profileId, type Profile } from '../../records/types'
import { errorMessage } from '../../records/validation'
import { courseSideLabels } from '../coursePlan'
import { savePersonalPlan } from '../planRecords'
import { maxPlanRounds } from '../planSchedule'
import { cancelScreenshotRecognition, chooseScreenshotText, screenshotError, screenshotPickerAvailable } from './screenshotOcr'
import { decodeImportDraft, importDraftSteps, importStepLimit, importStepValid, positiveNumber, sourceLengthLimit,
  sourceLineLimit, toImportedPlan, type ImportDraft, type ImportStep } from './importDraft'

const props = defineProps<{ today: string }>()
const emit = defineEmits<{ busy: [busy: boolean]; manual: []; saved: [name: string] }>()

const text = ref('')
const textField = ref<HTMLTextAreaElement>()
const errorField = ref<HTMLElement>()
const reviewHeading = ref<HTMLHeadingElement>()
const error = ref('')
const notice = ref('')
const busy = ref<'recognize' | 'cancel' | 'organize' | 'save'>()
const draft = ref<ImportDraft>()
const date = ref(props.today)
const cost = ref<number>()
const attemptedSave = ref(false)
const source = computed(() => text.value.split(/\r\n?|\n/u).map((line) => line.trim()).filter(Boolean).join('\n'))
const sourceProblem = computed(() => Array.from(source.value).length > sourceLengthLimit
  || source.value.split('\n').length > sourceLineLimit ? '识别文字过长。请删去无关内容或分成多次导入。' : '')
const hasConsent = computed(() => client.get<Profile>('profile', profileId)?.data.aiConsent === true)
const online = computed(() => client.state.online)
const problemCount = computed(() => draft.value ? importDraftSteps(draft.value).filter((step) => !importStepValid(step)).length : 0)
const canAddStep = computed(() => draft.value ? importDraftSteps(draft.value).length < importStepLimit : false)
const userId = client.state.session?.userId
const generation = client.state.resetGeneration
const planId = newId()
let active = true
let recognition = 0
let task: { id: string; text: string; pending?: boolean } | undefined
let organizedLines: string[] = []

watch(busy, (value) => emit('busy', Boolean(value)), { flush: 'sync' })
onUnmounted(() => { active = false; emit('busy', false) })
useUpdateGuard(() => busy.value ? 'busy' : source.value || draft.value ? 'draft' : undefined)

function current() {
  return active && client.state.session?.userId === userId && client.state.resetGeneration === generation
}

async function pickPhoto() {
  if (busy.value || !screenshotPickerAvailable) return
  const requested = ++recognition
  busy.value = 'recognize'
  error.value = ''
  notice.value = ''
  try {
    const found = await chooseScreenshotText()
    if (!current() || requested !== recognition || found === undefined) return
    if (!found) {
      error.value = '没有识别出文字。可以换一张更清晰的截图。'
      return
    }
    text.value = found
    notice.value = '识别完成，可检查或删改文字。'
  } catch (reason) {
    if (current() && requested === recognition) error.value = screenshotError(reason)
  } finally {
    if (active && requested === recognition) busy.value = undefined
  }
}

async function cancelRecognition() {
  if (busy.value !== 'recognize') return
  ++recognition
  busy.value = 'cancel'
  try {
    await cancelScreenshotRecognition()
    if (current()) notice.value = '已取消。可以重新选图。'
  } catch {
    if (current()) notice.value = '已取消本次结果。设备结束识别后可重新选图。'
  } finally {
    if (active) busy.value = undefined
  }
}

async function importTaskId(input: string) {
  if (!globalThis.crypto?.subtle) return newId()
  const bytes = new TextEncoder().encode(JSON.stringify([generation, input]))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `plan-import:${hex}`
}

async function organize() {
  const input = source.value
  if (!userId || busy.value || !online.value || !hasConsent.value || !input || sourceProblem.value) return
  busy.value = 'organize'
  error.value = ''
  notice.value = ''
  try {
    if (!task || task.text !== input) task = { id: await importTaskId(input), text: input }
    if (!current()) return
    const reply = await client.runAI<unknown>('plan_import', 'basic', { text: input }, task.id, {
      userId, resetGeneration: generation, lookupOnly: task.pending,
    })
    if (!current()) return
    task.pending = false
    const proposed = decodeImportDraft(reply.output, newId)
    if (!proposed?.days.some((day) => day.type === 'train')) {
      error.value = '没有整理出训练动作。请检查识别文字，或换一张截图。'
      return
    }
    organizedLines = input.split('\n')
    draft.value = proposed
    cost.value = reply.costCny
    attemptedSave.value = false
    await nextTick()
    reviewHeading.value?.focus()
  } catch (reason) {
    if (!current()) return
    const issue = aiFailure(reason)
    if (canRestartAiRequest(issue)) task = { id: newId(), text: input }
    if (task && issue.reason === 'checking') task.pending = true
    if (task && reason instanceof ApiError && reason.code === 'AI_TASK_NOT_FOUND') task.pending = false
    const message = {
      consent: '请重新确认云端 AI 授权。', quota: '基础档额度不足。额度可用后可重试。',
      offline: '恢复网络后可继续整理。', checking: '服务正在核对这次整理结果。请稍后重试原请求。',
      processing: '课程仍在整理，请稍后重试原请求。', released: '这次未能整理完整课程。可以重新整理。',
      input: '服务无法处理这些文字。请检查长度或改用手动新建。',
      planSize: '这份课程超过一次可处理的长度。请分段整理。',
      session: '登录后可继续整理。', service: '暂时连不上整理服务。请稍后重试原请求。',
      unknown: '暂时没有取到整理结果。请稍后重试原请求。', workout: '暂时没有取到整理结果。请稍后重试原请求。',
    }[issue.reason]
    error.value = issue.reference ? `${message}（排查号：${issue.reference}）` : message
  } finally {
    if (active) busy.value = undefined
  }
}

function addStep(steps: ImportStep[]) {
  if (canAddStep.value) steps.push({ id: newId(), kind: 'unknown', name: '' })
}

function updateWeight(step: ImportStep, event: Event) {
  const field = event.target as HTMLInputElement
  step.weightKg = field.value === '' ? undefined : field.valueAsNumber
}

function moveStep(steps: ImportStep[], index: number, direction: -1 | 1) {
  const next = index + direction
  if (next >= 0 && next < steps.length) [steps[index], steps[next]] = [steps[next]!, steps[index]!]
}

function backToText() {
  draft.value = undefined
  error.value = ''
  void nextTick(() => textField.value?.focus())
}

async function save() {
  if (!draft.value || !userId || busy.value) return
  attemptedSave.value = true
  const plan = toImportedPlan(draft.value)
  if (!plan || !date.value) {
    error.value = problemCount.value ? `还有 ${problemCount.value} 个步骤需要补全。` : '请检查计划名称、日期、轮数和课程安排。'
    await nextTick()
    const invalid = document.querySelector<HTMLElement>('.plan-screenshot-review [aria-invalid="true"]')
    const field = invalid ?? errorField.value
    field?.focus()
    return
  }
  busy.value = 'save'
  error.value = ''
  try {
    await savePersonalPlan(planId, plan, date.value, props.today, true, { userId, resetGeneration: generation })
    if (current()) emit('saved', plan.name)
  } catch (reason) {
    if (current()) error.value = errorMessage(reason)
  } finally {
    if (active) busy.value = undefined
  }
}
</script>

<template>
  <form v-if="!draft" class="card plan-screenshot" data-feedback-activity="plan_edit" aria-label="整理截图文字" @submit.prevent="organize">
    <p v-if="screenshotPickerAvailable" class="muted">截图在手机上识别。点「AI 整理课程」时会发送下方文字，原图留在本机。</p>
    <p v-else class="muted">当前版本支持粘贴文字。可在新版手机应用中直接读取相册截图。</p>
    <div v-if="screenshotPickerAvailable" class="actions">
      <button type="button" class="button secondary" :disabled="!!busy" @click="pickPhoto">
        {{ busy === 'cancel' ? '正在取消…' : busy === 'recognize' ? '正在读取截图…' : text ? '重选截图' : '从相册选择截图' }}
      </button>
      <button v-if="busy === 'recognize'" type="button" class="button ghost" @click="cancelRecognition">取消识别</button>
    </div>
    <label class="field">识别文字
      <textarea ref="textField" v-model="text" rows="7" :disabled="!!busy" :aria-invalid="!!sourceProblem"
        placeholder="选一张截图，或粘贴训练动作、次数和休息时间" @input="error = ''; notice = ''" />
    </label>
    <p v-if="notice" class="success-text" role="status">{{ notice }}</p>
    <p v-if="sourceProblem || error" class="error-text" role="alert">{{ sourceProblem || error }}</p>
    <p v-if="!online" class="muted" role="status">手机仍可识别截图。恢复网络后可继续整理上面的文字。</p>
    <CloudAiConsent v-if="!hasConsent" />
    <p v-if="client.state.coachMode === 'live'" class="muted">AI 整理使用基础档，按实际用量计费。</p>
    <div class="actions">
      <button type="submit" class="button primary" :disabled="!!busy || !online || !hasConsent || !source || !!sourceProblem">
        {{ busy === 'organize' ? '正在整理课程…' : error ? '重试 AI 整理' : 'AI 整理课程' }}
      </button>
      <button type="button" class="button ghost" :disabled="!!busy" @click="emit('manual')">手动新建</button>
    </div>
  </form>

  <form v-else class="plan-screenshot-review" data-feedback-activity="plan_edit" aria-label="核对截图课程" novalidate @submit.prevent="save">
    <div class="card">
      <h2 ref="reviewHeading" tabindex="-1">核对课程</h2>
      <p class="muted" role="status">{{ problemCount ? `请补全 ${problemCount} 个待确认的步骤，再核对动作顺序。` : '请核对动作顺序、次数和秒数。' }}</p>
      <p v-if="cost !== undefined && client.state.coachMode === 'live'" class="muted">本次整理 ¥{{ cost.toFixed(4) }}</p>
      <label class="field">计划名称<input v-model="draft.name" maxlength="300" required :disabled="!!busy" /></label>
      <div class="import-fields">
        <label class="field">开始日期<input v-model="date" type="date" required :disabled="!!busy" /></label>
        <label class="field">循环轮数<input v-model.number="draft.repeatCount" type="number" inputmode="numeric" min="1" :max="maxPlanRounds" step="1" required :disabled="!!busy" /></label>
      </div>
      <details>
        <summary>查看识别文字</summary>
        <p class="import-source">{{ organizedLines.join('\n') }}</p>
      </details>
    </div>

    <section v-for="(day, dayIndex) in draft.days" :key="day.id" class="card import-day" :aria-label="`第 ${dayIndex + 1} 天`">
      <label class="field">{{ draft.days.length > 1 ? `第 ${dayIndex + 1} 天` : '日程名称' }}
        <input v-model="day.title" maxlength="300" required :disabled="!!busy" />
      </label>
      <section v-for="section in day.sections" :key="section.id" class="import-section">
        <label class="field">分段名称<input v-model="section.title" maxlength="300" required :disabled="!!busy" /></label>
        <ol class="import-steps">
          <li v-for="(step, index) in section.steps" :key="step.id" class="import-step">
            <p v-if="step.sourceLine && organizedLines[step.sourceLine - 1]" class="muted import-excerpt">
              {{ organizedLines[step.sourceLine - 1] }}
            </p>
            <label v-if="step.kind !== 'rest'" class="field">
              <span>动作名称 <small v-if="step.side" class="muted">{{ courseSideLabels[step.side] }}</small></span>
              <input v-model="step.name" maxlength="300" :disabled="!!busy" required
                :aria-invalid="attemptedSave && !step.name.trim()" />
            </label>
            <div class="import-fields">
              <label class="field">执行方式
                <select v-model="step.kind" :disabled="!!busy" :aria-invalid="step.kind === 'unknown'" @change="step.target = undefined">
                  <option value="unknown">待确认</option>
                  <option value="reps">按次数</option>
                  <option value="duration">按秒计时</option>
                  <option value="open">手动结束</option>
                  <option value="rest">休息</option>
                </select>
              </label>
              <label v-if="step.kind !== 'open' && step.kind !== 'unknown'" class="field">{{ step.kind === 'reps' ? '次数' : '秒数' }}
                <input v-model.number="step.target" type="number" inputmode="numeric" min="1" step="1"
                  placeholder="请补填" required :disabled="!!busy" :aria-invalid="!positiveNumber(step.target)" />
              </label>
            </div>
            <details>
              <summary>调整此步骤</summary>
              <div v-if="step.kind !== 'rest'" class="import-fields">
                <label class="field">组数
                  <input :value="step.sets ?? 1" type="number" inputmode="numeric" min="1" max="30" step="1" :disabled="!!busy"
                    :aria-invalid="step.sets !== undefined && (!positiveNumber(step.sets) || step.sets > 30)"
                    @input="step.sets = ($event.target as HTMLInputElement).valueAsNumber" />
                </label>
                <label class="field">重量（公斤）
                  <input :value="step.weightKg" type="number" inputmode="decimal" min="0" step="any" :disabled="!!busy"
                    :aria-invalid="step.weightKg !== undefined && (!Number.isFinite(step.weightKg) || step.weightKg < 0)"
                    @input="updateWeight(step, $event)" />
                </label>
                <label class="field">侧别
                  <select v-model="step.side" :disabled="!!busy">
                    <option :value="undefined">未设置</option>
                    <option value="left">左侧</option><option value="right">右侧</option><option value="both">双侧</option>
                  </select>
                </label>
              </div>
              <div class="actions">
                <button type="button" class="button ghost" :disabled="!!busy || index === 0" @click="moveStep(section.steps, index, -1)">上移</button>
                <button type="button" class="button ghost" :disabled="!!busy || index === section.steps.length - 1" @click="moveStep(section.steps, index, 1)">下移</button>
                <button type="button" class="button ghost" :disabled="!!busy" @click="section.steps.splice(index, 1)">删除步骤</button>
              </div>
            </details>
          </li>
        </ol>
        <button type="button" class="button secondary" :disabled="!!busy || !canAddStep" @click="addStep(section.steps)">添加步骤</button>
      </section>
    </section>

    <p v-if="error" ref="errorField" class="error-text" role="alert" tabindex="-1">{{ error }}</p>
    <div class="actions">
      <button type="submit" class="button primary" :disabled="!!busy">{{ busy === 'save' ? '正在保存…' : '确认并启用计划' }}</button>
      <button type="button" class="button ghost" :disabled="!!busy" @click="backToText">返回文字</button>
    </div>
  </form>
</template>

<style scoped>
.plan-screenshot textarea { resize: vertical; }
.plan-screenshot-review, .import-section, .import-steps { display: grid; gap: .8rem; }
.import-steps { padding-inline-start: 1.4rem; margin: 0; }
.import-step { padding: .75rem; background: var(--surface-tint); border-radius: .65rem; overflow-wrap: anywhere; }
.import-step > * + *, details > .actions, details > .import-fields { margin-block-start: .5rem; }
.import-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr)); gap: .55rem; }
.plan-screenshot-review :is(details > summary, input, select, .button), .plan-screenshot .button { min-block-size: 3rem; }
summary { cursor: pointer; padding-block: .7rem; }
.import-source { white-space: pre-wrap; overflow-wrap: anywhere; max-block-size: 16rem; overflow: auto; }
.import-excerpt { font-size: .88rem; }
[aria-invalid="true"] { border-color: var(--danger); }
</style>
