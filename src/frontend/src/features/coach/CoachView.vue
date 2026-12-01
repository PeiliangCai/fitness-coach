<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ApiError } from '../../core/api'
import { client, newId } from '../../core/client'
import type { AiTier } from '../../core/types'
import BottomSheet from '../../ui/BottomSheet.vue'
import NutritionRanges from '../../ui/NutritionRanges.vue'
import { activePlan, savePersonalPlan } from '../plans/planRecords'
import PlanEditor from '../plans/PlanEditor.vue'
import TemplatePreview from '../plans/TemplatePreview.vue'
import { displayDate, moveDate } from '../records/localDate'
import { profileId, type Plan, type PlanTemplate, type Profile, type Workout } from '../records/types'
import { errorMessage } from '../records/validation'
import { performedSets, schedulePosition } from '../training/workout'
import CloudAiConsent from './CloudAiConsent.vue'
import { coachIntents, persistCoachWork, readProposal, restoreCoachWork,
  type CoachInput, type CoachIntent, type StoredCoachWork } from './coachTask'

const props = defineProps<{
  visible: boolean
  today: string
  request?: { intent: CoachIntent; workoutId?: string; count: number }
}>()
const emit = defineEmits<{ wallet: [] }>()

const userId = client.state.session?.userId ?? ''
const profile = computed(() => client.get<Profile>('profile', profileId)?.data)
const consent = computed(() => profile.value?.aiConsent === true)
const coachMode = computed(() => client.state.online ? client.state.coachMode : null)
const modeLabels = {
  fixed: '本机固定教练',
  live: 'AGICTO 实时模型',
  unavailable: '教练服务暂不可用',
}
const modeLabel = computed(() => coachMode.value ? modeLabels[coachMode.value] : '模型状态连接后确认')
const restored = userId ? restoreCoachWork(userId) : undefined
const step = ref<'input' | 'confirm' | 'result'>(restored?.proposal ? 'result' : restored ? 'confirm' : 'input')
const work = ref<StoredCoachWork | undefined>(restored)
const intent = ref<CoachIntent>(restored?.task.intent ?? 'plan')
const tier = ref<AiTier>(restored?.task.tier ?? 'basic')
const intake = reactive<Required<CoachInput>>({
  goal: restored?.task.input.goal ?? profile.value?.goal ?? '',
  equipment: restored?.task.input.equipment ?? '',
  strength: restored?.task.input.strength ?? '',
  recovery: restored?.task.input.recovery ?? '',
  availability: restored?.task.input.availability ?? '',
  mealHabits: restored?.task.input.mealHabits ?? '',
  notes: restored?.task.input.notes ?? '',
  workoutId: restored?.task.input.workoutId ?? '',
})

const busy = ref(false)
const tierTrigger = ref<HTMLButtonElement>()
const tierSheetOpen = ref(false)
const editProposed = ref(false)
const error = ref('')
const notice = ref('')
const cacheError = ref(false)
const canOpenWallet = ref(false)
const proposal = computed(() => work.value?.proposal)
const history = computed(() => client.list<Workout>('workout')
  .filter(({ data }) => performedSets(data) > 0)
  .sort((a, b) => b.data.date.localeCompare(a.data.date) || (b.data.startedAt ?? '').localeCompare(a.data.startedAt ?? '')))
const pickedWorkout = computed(() => history.value.find(({ id }) => id === intake.workoutId)?.data)
const active = computed(activePlan)
const labels: { key: Exclude<keyof CoachInput, 'workoutId'>; label: string }[] = [
  { key: 'goal', label: '目标' },
  { key: 'equipment', label: '可用器械' },
  { key: 'strength', label: '当前重量与组次' },
  { key: 'recovery', label: '实际间歇与恢复' },
  { key: 'availability', label: '训练时间' },
  { key: 'mealHabits', label: '饮食习惯' },
  { key: 'notes', label: '其他情况' },
]
const currency = new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 6,
})

watch(() => props.request, (request) => {
  if (!request || busy.value) return
  if (request.workoutId) intake.workoutId = request.workoutId
  if (request.intent !== intent.value || request.workoutId) {
    intent.value = request.intent
    step.value = 'input'
    editProposed.value = false
    error.value = ''
    notice.value = ''
  }
})

watch(() => props.visible, (visible) => {
  if (!visible) tierSheetOpen.value = false
})

function store(next?: StoredCoachWork) {
  work.value = next
  cacheError.value = Boolean(userId) && !persistCoachWork(userId, next)
}

function toTop() {
  window.scrollTo({ top: 0 })
}

function selectTier(next: AiTier) {
  tierSheetOpen.value = false
  if (tier.value === next) return
  tier.value = next
  if (step.value === 'confirm') returnToInput()
}

function confirmIntake() {
  error.value = ''
  notice.value = ''
  canOpenWallet.value = false
  const goal = intake.goal.trim()
  if (!goal || (intent.value === 'review' && !pickedWorkout.value)) {
    error.value = '请填写目标，复盘时还需选择一条训练记录。'
    return
  }
  const input: CoachInput = { goal }
  const notes = intake.notes.trim()
  if (notes) input.notes = notes
  if (intent.value === 'nutrition') {
    if (intake.mealHabits.trim()) input.mealHabits = intake.mealHabits.trim()
  } else {
    for (const key of ['equipment', 'strength', 'recovery', 'availability'] as const) {
      if (intake[key].trim()) input[key] = intake[key].trim()
    }
    if (intent.value === 'review') input.workoutId = intake.workoutId
  }
  const previous = work.value?.task
  const unchanged = previous?.intent === intent.value && previous.tier === tier.value
    && JSON.stringify(previous.input) === JSON.stringify(input)
  if (unchanged && work.value?.proposal) {
    step.value = 'result'
  } else {
    store({ task: { id: unchanged ? previous.id : newId(), intent: intent.value, tier: tier.value, input } })
    step.value = 'confirm'
  }
  toTop()
}

async function generate() {
  const task = work.value?.task
  if (!task || busy.value || !consent.value) return
  busy.value = true
  error.value = ''
  canOpenWallet.value = false
  const billingMode = coachMode.value ?? undefined
  try {
    const response = await client.runAI<unknown>(task.intent, task.tier, task.input, task.id)
    const next = readProposal(task.intent, response.output)
    if (!next) throw new Error('教练返回的内容格式异常，请重试或修改请求。')
    store({ task, proposal: next, cost: response.costCny, billingMode })
    step.value = 'result'
    toTop()
  } catch (failure) {
    if (failure instanceof ApiError && failure.code === 'INSUFFICIENT_FUNDS') {
      error.value = '当前档位额度不足，可查看余额或返回修改档位。'
      canOpenWallet.value = true
    } else {
      error.value = errorMessage(failure)
    }
  } finally {
    busy.value = false
  }
}

async function adopt(action: () => Promise<void>, version: 'planAdopted' | 'nutritionAdopted', message: string) {
  if (busy.value || !work.value) return false
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
    store({ ...work.value, [version]: true })
    notice.value = message
    return true
  } catch (failure) {
    error.value = errorMessage(failure)
    return false
  } finally {
    busy.value = false
  }
}

async function adoptNewPlan(template: PlanTemplate, startDate: string) {
  const draft = work.value
  if (!draft) return
  const id = 'coach-' + draft.task.id
  const saved = await adopt(() => savePersonalPlan(id, template, startDate, props.today, true),
    'planAdopted', '训练计划已保存并启用。')
  if (saved) editProposed.value = false
}

async function adoptReview() {
  const draft = proposal.value?.plan
  const current = active.value
  const taskId = work.value?.task.id
  if (!draft || !current || !taskId) return
  if (current.data.appliedCoachTaskId === taskId) {
    await adopt(async () => {}, 'planAdopted', '复盘建议已应用到后续训练。')
    return
  }
  const position = schedulePosition(current.id, current.data, history.value, props.today)
  const through = Math.min(position.cursor + 1, current.data.days.length)
  const newDays = [...current.data.days.slice(0, through), ...draft.days]
  const tomorrow = moveDate(props.today, 1)
  const scheduledDate = !position.day && position.scheduledDate < tomorrow ? tomorrow : position.scheduledDate
  await adopt(() => client.save('plan', current.id, {
    ...current.data,
    days: newDays,
    cursor: position.cursor,
    scheduledDate,
    appliedCoachTaskId: taskId,
  } satisfies Plan), 'planAdopted', '复盘建议已应用到后续训练。')
}

async function adoptNutrition() {
  const target = proposal.value?.nutrition
  if (!target) return
  await adopt(() => client.save('profile', profileId, {
    ...client.get<Profile>('profile', profileId)?.data,
    nutritionTarget: target,
  } satisfies Profile), 'nutritionAdopted', '每日营养目标已保存。')
}

function returnToInput() {
  step.value = 'input'
  error.value = ''
  notice.value = ''
  editProposed.value = false
  canOpenWallet.value = false
  toTop()
}

function startAnother() {
  store(undefined)
  returnToInput()
}
</script>

<template>
  <div class="page">
    <div class="page-heading coach-heading">
      <h1>AI 教练</h1>
      <button ref="tierTrigger" type="button" class="button secondary tier-trigger" aria-haspopup="dialog"
        :aria-expanded="tierSheetOpen" :disabled="busy" @click="tierSheetOpen = true">
        {{ tier === 'basic' ? '基础档' : '高级档' }} <span aria-hidden="true">⌄</span>
      </button>
      <p class="section-subtitle coach-mode">{{ modeLabel }}</p>
    </div>
    <BottomSheet :open="tierSheetOpen" title="选择使用档位" heading-id="coach-tier-heading"
      :return-focus="tierTrigger" @close="tierSheetOpen = false">
      <p v-if="coachMode === 'fixed'" class="information">本机固定结果用于演练。档位用量只记入演练账本。</p>
      <p v-else-if="coachMode === 'live'" class="section-subtitle">AGICTO 实时请求按实际用量计费。</p>
      <div class="tier-choices">
        <button type="button" class="tier-choice" :aria-pressed="tier === 'basic'" @click="selectTier('basic')">
          <span><strong>基础档</strong><small>先用本月赠额，赠额不足时使用充值余额</small></span>
          <span v-if="tier === 'basic'" class="tier-selected" aria-hidden="true">✓</span>
        </button>
        <button type="button" class="tier-choice" :aria-pressed="tier === 'premium'" @click="selectTier('premium')">
          <span><strong>高级档</strong><small>按量使用充值余额</small></span>
          <span v-if="tier === 'premium'" class="tier-selected" aria-hidden="true">✓</span>
        </button>
      </div>
    </BottomSheet>

    <template v-if="step === 'input'">
      <form class="card" @submit.prevent="confirmIntake">
        <fieldset class="coach-options">
          <legend>这次想和教练聊什么？</legend>
          <label v-for="option in coachIntents" :key="option.id" class="coach-option"
            :class="{ 'coach-selected': intent === option.id }">
            <input v-model="intent" type="radio" name="coach-intent" :value="option.id" />
            <span>{{ option.label }}</span>
          </label>
        </fieldset>

        <label v-if="intent === 'review' && history.length" class="field">复盘哪次训练
          <select v-model="intake.workoutId" required>
            <option value="">选择一次训练</option>
            <option v-for="entry in history" :key="entry.id" :value="entry.id">
              {{ displayDate(entry.data.date) }} · {{ entry.data.title }} · {{ performedSets(entry.data) }} 组
            </option>
          </select>
        </label>
        <p v-if="intent === 'review' && !history.length" class="information">记录实际训练后，再回来选择要复盘的一次。</p>

        <label class="field">{{ intent === 'review' ? '这次想复盘什么？' : '你希望达到什么目标？' }}
          <textarea v-model="intake.goal" rows="2" required placeholder="例如 提升卧推表现，稳定增肌"></textarea>
        </label>
        <template v-if="intent === 'nutrition'">
          <label class="field">平常怎么吃？
            <textarea v-model="intake.mealHabits" rows="2" placeholder="例如 一日三餐、工作日常吃外卖、不喝牛奶"></textarea>
          </label>
        </template>
        <template v-else>
          <label class="field">手边有哪些器械？
            <textarea v-model="intake.equipment" rows="2" placeholder="例如 健身房有杠铃、哑铃、拉力器"></textarea>
          </label>
          <label class="field">目前常练的动作、重量和组次
            <textarea v-model="intake.strength" rows="2" placeholder="例如 卧推 40 kg，3 组，每组约 8 次"></textarea>
          </label>
          <label class="field">实际间歇与恢复情况
            <textarea v-model="intake.recovery" rows="2" placeholder="例如 休息两分钟。上次因为等器械多等了 40 秒"></textarea>
          </label>
          <label class="field">每周几天，每次能练多久？
            <input v-model="intake.availability" placeholder="例如 周一、周三和周五，每次 45 分钟" />
          </label>
        </template>
        <label class="field">还有什么需要教练知道？（可选）
          <textarea v-model="intake.notes" rows="2"></textarea>
        </label>

        <button class="button solid" type="submit" :disabled="intent === 'review' && !history.length">核对我的意向</button>
      </form>
    </template>

    <template v-else-if="step === 'confirm' && work">
      <section class="card">
        <div class="section-head">
          <h2>{{ coachIntents.find(({ id }) => id === work?.task.intent)?.label }} · 确认意向</h2>
          <span class="badge">{{ work.task.tier === 'basic' ? '基础档' : '高级档' }}</span>
        </div>
        <dl class="intent-summary">
          <div v-for="{ key, label } in labels.filter(({ key }) => work?.task.input[key])" :key="key">
            <dt>{{ label }}</dt><dd>{{ work.task.input[key] }}</dd>
          </div>
          <div v-if="work.task.input.workoutId && pickedWorkout">
            <dt>复盘记录</dt><dd>{{ displayDate(pickedWorkout.date) }} · {{ pickedWorkout.title }} · {{ performedSets(pickedWorkout) }} 组</dd>
          </div>
        </dl>
        <p class="section-subtitle">确认后才会请教练生成建议。建议保存为草案，由你决定是否应用。</p>
        <div class="actions actions-fill">
          <button type="button" class="button solid" :disabled="busy || !client.state.online || !consent" @click="generate">
            {{ busy ? '正在生成…' : '确认并请教练生成' }}
          </button>
          <button type="button" class="button secondary" :disabled="busy" @click="returnToInput">返回修改</button>
        </div>
        <p v-if="!client.state.online" class="section-subtitle">当前离线，联网后可继续。</p>
        <p v-if="cacheError" class="error-text" role="alert">这次请求暂时无法存到本机。离开应用后可能需要重新填写。</p>
      </section>
      <CloudAiConsent v-if="!consent" />
    </template>

    <template v-else-if="proposal && work">
      <section v-if="proposal.plan" class="card">
        <div class="section-head">
          <h2>{{ work.task.intent === 'review' ? '复盘建议' : '训练草案' }}</h2>
          <span class="badge" :class="{ accent: work.planAdopted }">{{ work.planAdopted ? '已采纳' : '等你确认' }}</span>
        </div>
        <p v-if="proposal.rationale">{{ proposal.rationale }}</p>
        <ul v-if="proposal.evidence.length" class="evidence">
          <li v-for="(entry, index) in proposal.evidence" :key="index">{{ entry }}</li>
        </ul>
        <TemplatePreview v-if="!editProposed" :template="proposal.plan" />
        <template v-if="!work.planAdopted">
          <template v-if="work.task.intent === 'review' && active">
            <p class="section-subtitle">采纳后保留当前安排与历史记录，建议用于后续训练。</p>
            <button type="button" class="button solid" :disabled="busy" @click="adoptReview">采纳到后续训练</button>
          </template>
          <PlanEditor v-else-if="editProposed" :template="proposal.plan" :start-date="today" :busy="busy"
            submit-label="采纳并启用" @save="adoptNewPlan" @cancel="editProposed = false" />
          <button v-else type="button" class="button solid" :disabled="busy" @click="editProposed = true">确认日期和重量</button>
        </template>
      </section>
      <section v-if="proposal.nutrition" class="card">
        <div class="section-head">
          <h2>每日营养建议</h2>
          <span class="badge" :class="{ accent: work.nutritionAdopted }">{{ work.nutritionAdopted ? '已采纳' : '等你确认' }}</span>
        </div>
        <p>{{ proposal.nutrition.explanation }}</p>
        <NutritionRanges :ranges="proposal.nutrition.ranges" />
        <button v-if="!work.nutritionAdopted" type="button" class="button solid" :disabled="busy"
          @click="adoptNutrition">设为每日营养目标</button>
      </section>
      <section class="card">
        <p v-if="work.cost !== undefined" class="section-subtitle">
          {{ work.billingMode === 'fixed' ? '演练扣额' : '本次费用' }} {{ currency.format(work.cost) }}
        </p>
        <div class="actions">
          <button type="button" class="button secondary" :disabled="busy" @click="startAnother">发起新请求</button>
          <button type="button" class="button ghost" @click="emit('wallet')">查看 AI 额度</button>
        </div>
      </section>
    </template>
    <p v-if="notice" class="success-text" role="status">{{ notice }}</p>
    <div v-if="error" class="coach-feedback">
      <p class="error-text" role="alert">{{ error }}</p>
      <button v-if="canOpenWallet" type="button" class="button secondary" @click="emit('wallet')">查看 AI 额度</button>
    </div>
  </div>
</template>

<style scoped>
.coach-heading { grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
.coach-mode { grid-column: 1 / -1; }
.tier-trigger { min-width: 80px; white-space: nowrap; }
.tier-trigger span { margin-inline-start: 3px; }
.coach-options { border: 0; padding: 0; margin: 0; min-width: 0; }
.coach-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.coach-options legend { margin-bottom: 8px; font-size: .88rem; font-weight: 750; }
.coach-option { display: grid; justify-items: center; align-content: center; gap: 5px; min-height: 59px; padding: 7px 4px; border: 1px solid var(--line); border-radius: 10px; text-align: center; font-size: .8rem; font-weight: 700; cursor: pointer; }
.coach-option:focus-within { outline-offset: 2px; }
.coach-selected { background: #eaf2d9; border-color: #a5bd8d; }
.coach-option input { accent-color: var(--green); }
.tier-choices { display: grid; gap: 8px; }
.tier-choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 59px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--white);
  text-align: start;
  color: var(--ink);
}
.tier-choice[aria-pressed="true"] { background: #eaf2d9; border-color: #a5bd8d; }
.tier-choice small { display: block; margin-top: 3px; color: var(--muted); }
.tier-selected { color: var(--green); font-weight: 800; }
.intent-summary { display: grid; gap: 9px; }
.intent-summary > div { padding: 9px; border-radius: 9px; background: #f0f4eb; }
.intent-summary dt { font-size: .76rem; color: var(--muted); font-weight: 700; }
.intent-summary dd { margin-top: 3px; white-space: pre-wrap; font-size: .88rem; }
.evidence { display: grid; gap: 5px; margin: 0; padding-inline-start: 20px; color: var(--muted); font-size: .86rem; }
.coach-feedback { position: sticky; bottom: calc(77px + env(safe-area-inset-bottom, 0px)); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 9px 12px; background: var(--white); border: 1px solid var(--line); border-radius: 9px; }
</style>
