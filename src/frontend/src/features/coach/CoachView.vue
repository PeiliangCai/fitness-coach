<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { aiFailure, aiFailureText, canRestartAiRequest, type AiFailure } from '../../core/aiFeedback'
import { ApiError, invalidResponse } from '../../core/api'
import { client, newId } from '../../core/client'
import type { AiTier } from '../../core/types'
import { useUpdateGuard } from '../../platform/updates'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { activeSheet } from '../../ui/sheetStack'
import { savePersonalPlan } from '../plans/planRecords'
import { isLongPlanPreview } from '../plans/planPresentation'
import { applyPlanReview } from '../plans/planSchedule'
import { parsePlanTemplate } from '../plans/template'
import { displayDate, localDate } from '../records/localDate'
import { profileId, type Measurement, type Plan, type PlanTemplate, type Profile, type Workout } from '../records/types'
import { performedSets, schedulePosition, uniquePlannedWorkouts, workoutRecordCount } from '../training/workout'
import CloudAiConsent from './CloudAiConsent.vue'
import CoachAbilityForm from './CoachAbilityForm.vue'
import CoachDraftPanel from './CoachDraftPanel.vue'
import CoachNutritionForm from './CoachNutritionForm.vue'
import CoachPlanImport from './CoachPlanImport.vue'
import { coachComposerContext, writeCoachComposer, type CoachComposerContext } from './coachComposer'
import {
  addCoachDraft, addCoachPlanNote, addCoachReply, addPlanVersionReply, addScopeReminder, advanceCoach, appendCoachRequest, attachPlanDraft, beginCoachPlan, chooseCoachPlanTopic,
  coachMessageLimit, coachPlanNotesLimit, coachPreferences, coachRequestByteLimit, coachRequestInput, confirmCoachTrainingAbility, isClearlyOffTopic,
  isLegacyNutritionRequest, isPlanStage, isPreferenceStage,
  nextPlanStage, pendingCoachApproval, planRequestFields, readCoachReply, rememberPreference, reopenCoachPlan, replaceCoachMessage,
  waitingOnNutritionResult,
  type CoachConversation, type CoachDraft, type CoachMessage, type CoachPreferenceStage, type CoachRequest,
  type CoachRequestInput, type CoachStage,
} from './coachConversation'
import { importedPlanBaseline, importedPlanUpdate, type CoachPlanImportSelection } from './coachPlanImport'
import { messageRecordId } from './coachRecords'
import { coachIntents, readProposal, type CoachIntent } from './coachTask'
import { changesToSave, nutritionForm, nutritionProfileSummary, savedNutritionProfile, type NutritionIntakeForm, type NutritionProfileSnapshot } from './nutritionIntake'
import { asksForNewNutritionTarget } from './nutritionIntent'
import { asksForNewTrainingPlan, asksForUnspecifiedPlan, asksToImportPlanScreenshot } from './planIntent'
import { identifyPlanShare, planEditTextAlongsideCode } from './planShareCode'
import { findPlanVersion, requestedPlanVersion } from './planVersions'
import { describeTrainingAbility, readTrainingAbility, type TrainingAbility, type TrainingAbilityDraft } from './trainingAbility'
import { useCoachConversation } from './useCoachConversation'
import { useCoachPlanClipboard } from './useCoachPlanClipboard'

const props = defineProps<{
  visible: boolean
  today: string
  request?: { intent: CoachIntent; workoutId?: string; count: number }
  replyTargetId?: string
}>()
const emit = defineEmits<{ wallet: []; measurements: []; screenshotImport: []; replyReady: [reply: { accountId: string; messageId: string }] }>()

const userId = client.state.session?.userId ?? ''
const resetGeneration = client.state.resetGeneration
const currentAccount = () => client.state.session?.userId === userId && client.state.resetGeneration === resetGeneration
const profile = computed(() => client.get<Profile>('profile', profileId)?.data)
const measurements = computed(() => client.list<Measurement>('measurement'))
const savedNutrition = computed(() => savedNutritionProfile(profile.value, measurements.value, props.today))
const consent = computed(() => profile.value?.aiConsent === true)
const { conversation, cacheError, store, flush } = useCoachConversation(userId, profile.value?.goal)
const stage = computed(() => {
  const current = conversation.value
  return current.stage === 'planReady' ? nextPlanStage(current.preferences, current.planIntake?.ability) : current.stage
})
const approvalPending = computed(() => pendingCoachApproval(conversation.value))
const history = computed(() => uniquePlannedWorkouts(client.list<Workout>('workout')).filter(({ data }) => performedSets(data) > 0)
  .sort((a, b) => b.data.date.localeCompare(a.data.date) || (b.data.startedAt ?? '').localeCompare(a.data.startedAt ?? '')))
const planNoteMode = computed(() => !conversation.value.askInstead && !conversation.value.revision
  && (stage.value === 'planReady' || stage.value === 'planNotes'))
const preferenceMode = computed(() => !conversation.value.askInstead && !conversation.value.revision && !planNoteMode.value
  && isPreferenceStage(stage.value) ? coachPreferences[stage.value] : undefined)
const suggestions = computed(() => stage.value === 'open' ? conversation.value.messages.at(-1)?.options ?? [] : [])
const homeTopics = [
  { id: 'plan', icon: 'plan', label: '制定训练计划', detail: '按目标、训练时间和器械安排' },
  { id: 'review', icon: 'activity', label: '复盘训练', detail: '看看做过的组次和下次怎么练' },
  { id: 'nutrition', icon: 'meals', label: '制定营养目标', detail: '确定每日热量和营养区间' },
] as const
const coachPortrait = import.meta.env.BASE_URL + 'images/coach-portrait.webp'
const atWelcome = computed(() => conversation.value.messages.length === 1 && stage.value === 'welcome')
const draftsById = computed(() => new Map(conversation.value.drafts.map((draft) => [draft.id, draft])))
const composeContext = computed(() => coachComposerContext(conversation.value))
const composer = computed({
  get: () => conversation.value.composerDrafts?.[composeContext.value] ?? '',
  set: (value) => store(writeCoachComposer(conversation.value, value)),
})
const revisionTitle = computed(() => {
  const revision = conversation.value.revision
  if (!revision) return undefined
  const attached = draftsById.value.get(revision.draftId)
  if (revision.part === 'plan' && attached?.source) return `调整「${draftLabel(attached)}」`
  return revision.part === 'nutrition' ? '调整每日营养目标' : '调整训练草案'
})
const composerLabel = computed(() => revisionTitle.value || preferenceMode.value?.label
  || (planNoteMode.value ? '补充训练要求' : conversation.value.askInstead ? '向教练提问' : '给教练留言'))
const composerPlaceholder = computed(() => {
  if (approvalPending.value) return '请先确认上面的请求'
  if (revisionTitle.value) return '说说想改哪里'
  if (planNoteMode.value) return '填写时间、动作或其他限制'
  return preferenceMode.value ? '也可以自己填写' : '说说你的训练或营养问题'
})

const sendingId = ref('')
const showAbilityForm = computed(() => stage.value === 'planAbility' && !approvalPending.value && !sendingId.value
  && !conversation.value.revision && !conversation.value.askInstead)
const nutritionIntake = computed(() => conversation.value.nutritionIntake)
const nutritionFormRef = ref<InstanceType<typeof CoachNutritionForm>>()
const savingNutrition = ref(false)
const nutritionSaveError = ref('')
const adopting = ref(false)
const editingPlan = ref(false)
const composerError = ref('')
const multiplePlanCodes = '识别到多个训练分享码。请一次只输入或粘贴一个。'
const syncNotice = ref('')
const draftError = ref('')
const announcement = ref('')
const animatedId = ref('')
const composerInput = ref<HTMLTextAreaElement>()
const composerBox = ref<HTMLFormElement>()
const composerHeight = ref(0)
const composerInFlow = ref(false)
const navigationHeight = ref(0)
const topbarHeight = ref(0)
const tierTrigger = ref<HTMLButtonElement>()
const tierSheetOpen = ref(false)
const workoutHistoryTrigger = ref<HTMLButtonElement>()
const workoutHistoryOpen = ref(false)
const draftSheet = ref<InstanceType<typeof BottomSheet>>()
const draftSheetOpen = ref(false)
const draftTrigger = ref<HTMLElement>()
const draftListReturn = ref<{ button: HTMLButtonElement; top: number }>()
const draftChoices = ref<ReadonlySet<string>>()
const pickedDraftId = ref('')
const pickedDraft = computed(() => draftsById.value.get(pickedDraftId.value))
const fillDraftPreview = computed(() => {
  const plan = pickedDraft.value?.proposal.plan
  return !editingPlan.value && Boolean(plan && isLongPlanPreview(plan))
})
const orderedDrafts = computed(() => [...conversation.value.drafts].reverse())
const visibleDrafts = computed(() => orderedDrafts.value.filter((draft) => !draftChoices.value || draftChoices.value.has(draft.id)))
const planImport = shallowRef<{ trigger?: HTMLElement; code?: string; adjustment?: string; source?: CoachComposerContext }>()
const canImportPlan = computed(() => !sendingId.value && !approvalPending.value && !adopting.value)
const {
  enabled: detectClipboard, supported: clipboardSupported, detected: detectedCode,
  setEnabled: setClipboardDetection, dismiss: dismissDetectedCode, paste: pastePlanCode,
} = useCoachPlanClipboard(userId, () => props.visible && currentAccount(),
  () => canImportPlan.value && !planImport.value && !activeSheet.value)
const showClipboardSuggestion = computed(() => Boolean(detectedCode.value) && canImportPlan.value
  && !showAbilityForm.value && !nutritionIntake.value)
const sourcePlan = computed(() => {
  const source = pickedDraft.value?.source
  if (source?.kind === 'personal') return client.get<Plan>('plan', source.planId)
})
const sourceUpdate = computed(() => {
  const draft = pickedDraft.value
  const source = draft?.source
  const plan = draft?.proposal.plan
  if (!plan || !draft || source?.kind !== 'personal') return
  if (client.state.conflicts.some(({ kind, id }) => kind === 'plan' && id === source.planId)) {
    return { blocked: '原计划有待处理的同步冲突。请先确认要保留的版本，或另存这份草案。' }
  }
  const current = sourcePlan.value?.data
  const baseline = current && importedPlanBaseline(source, current, draftsById.value)
  return importedPlanUpdate(source.planId, current, baseline, plan, client.list<Workout>('workout'), props.today, draft.id)
})
const currency = new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 6,
})

watch(composeContext, () => { composerError.value = '' })

useUpdateGuard(() => cacheError.value || planImport.value ? 'draft'
  : sendingId.value || adopting.value || savingNutrition.value ? 'busy' : undefined)

function tierLabel(tier: AiTier) {
  return tier === 'basic' ? '基础档' : '高级档'
}

function intentLabel(intent: CoachIntent) {
  return coachIntents.find(({ id }) => id === intent)?.label ?? '训练计划'
}

function draftLabel(draft: CoachDraft) {
  if (draft.proposal.plan) return draft.proposal.plan.name
  return draft.previousDraftId ? '调整后的营养目标' : '每日营养目标'
}

function draftChoiceDetails(draft: CoachDraft) {
  const order = conversation.value.messages.find((entry) => entry.draftId === draft.id)?.order
  const date = order && Number.isFinite(new Date(order).getTime()) ? displayDate(localDate(new Date(order))) : undefined
  const sessions = draft.proposal.plan?.days.filter(({ type }) => type === 'train') ?? []
  return [date, `${sessions.length} 个训练日`, sessions[0]?.title].filter(Boolean).join(' · ')
}

function coachPlanId(draftId: string) {
  return 'coach-' + draftId
}

function draftIsCurrent(draft: CoachDraft) {
  if (draft.source?.kind === 'personal') {
    const current = client.get<Plan>('plan', draft.source.planId)?.data
    return Boolean(current?.active && current.appliedCoachTaskId === draft.id)
  }
  const current = client.get<Plan>('plan', coachPlanId(draft.id))
  if (draft.source?.kind === 'share') return Boolean(current?.data.active)
  if (!current?.data.active) return false
  const preview = parsePlanTemplate(draft.proposal.plan)
  return Boolean(preview && JSON.stringify(preview) === JSON.stringify(parsePlanTemplate(current.data)))
}

function reviewPlan(draft: CoachDraft) {
  const workout = draft.workoutId ? client.get<Workout>('workout', draft.workoutId)?.data : undefined
  const source = draft.intent === 'review' && workout?.planId ? client.get<Plan>('plan', workout.planId) : undefined
  if (source?.data.active) return source
}

function quotedTier(request: CoachRequest) {
  if (request.started && lookupOnlyRequest(request)) return request.tier
  return !request.started || request.issue?.reason === 'quota' || canRestartAiRequest(request.issue)
    ? conversation.value.tier : request.tier
}

function requestLabel(request: CoachRequest) {
  if (storedPlanSelection(request)) return '查看已有草案'
  if (!request.started && request.input.sourceTemplate) return '确认生成调整草案'
  if (!request.started) return request.kind === 'chat' ? '确认并发送' : '确认并生成'
  if (lookupOnlyRequest(request) || request.issue?.reason === 'checking' || request.issue?.reason === 'processing') return '查询结果'
  if (canRestartAiRequest(request.issue) && request.kind !== 'chat') return '重新生成'
  return request.issue ? '重试' : '继续请求'
}

function canEdit(request: CoachRequest) {
  return !request.started || ['released', 'quota', 'consent', 'input', 'planSize', 'workout'].includes(request.issue?.reason ?? '')
}

function storedPlanSelection(request: CoachRequest) {
  if (!canEdit(request)) return
  const content = request.kind === 'chat' ? request.input.message : request.kind === 'plan' ? request.input.feedback : undefined
  return content && requestedPlanVersion(content) ? content : undefined
}

function isLegacyPlanRequest({ kind, input }: CoachRequest) {
  return (kind === 'plan' && !input.draft && !input.sourceTemplate && !readTrainingAbility(input.trainingAbility))
    || (kind === 'chat' && Boolean(input.message && (asksForNewTrainingPlan(input.message) || asksForUnspecifiedPlan(input.message))))
}

function isUnspecifiedPlanRequest({ kind, input }: CoachRequest) {
  return kind === 'chat' && Boolean(input.message && asksForUnspecifiedPlan(input.message))
}

function lookupOnlyRequest(request: CoachRequest) {
  return isLegacyNutritionRequest(request) || isLegacyPlanRequest(request)
}

function needsNutritionBeforeSending(request: CoachRequest) {
  return isLegacyNutritionRequest(request) && (!request.started || canRestartAiRequest(request.issue))
}

function needsAbilityBeforeSending(request: CoachRequest) {
  return !isLegacyNutritionRequest(request) && isLegacyPlanRequest(request) && (!request.started || canRestartAiRequest(request.issue))
}

function requestAbilitySummary({ kind, input }: CoachRequest) {
  const ability = kind === 'plan' && !input.draft && !input.sourceTemplate && readTrainingAbility(input.trainingAbility)
  return ability ? describeTrainingAbility(ability) : undefined
}

function workoutLabel(workout: Workout) {
  return displayDate(workout.date) + ' · ' + workout.title + ' · ' + workoutRecordCount(workout)
}

let scrollOffset: number | undefined
let resizeObserver: ResizeObserver | undefined
let measureCoachLayout: (() => void) | undefined

function rememberScroll() {
  if (props.visible && !activeSheet.value && !planImport.value) scrollOffset = window.scrollY
}

function scrollTopInset(scroller: Element) {
  return (window.visualViewport?.offsetTop ?? 0) + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0)
}

async function revealEnd(focus = false) {
  await nextTick()
  if (!props.visible || activeSheet.value || planImport.value) return
  const latest = conversation.value.messages.at(-1)
  const message = latest && document.getElementById('coach-message-' + latest.id)
  if (focus) message?.focus({ preventScroll: true })
  const scroller = document.scrollingElement ?? document.documentElement
  const end = scroller.scrollHeight - scroller.clientHeight
  const inset = scrollTopInset(scroller)
  // With a short viewport, the suggested questions can push the reply above the visible area.
  if (latest?.role === 'assistant' && message && message.getBoundingClientRect().top + window.scrollY < end + inset) {
    message.scrollIntoView({ block: 'start' })
  } else {
    window.scrollTo({ top: end })
  }
  scrollOffset = window.scrollY
}

async function revealMessage(id: string, focus = false, block: ScrollLogicalPosition = 'nearest') {
  await nextTick()
  if (!props.visible || activeSheet.value || planImport.value) return
  const target = document.getElementById('coach-message-' + id)
  if (!target) return
  target.scrollIntoView({ block })
  if (focus) {
    const scroller = document.scrollingElement ?? document.documentElement
    // An oversized message can put its first line behind the toolbar with nearest alignment.
    if (block === 'nearest' && target.getBoundingClientRect().top < scrollTopInset(scroller)) {
      target.scrollIntoView({ block: 'start' })
    }
    target.focus({ preventScroll: true })
  }
  scrollOffset = window.scrollY
}

function announceNext(next: CoachConversation, focus: boolean | 'user') {
  store(next)
  const latest = next.messages.at(-1)
  const sent = focus === 'user' ? next.messages.at(-2) : undefined
  animatedId.value = sent?.id ?? latest?.id ?? ''
  announcement.value = focus === true ? '' : latest?.content ?? ''
  if (sent) void revealMessage(sent.id, true)
  else void revealEnd(focus === true)
}

watch([() => props.visible, () => props.replyTargetId], async ([visible, target]) => {
  if (!visible) {
    planImport.value = undefined
    tierSheetOpen.value = false
    workoutHistoryOpen.value = false
    closeDrafts()
    return
  }
  await nextTick()
  if (target) void revealMessage(target, true, 'start')
  else if (scrollOffset !== undefined) window.scrollTo({ top: scrollOffset })
  else if (nutritionIntake.value) nutritionFormRef.value?.focus()
  else if (conversation.value.messages.length > 1) void revealEnd()
})

function openPlanImport(trigger: EventTarget | null, code?: string, adjustment?: string, source?: CoachComposerContext) {
  if (!canImportPlan.value || !props.visible) return
  planImport.value = { trigger: trigger instanceof HTMLElement ? trigger : undefined, code, adjustment, source }
  dismissDetectedCode()
}

function pasteIntoComposer(event: ClipboardEvent) {
  if (!canImportPlan.value || !props.visible) return
  const pasted = event.clipboardData?.getData('text/plain') ?? ''
  const { code, ambiguous } = identifyPlanShare(pasted, true)
  if (ambiguous) {
    event.preventDefault()
    composerError.value = multiplePlanCodes
    return
  }
  if (!code) return
  event.preventDefault()
  openPlanImport(event.currentTarget, code, planEditTextAlongsideCode(pasted, code))
}

async function importIntoConversation(selection: CoachPlanImportSelection) {
  const importing = planImport.value
  if (!importing || !currentAccount() || !canImportPlan.value) return
  const id = newId()
  const { template, personal } = selection
  const draft: CoachDraft = {
    id, intent: 'plan', proposal: { plan: template, evidence: [] },
    startDate: personal?.startDate ?? props.today,
    source: personal ? { kind: 'personal', planId: personal.id, importedDraftId: id } : { kind: 'share' },
  }
  const previous = importing.source ? writeCoachComposer(conversation.value, '', importing.source) : conversation.value
  planImport.value = undefined
  composerError.value = ''
  syncNotice.value = ''
  const next = attachPlanDraft(previous, draft, `导入「${template.name}」`,
    '计划已导入。告诉我想改的动作、重量、组次或间歇。')
  announceNext(importing.adjustment ? writeCoachComposer(next, importing.adjustment) : next, false)
  await nextTick()
  if (currentAccount() && props.visible) void revealEnd()
}

watch(() => conversation.value.messages.length, (_length, previous) => {
  if (previous === 1 && props.visible && !animatedId.value) void revealEnd()
})

watch(showClipboardSuggestion, async (show) => {
  if (!show || !props.visible || activeSheet.value) return
  const scroller = document.scrollingElement ?? document.documentElement
  const atEnd = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 32
  if (!atEnd) return
  await nextTick()
  if (showClipboardSuggestion.value && props.visible && !activeSheet.value) {
    window.scrollTo({ top: scroller.scrollHeight - scroller.clientHeight })
  }
})

watch(composerInFlow, (inFlow) => {
  if (inFlow && props.visible && document.activeElement === composerInput.value) {
    composerInput.value?.scrollIntoView({ block: 'nearest' })
  }
}, { flush: 'post' })

onMounted(() => {
  window.addEventListener('scroll', rememberScroll, { passive: true })
  const composerElement = composerBox.value
  const shell = composerElement?.closest('.app-shell')
  const navigation = shell?.querySelector<HTMLElement>('.bottom-nav')
  const topbar = shell?.querySelector<HTMLElement>('.topbar')
  if (!composerElement) return
  measureCoachLayout = () => {
    const barHeight = topbar?.offsetHeight ?? 0
    const tabsHeight = navigation?.offsetHeight ?? 0
    if (tabsHeight) navigationHeight.value = tabsHeight
    if (barHeight) topbarHeight.value = barHeight
    if (!props.visible) return
    composerHeight.value = composerElement.offsetHeight
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight
    const available = viewportHeight - barHeight - tabsHeight
    const touchTarget = composerElement.querySelector('button[type="submit"]')?.clientHeight ?? 48
    composerInFlow.value = available < composerHeight.value + 2.5 * touchTarget
  }
  measureCoachLayout()
  window.addEventListener('resize', measureCoachLayout)
  window.visualViewport?.addEventListener('resize', measureCoachLayout)
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(measureCoachLayout)
    resizeObserver.observe(composerElement)
    if (navigation) resizeObserver.observe(navigation)
    if (topbar) resizeObserver.observe(topbar)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', rememberScroll)
  if (measureCoachLayout) {
    window.removeEventListener('resize', measureCoachLayout)
    window.visualViewport?.removeEventListener('resize', measureCoachLayout)
  }
  resizeObserver?.disconnect()
})

function showGuide(next: CoachStage, userText?: string) {
  composerError.value = ''
  const leavePlan = next === 'welcome' || next === 'nutritionGoal' || next === 'chooseWorkout'
  const leaveNutrition = next === 'welcome' || next === 'chooseWorkout'
  announceNext(advanceCoach(conversation.value, {
    stage: next, ...(leavePlan ? { planIntake: undefined } : {}),
    ...(leaveNutrition ? { nutritionIntake: undefined, nutritionRequest: undefined } : {}),
  }, userText), true)
}

function chooseWorkout(id: string, workout: Workout) {
  workoutHistoryOpen.value = false
  const label = workoutLabel(workout)
  announceNext(advanceCoach(conversation.value, {
    stage: 'reviewReady', workout: { id, label }, planIntake: undefined, nutritionIntake: undefined, nutritionRequest: undefined,
  }, label), true)
}

function startTopic(intent: CoachIntent, workoutId?: string) {
  switch (intent) {
    case 'plan': {
      composerError.value = ''
      if (approvalPending.value) void revealMessage(approvalPending.value.id, true)
      else announceNext(beginCoachPlan(conversation.value), true)
      break
    }
    case 'nutrition': {
      const pending = approvalPending.value
      if (pending) {
        void revealMessage(pending.id, true)
      } else if (nutritionIntake.value) {
        void focusNutrition()
      } else {
        const current = conversation.value
        const request = stage.value === 'planTopic' ? current.planIntake?.request : undefined
        composerError.value = ''
        announceNext(advanceCoach(current, {
          stage: 'nutritionGoal', planIntake: undefined, nutritionRequest: request,
        }, '制定营养目标'), true)
      }
      break
    }
    case 'review': {
      const workout = workoutId && history.value.find(({ id }) => id === workoutId)
      if (workout) chooseWorkout(workout.id, workout.data)
      else showGuide('chooseWorkout', '复盘训练')
      break
    }
  }
}

watch(() => props.request, (request) => {
  if (request) startTopic(request.intent, request.workoutId)
})

function setTier(tier: AiTier) {
  tierSheetOpen.value = false
  if (tier !== conversation.value.tier) {
    store({ ...conversation.value, tier })
    announcement.value = '已切换至' + tierLabel(tier)
  }
}

function takePreference(key: CoachPreferenceStage, value: string, fromComposer = false) {
  composerError.value = ''
  const current = writeCoachComposer(conversation.value, '', key)
  if (key === 'planNotes' && value === '暂不补充') {
    announceNext(advanceCoach(current, { stage: nextPlanStage(current.preferences, current.planIntake?.ability) }, value), true)
    return
  }
  announceNext(rememberPreference(current, key, value), !fromComposer)
}

function changeTrainingAbility(draft?: TrainingAbilityDraft) {
  const current = conversation.value
  store({ ...current, planIntake: { ...current.planIntake, draft } })
}

function confirmTrainingAbility(ability: TrainingAbility) {
  const current = conversation.value
  const next = confirmCoachTrainingAbility(current, ability)
  if (next !== current) announceNext(next, true)
}

function editTrainingAbility() {
  const { planIntake } = conversation.value
  announceNext(advanceCoach(conversation.value, {
    stage: 'planAbility', planIntake: { ...planIntake, ability: undefined, draft: { ...planIntake?.ability } },
  }), true)
}

async function askInstead(value: boolean) {
  composerError.value = ''
  store({ ...conversation.value, askInstead: value })
  await nextTick()
  composerInput.value?.focus()
}

function stageFor(intent: CoachIntent): CoachStage {
  if (intent === 'review') return conversation.value.workout ? 'reviewReady' : 'chooseWorkout'
  return intent === 'nutrition' ? 'nutritionReady' : nextPlanStage(conversation.value.preferences)
}

async function focusNutrition() {
  await nextTick()
  if (props.visible && !activeSheet.value) nutritionFormRef.value?.focus()
}

function openNutritionIntake(content: string, fields: CoachRequestInput = {}, entry?: CoachMessage, originalIssue?: AiFailure,
  source = conversation.value) {
  if (sendingId.value && sendingId.value !== entry?.id) return
  const current = entry ? replaceCoachMessage(source, entry.id, (message) => {
    if (originalIssue && message.request) return [{ ...message, request: { ...message.request, issue: originalIssue } }]
    return []
  }) : source
  const baseline = savedNutrition.value
  const existingInput = entry?.request?.kind === 'nutrition' ? entry.request.input : undefined
  const { history: _history, ...input } = existingInput ?? { ...fields, preferences: current.preferences }
  const form = nutritionForm(input.nutritionProfile ?? baseline, props.today)
  if (input.nutritionProfile) form.editing = true
  nutritionSaveError.value = ''
  composerError.value = ''
  store({
    ...current, stage: 'nutritionReady', composer: '', askInstead: false, revision: undefined, planIntake: undefined,
    nutritionRequest: input.nutritionRequest, nutritionIntake: { baseline, form, content, input },
  })
  void focusNutrition()
}

watch(savedNutrition, (saved) => {
  const intake = nutritionIntake.value
  if (!intake || savingNutrition.value || JSON.stringify(intake.baseline) === JSON.stringify(saved)) return
  const before = nutritionForm(intake.baseline, props.today)
  const latest = nutritionForm(saved, props.today)
  const form = { ...intake.form }
  if (form.heightCm === before.heightCm) form.heightCm = latest.heightCm
  if (form.weightKg === before.weightKg && form.weightDate === before.weightDate) {
    form.weightKg = latest.weightKg
    form.weightDate = latest.weightDate
  }
  if (!form.heightCm || !form.weightKg) form.editing = true
  store({ ...conversation.value, nutritionIntake: { ...intake, baseline: saved, form } })
})

function updateNutritionForm(form: NutritionIntakeForm) {
  const intake = nutritionIntake.value
  if (!intake) return
  nutritionSaveError.value = ''
  store({ ...conversation.value, nutritionIntake: { ...intake, form } })
}

function cancelNutritionIntake() {
  store({ ...conversation.value, nutritionIntake: undefined })
  void revealEnd()
}

async function confirmNutrition(body: NutritionProfileSnapshot, save: boolean) {
  const intake = nutritionIntake.value
  if (!intake || savingNutrition.value || !currentAccount()) return
  const input = { ...intake.input, nutritionProfile: body }
  if (waitingOnNutritionResult(conversation.value, intake.content)) {
    nutritionSaveError.value = '相同的营养请求还在处理中。可在原消息查询结果。'
    return
  }
  if (new TextEncoder().encode(JSON.stringify(input)).length > 62_000) {
    nutritionSaveError.value = '这次的内容太长。请缩短说明后再试。'
    return
  }
  if (save) {
    const { changes, weightConflict } = changesToSave(body, profile.value, measurements.value)
    if (changes.length) {
      savingNutrition.value = true
      try {
        await client.saveMany(changes, userId, resetGeneration)
      } catch {
        nutritionSaveError.value = '暂时无法保存到「我的」。填写内容仍在，可以重试。'
        return
      } finally {
        savingNutrition.value = false
      }
    }
    if (weightConflict) syncNotice.value = '同日已有体重，本次体重随请求使用。可在「我的」编辑原记录。'
    else if (changes.length) syncNotice.value = client.state.online ? '资料已保存到「我的」。' : '资料已保存到「我的」，联网后会同步。'
  }
  if (!currentAccount() || nutritionIntake.value !== intake) return
  const next = appendCoachRequest(conversation.value, intake.content, 'nutrition', input)
  const message = next.messages.at(-1)
  store(next)
  if (message) {
    animatedId.value = message.id
    void revealMessage(message.id, true)
  }
}

function prepare(content: string, kind: CoachRequest['kind'], fields: CoachRequestInput, previousDraftId?: string,
  current = conversation.value) {
  if (sendingId.value) return
  if (approvalPending.value) {
    void revealMessage(approvalPending.value.id, true)
    return
  }
  const newPlan = kind === 'plan' && !fields.draft && !fields.sourceTemplate
  const pending = current.messages.some((entry) => {
    const request = entry.request
    if (request?.kind !== kind || request.previousDraftId !== previousDraftId
      || request.input.workoutId !== fields.workoutId || canEdit(request)) return false
    if (!newPlan) return entry.content === content
    return request.input.planRequest === fields.planRequest
      && request.input.preferences?.notes === (fields.preferences ?? current.preferences).notes
  })
  if (pending) {
    syncNotice.value = '相同的请求已保留。可在原消息继续该请求。'
    return
  }
  const input = coachRequestInput(current, fields)
  if (new TextEncoder().encode(JSON.stringify(input)).length > coachRequestByteLimit(input)) {
    composerError.value = fields.sourceTemplate ? aiFailureText({ reason: 'planSize' }, 'coach')
      : '这次的内容太长。请缩短说明或修改草案后再试。'
    return
  }
  store(appendCoachRequest(current, content, kind, input, previousDraftId))
  composerError.value = ''
  syncNotice.value = ''
  animatedId.value = conversation.value.messages.at(-1)?.id ?? ''
  void revealEnd(true)
}

function prepareQuestion(content: string, current = conversation.value) {
  if (isClearlyOffTopic(content)) {
    announceNext(addScopeReminder(current, content), true)
    return
  }
  if (stage.value === 'planTopic') {
    const selection = content.replace(/[。！!]+$/u, '')
    const intent = ['训练', '健身', '训练计划', '健身计划', '制定训练计划'].includes(selection) ? 'plan'
      : ['饮食', '营养', '营养计划', '营养目标', '制定营养目标'].includes(selection) ? 'nutrition' : undefined
    if (intent) {
      store(current)
      startTopic(intent)
      return
    }
  }
  if (asksForNewNutritionTarget(content)) {
    openNutritionIntake(content, { nutritionRequest: content }, undefined, undefined, current)
    return
  }
  if (asksForNewTrainingPlan(content)) {
    composerError.value = ''
    announceNext(beginCoachPlan(current, content), 'user')
    return
  }
  if (asksForUnspecifiedPlan(content)) {
    composerError.value = ''
    announceNext(chooseCoachPlanTopic(current, content), 'user')
    return
  }
  prepare(content, 'chat', { message: content }, undefined, current)
}

function takeSuggestion(content: string) {
  if (selectPlanVersion(content)) return
  if (content === '制定营养目标') startTopic('nutrition')
  else prepareQuestion(content)
}

function prepareDraft(intent: CoachIntent) {
  if (intent === 'plan') {
    const fields = planRequestFields(conversation.value)
    const notes = fields?.preferences?.notes
    if (notes && Array.from(notes).length > coachPlanNotesLimit) {
      composerError.value = `本次训练补充合计超过 ${coachPlanNotesLimit.toLocaleString('zh-CN')} 字。可制定新训练计划后整理要保留的要求。`
    } else if (fields) prepare('生成训练草案', 'plan', fields)
    else showGuide(nextPlanStage(conversation.value.preferences))
    return
  }
  if (intent === 'nutrition') {
    const request = conversation.value.nutritionRequest
    openNutritionIntake('生成营养目标', request ? { nutritionRequest: request } : {})
    return
  }
  const workoutId = conversation.value.workout?.id
  if (!workoutId) {
    showGuide('chooseWorkout')
    return
  }
  prepare('生成复盘建议', 'review', { workoutId })
}

function selectPlanVersion(content: string, entry?: CoachMessage, current = conversation.value) {
  if (!entry && current.revision?.part === 'nutrition' && !content.includes('训练')) return false
  const version = requestedPlanVersion(content)
  if (!version) return false
  const editingId = entry?.request?.previousDraftId ?? (current.revision?.part === 'plan' ? current.revision.draftId : undefined)
  const { draft, choices, ambiguous } = findPlanVersion(current.drafts, version, editingId)
  const reply = draft
    ? draftIsCurrent(draft)
      ? `当前已启用「${draftLabel(draft)}」。可以查看这份计划。`
      : `找到了「${draftLabel(draft)}」。请预览训练安排并确认是否启用。`
    : ambiguous ? '有多份训练计划。请在草案中核对日期和训练安排后选择。'
      : choices.length ? '没有找到指定的版本。你可以核对已有的训练草案。'
        : '还没有已生成的训练草案。你可以先制定训练计划。'
  composerError.value = ''
  syncNotice.value = ''
  const next = addPlanVersionReply(current, content, reply, entry?.id)
  if (entry) {
    store(next)
    announcement.value = reply
    void revealMessage(entry.id, true)
  } else announceNext(next, 'user')
  if (draft || choices.length) {
    void nextTick(() => {
      if (currentAccount() && props.visible && !activeSheet.value) {
        showDrafts(composerInput.value ?? null, draft?.id, choices.map(({ id }) => id))
      }
    })
  }
  return true
}

function prepareImportedRevision(base: CoachDraft, text: string, current = conversation.value) {
  if (!base.source || !base.proposal.plan) return
  if (isClearlyOffTopic(text)) {
    announceNext(addScopeReminder(current, text), true)
    return
  }
  prepare(text, 'plan', { sourceTemplate: base.proposal.plan, feedback: text }, base.id, current)
}

function answerPlanClarification(entry: CoachMessage, option: string) {
  const base = entry.revisionDraftId && draftsById.value.get(entry.revisionDraftId)
  if (base) prepareImportedRevision(base, option)
}

function submitComposer() {
  const content = composer.value.trim()
  if (!content || approvalPending.value || sendingId.value || nutritionIntake.value) return
  if (content.length > coachMessageLimit) {
    composerError.value = '请将这条消息缩短到 1,200 字以内。'
    return
  }
  const { code, ambiguous } = identifyPlanShare(content, true)
  if (ambiguous) {
    composerError.value = multiplePlanCodes
    return
  }
  if (code) {
    const adjustment = planEditTextAlongsideCode(content, code)
    const codeOnly = content.normalize('NFKC').toUpperCase() === code
    openPlanImport(composerInput.value ?? null, code, adjustment, adjustment || codeOnly ? composeContext.value : undefined)
    return
  }
  const submitted = writeCoachComposer(conversation.value, '')
  if (asksToImportPlanScreenshot(content)) {
    store(submitted)
    composerError.value = ''
    emit('screenshotImport')
    return
  }
  if (selectPlanVersion(content, undefined, submitted)) return
  const { revision } = conversation.value
  if (revision) {
    const base = draftsById.value.get(revision.draftId)
    const draft = base?.proposal[revision.part]
    if (base?.source && revision.part === 'plan') {
      prepareImportedRevision(base, content, submitted)
    } else if (base && draft) {
      prepare(content, revision.part === 'nutrition' ? 'nutrition' : base.intent, {
        draft, feedback: content, ...(base.workoutId && revision.part === 'plan' ? { workoutId: base.workoutId } : {}),
        ...(revision.part === 'nutrition' && base.nutritionProfile ? { nutritionProfile: base.nutritionProfile } : {}),
      }, base.id, submitted)
    }
  } else if (planNoteMode.value && !isClearlyOffTopic(content)) {
    const next = addCoachPlanNote(submitted, content)
    if (next) announceNext(next, 'user')
    else composerError.value = `本次训练补充最多 ${coachPlanNotesLimit.toLocaleString('zh-CN')} 字。请缩短这条消息。`
  } else if (preferenceMode.value && isPreferenceStage(stage.value)) {
    takePreference(stage.value, content, true)
  } else {
    prepareQuestion(content, submitted)
  }
}

function cancelRevision() {
  composerError.value = ''
  store({ ...conversation.value, revision: undefined })
  void nextTick(() => composerInput.value?.focus())
}

function editRequest(entry: CoachMessage) {
  const request = entry.request
  if (!request || !canEdit(request) || sendingId.value) return
  if ((request.kind === 'nutrition' && !request.input.draft) || isLegacyNutritionRequest(request)) {
    returnToNutritionIntake(entry, request)
    return
  }
  if ((request.kind === 'plan' && !request.input.draft && !request.input.sourceTemplate) || isLegacyPlanRequest(request)) {
    returnToPlanIntake(entry, request)
    return
  }
  const conv = replaceCoachMessage(conversation.value, entry.id, () => [])
  const text = request.input.message ?? request.input.feedback
  if (text !== undefined) {
    const revision = request.previousDraftId
      ? { draftId: request.previousDraftId, part: request.kind === 'nutrition' ? 'nutrition' as const : 'plan' as const }
      : undefined
    const planQuestion = request.kind === 'chat' && isPlanStage(stage.value)
    store(writeCoachComposer({ ...conv, stage: planQuestion ? conv.stage : 'open', revision, askInstead: planQuestion }, text))
    void nextTick(() => composerInput.value?.focus())
  } else {
    const next = request.issue?.reason === 'workout' || request.kind === 'review' ? 'chooseWorkout'
      : request.kind === 'chat' ? request.returnStage : stageFor(request.kind)
    announceNext(advanceCoach(conv, { stage: next }), true)
  }
}

function returnToNutritionIntake(entry: CoachMessage, request: CoachRequest, originalIssue?: AiFailure) {
  const content = request.input.message ?? entry.content
  const fields = request.input.message ? { nutritionRequest: request.input.message } : {}
  openNutritionIntake(content, fields, entry, originalIssue)
}

function returnToPlanIntake(entry: CoachMessage, request: CoachRequest, reconfirm = false) {
  const previous = replaceCoachMessage(conversation.value, entry.id, () => [])
  if (request.kind === 'plan') {
    announceNext(reopenCoachPlan(previous, request, reconfirm), true)
    return
  }
  const text = request.input.message
  const next = text && isUnspecifiedPlanRequest(request) ? chooseCoachPlanTopic(previous, text) : beginCoachPlan(previous, text)
  announceNext(next, true)
}

function cancelUnsentPlan(entry: CoachMessage) {
  const request = entry.request
  if (request?.input.sourceTemplate && request.previousDraftId) {
    const previous = replaceCoachMessage(conversation.value, entry.id, () => [])
    store(writeCoachComposer({ ...previous, revision: { draftId: request.previousDraftId, part: 'plan' } },
      request.input.feedback ?? entry.content))
    void nextTick(() => composerInput.value?.focus())
    return
  }
  const previous = replaceCoachMessage(conversation.value, entry.id, () => [])
  announceNext(advanceCoach(previous, { stage: 'welcome', planIntake: undefined }), true)
}

async function send(entry: CoachMessage) {
  const previous = entry.request
  if (!previous || sendingId.value || !currentAccount()) return
  const planSelection = storedPlanSelection(previous)
  if (planSelection && selectPlanVersion(planSelection, entry)) return
  if (needsNutritionBeforeSending(previous)) {
    if (approvalPending.value || nutritionIntake.value) return
    returnToNutritionIntake(entry, previous)
    return
  }
  if (needsAbilityBeforeSending(previous)) {
    returnToPlanIntake(entry, previous)
    return
  }
  if (!client.state.online || !consent.value) return
  const tier = quotedTier(previous)
  const lookupOnly = lookupOnlyRequest(previous)
  const restart = !lookupOnly && (canRestartAiRequest(previous.issue) || (previous.started && tier !== previous.tier))
  const request = { ...previous, started: true, issue: undefined, tier, id: restart ? newId() : previous.id }
  const current = conversation.value
  const preservePlan = request.kind === 'chat' && isPlanStage(stage.value)
  store(replaceCoachMessage(preservePlan ? current : { ...current, stage: 'open', planIntake: undefined }, entry.id,
    ({ localOnly: _localOnly, ...item }) => [{ ...item, request }]))
  syncNotice.value = ''
  sendingId.value = entry.id
  try {
    await nextTick()
    const pendingScroll = Math.min(window.scrollY, document.documentElement.scrollHeight - window.innerHeight)
    if (!await flush()) return
    const response = await client.runAI<unknown>(request.kind, request.tier, request.input, request.id, {
      userId, messageRecordId: messageRecordId(entry.id), lookupOnly, resetGeneration,
    })
    if (!currentAccount()) return
    const conversationBeforeReply = conversation.value
    if (!conversationBeforeReply.messages.some(({ id, request: current }) => id === entry.id && current?.id === request.id)) return
    let next
    const refining = request.kind === 'plan' && request.input.sourceTemplate
    const clarification = refining ? readCoachReply(response.output) : undefined
    if (request.kind === 'chat' || clarification) {
      const reply = clarification ?? readCoachReply(response.output)
      if (!reply) throw invalidResponse()
      next = addCoachReply(conversationBeforeReply, entry.id, reply.reply, request.tier, response.costCny,
        reply.options, clarification ? request.previousDraftId : undefined)
      if (clarification && request.previousDraftId) next.revision = { draftId: request.previousDraftId, part: 'plan' }
    } else {
      const proposal = readProposal(request.kind, response.output)
      if (!proposal) throw invalidResponse()
      if (proposal.plan && request.previousDraftId && !refining) {
        const previous = parsePlanTemplate(request.input.draft)
        if (previous?.repeatCount) proposal.plan.repeatCount = previous.repeatCount
      }
      const previousDraft = request.previousDraftId ? draftsById.value.get(request.previousDraftId) : undefined
      const draft: CoachDraft = {
        id: request.id, previousDraftId: request.previousDraftId, intent: request.kind,
        proposal, workoutId: request.input.workoutId, nutritionProfile: request.input.nutritionProfile,
        ...(refining ? { source: previousDraft?.source ?? { kind: 'share' }, startDate: previousDraft?.startDate } : {}),
      }
      next = addCoachDraft(conversationBeforeReply, entry.id, request, draft, response.costCny)
      if (refining) next.revision = { draftId: draft.id, part: 'plan' }
    }
    const position = next.messages.findIndex(({ id }) => id === entry.id)
    const answer = next.messages[position + 1]
    animatedId.value = answer.id
    announcement.value = answer.content
    const old = document.getElementById('coach-message-' + entry.id)
    const rect = old?.getBoundingClientRect()
    const nearMessage = rect && rect.bottom > 0 && rect.top < window.innerHeight && window.scrollY >= pendingScroll - 8
    store(next)
    if (nearMessage) void revealMessage(answer.id)
    const saved = await flush()
    if (saved && !lookupOnly && currentAccount()
      && client.get('coach', messageRecordId(answer.id))) emit('replyReady', { accountId: userId, messageId: answer.id })
  } catch (failure) {
    if (!currentAccount()) return
    if (failure instanceof ApiError && failure.code === 'COACH_MESSAGE_CHANGED') {
      syncNotice.value = '这条请求已在其他设备更新。请查看对话中的最新状态。'
      return
    }
    const missingOriginal = lookupOnly && failure instanceof ApiError && failure.code === 'AI_TASK_NOT_FOUND'
    if (missingOriginal || (failure instanceof ApiError && failure.code === 'TRAINING_ABILITY_REQUIRED')) {
      const unchanged = conversation.value.messages.some(({ id, request: current }) => id === entry.id && current?.id === request.id)
      if (unchanged) {
        if (isLegacyNutritionRequest(request)) {
          const originalIssue: AiFailure = previous.issue?.reason === 'offline' ? previous.issue : { reason: 'released' }
          returnToNutritionIntake(entry, request, missingOriginal ? originalIssue : undefined)
        } else {
          returnToPlanIntake(entry, request, !missingOriginal)
        }
        if (missingOriginal) syncNotice.value = '原请求未找到。本次查询未计费。'
      }
      return
    }
    const issue = aiFailure(failure)
    store(replaceCoachMessage(conversation.value, entry.id, (item) => item.request?.id === request.id
      ? [{ ...item, request: { ...request, issue } }] : [item]))
  } finally {
    sendingId.value = ''
  }
}

function showDrafts(trigger: EventTarget | null, id = '', choices: string[] = []) {
  draftTrigger.value = trigger instanceof HTMLElement ? trigger : undefined
  pickedDraftId.value = id
  draftChoices.value = choices.length ? new Set(choices) : undefined
  draftError.value = ''
  draftSheetOpen.value = true
}

async function pickDraft(id: string, trigger?: EventTarget | null) {
  const sheet = draftSheet.value
  if (trigger instanceof HTMLButtonElement && sheet) {
    draftListReturn.value = { button: trigger, top: sheet.contentScrollTop() }
  }
  pickedDraftId.value = id
  draftError.value = ''
  await nextTick()
  if (!draftSheetOpen.value || pickedDraftId.value !== id) return
  const list = id ? undefined : draftListReturn.value
  sheet?.focusContent(list?.top, list?.button)
}

function closeDrafts() {
  if (adopting.value) return
  draftSheetOpen.value = false
  pickedDraftId.value = ''
  draftChoices.value = undefined
  draftListReturn.value = undefined
  editingPlan.value = false
  draftError.value = ''
}

async function reviseDraft(part: 'plan' | 'nutrition') {
  const draft = pickedDraft.value
  if (!draft) return
  closeDrafts()
  store({ ...conversation.value, stage: 'open', revision: { draftId: draft.id, part }, askInstead: false,
    planIntake: undefined, nutritionIntake: undefined, nutritionRequest: undefined })
  await nextTick()
  composerInput.value?.focus()
  void revealEnd()
}

function updateDraft(id: string, updates: Partial<CoachDraft>) {
  return store({
    ...conversation.value,
    drafts: conversation.value.drafts.map((draft) => draft.id === id ? { ...draft, ...updates } : draft),
  })
}

function savePlanDraft(plan: PlanTemplate, startDate: string) {
  const draft = pickedDraft.value
  if (!draft) return
  if (!draft.source) {
    updateDraft(draft.id, { proposal: { ...draft.proposal, plan }, startDate })
    return
  }
  const edited: CoachDraft = {
    id: newId(), previousDraftId: draft.id, intent: 'plan', startDate, source: draft.source,
    proposal: { ...draft.proposal, plan },
  }
  const current = conversation.value
  const next = attachPlanDraft(current, edited, `编辑「${draftLabel(draft)}」`, '已保存草案修改。')
  store({ ...next, revision: current.revision?.draftId === draft.id ? next.revision : current.revision })
  void pickDraft(edited.id)
}

async function saveImportedCopy(name: string, startDate: string, activate: boolean) {
  const draft = pickedDraft.value
  if (!draft?.source || !draft.proposal.plan || adopting.value || !currentAccount()) return
  adopting.value = true
  draftError.value = ''
  try {
    const copyId = coachPlanId(draft.id)
    if (!client.get<Plan>('plan', copyId)) {
      await savePersonalPlan(copyId, { ...draft.proposal.plan, name }, startDate, props.today,
        draft.source.kind === 'share' && activate, { userId, resetGeneration })
    }
    if (!currentAccount()) return
    updateDraft(draft.id, { planSavedAsCopy: true })
    announcement.value = activate && draft.source.kind === 'share' ? '新计划已保存并启用。'
      : '副本已保存，可在「管理计划」查看。'
  } catch {
    draftError.value = '暂时无法保存副本。草案已保留，请重试。'
  } finally {
    adopting.value = false
  }
}

async function adoptDraft(part: 'plan' | 'nutrition') {
  const draft = pickedDraft.value
  if (!draft || adopting.value || !currentAccount()) return
  adopting.value = true
  draftError.value = ''
  try {
    if (part === 'nutrition' && draft.proposal.nutrition) {
      await client.save('profile', profileId, {
        ...client.get<Profile>('profile', profileId)?.data,
        nutritionTarget: draft.proposal.nutrition,
      } satisfies Profile)
      if (!currentAccount()) return
      updateDraft(draft.id, { nutritionAdopted: true })
      announcement.value = '每日营养目标已保存。'
    } else if (part === 'plan' && draft.proposal.plan) {
      const plan = draft.proposal.plan
      if (draft.source) {
        const source = sourcePlan.value
        const update = sourceUpdate.value
        if (!source || !update || !('next' in update)) return
        await client.saveMany([{ kind: 'plan', id: source.id, data: update.next, expected: source.data }], userId, resetGeneration)
        if (!currentAccount()) return
        updateDraft(draft.id, { planAdopted: true })
        announcement.value = source.data.active ? '已更新后续训练。' : '已更新原计划。'
        return
      }
      const current = reviewPlan(draft)
      if (current) {
        if (current.data.appliedCoachTaskId !== draft.id) {
          const position = schedulePosition(current.id, current.data, history.value, props.today)
          const data = applyPlanReview(current.data, position, plan, props.today, draft.id)
          await client.saveMany([{ kind: 'plan', id: current.id, data, expected: current.data }], userId, resetGeneration)
        }
      } else {
        const id = coachPlanId(draft.id)
        if (draftIsCurrent(draft)) return
        const saved = draft.planAdopted ? client.get<Plan>('plan', id)?.data : undefined
        await savePersonalPlan(id, plan, saved?.startDate ?? draft.startDate ?? props.today, props.today, true, { userId, resetGeneration })
      }
      if (!currentAccount()) return
      if (!draft.planAdopted) updateDraft(draft.id, { planAdopted: true })
      announcement.value = current ? '已应用到后续训练。' : '训练计划已保存并启用。'
    }
    await nextTick()
    document.getElementById('coach-drafts-heading')?.focus({ preventScroll: true })
  } catch {
    draftError.value = '暂时无法保存选择。草案已保留，请重试。'
  } finally {
    adopting.value = false
  }
}
</script>

<template>
  <div class="page coach-page" :class="{ 'composer-in-flow': composerInFlow }"
    :data-feedback-activity="sendingId ? 'coach_generating' : 'coach_chat'"
    :style="{ '--coach-composer-height': composerInFlow ? '0px' : composerHeight + 'px',
      '--coach-navigation-height': navigationHeight ? navigationHeight + 'px' : undefined,
      '--coach-topbar-height': topbarHeight ? topbarHeight + 'px' : undefined }">
    <header class="coach-header">
      <h1>AI 教练</h1>
      <div class="coach-tools" role="group" aria-label="教练工具">
        <button type="button" class="button ghost" aria-haspopup="dialog" :aria-expanded="Boolean(planImport)" :disabled="!canImportPlan"
          @click="openPlanImport($event.currentTarget)"><AppIcon name="file-plus" />导入计划</button>
        <button v-if="orderedDrafts.length" type="button" class="button ghost" aria-haspopup="dialog"
          :aria-expanded="draftSheetOpen" @click="showDrafts($event.currentTarget)"><AppIcon name="list" />草案</button>
        <button ref="tierTrigger" type="button" class="button ghost tier-trigger"
          aria-haspopup="dialog" :aria-label="'AI 档位，当前为' + tierLabel(conversation.tier)"
          :aria-expanded="tierSheetOpen" @click="tierSheetOpen = true">
          {{ tierLabel(conversation.tier) }}<span class="tier-arrow" aria-hidden="true"></span>
        </button>
      </div>
    </header>

    <span class="sr-only" role="status" aria-atomic="true">{{ announcement }}</span>

    <ol class="coach-thread" aria-label="对话记录">
      <li v-for="entry in conversation.messages" :id="'coach-message-' + entry.id" :key="entry.id"
        class="coach-message" :class="['message-' + entry.role, { 'message-arrived': animatedId === entry.id,
          'welcome-message': atWelcome && entry.id === 'welcome' }]" tabindex="-1">
        <div v-if="atWelcome && entry.id === 'welcome'" class="coach-welcome">
          <div class="coach-greeting">
            <span class="sr-only">教练：</span>
            <p class="greeting-title">今天想练些什么？</p>
            <p class="greeting-detail">直接提问，或选一个话题。</p>
          </div>
          <div class="coach-welcome-art" aria-hidden="true">
            <div class="coach-engraving"></div>
            <img class="coach-portrait coach-welcome-portrait" :src="coachPortrait" alt="" width="94" height="94" />
          </div>
        </div>
        <img v-else-if="entry.role === 'assistant'" class="coach-portrait coach-avatar" :src="coachPortrait" alt="" width="38" height="38" />
        <div v-if="!atWelcome || entry.id !== 'welcome'" class="message-main">
          <p class="coach-bubble"><span class="sr-only">{{ entry.role === 'assistant' ? '教练：' : '你：' }}</span>{{ entry.content }}</p>
          <div v-if="entry.request" class="request-card">
            <template v-if="needsNutritionBeforeSending(entry.request)">
              <p class="section-subtitle">确认身高和最近体重后可以生成。也可以跳过补充。</p>
              <div class="actions">
                <button type="button" class="button primary" :disabled="Boolean(sendingId || approvalPending || nutritionIntake)"
                  @click="send(entry)">确认营养资料</button>
                <button v-if="!entry.request.started" type="button" class="button ghost" :disabled="Boolean(sendingId || approvalPending || nutritionIntake)"
                  @click="cancelUnsentPlan(entry)">取消请求</button>
              </div>
            </template>
            <template v-else-if="needsAbilityBeforeSending(entry.request)">
              <p class="section-subtitle">{{ isUnspecifiedPlanRequest(entry.request) ? '先选你想制定的计划。' : '生成训练草案前需要先确认当前训练能力。' }}</p>
              <div class="actions">
                <button type="button" class="button primary" :disabled="Boolean(sendingId)"
                  @click="send(entry)">{{ isUnspecifiedPlanRequest(entry.request) ? '选择计划类型' : '填写当前训练能力' }}</button>
                <button v-if="!entry.request.started" type="button" class="button ghost" :disabled="Boolean(sendingId)"
                  @click="cancelUnsentPlan(entry)">取消请求</button>
              </div>
            </template>
            <template v-else>
              <p class="request-tier">{{ storedPlanSelection(entry.request) ? '查看已有草案免费' : tierLabel(quotedTier(entry.request))
                + (lookupOnlyRequest(entry.request) ? ' · 查询原请求' : ' · 按用量计费') }}</p>
              <p v-if="requestAbilitySummary(entry.request)" class="section-subtitle request-ability">
                当前训练能力 · {{ requestAbilitySummary(entry.request) }}
              </p>
              <p v-if="entry.request.input.nutritionProfile" class="section-subtitle request-ability">
                本次身体资料 · {{ nutritionProfileSummary(entry.request.input.nutritionProfile).join(' · ') || '跳过补充，采用参考区间' }}
              </p>
            </template>
            <p v-if="sendingId === entry.id" class="section-subtitle request-wait" role="status">
              <span class="request-wait-portrait" aria-hidden="true">
                <img class="coach-portrait coach-avatar" :src="coachPortrait" alt="" width="38" height="38" />
                <span class="waiting-mark"></span>
              </span>
              <span>{{ entry.request.kind === 'chat' ? '教练正在回复…' : '正在准备草案…' }}</span>
            </p>
            <template v-else-if="!needsAbilityBeforeSending(entry.request) && !needsNutritionBeforeSending(entry.request)">
              <p v-if="entry.request.issue" class="error-text" role="status">
                {{ aiFailureText(entry.request.issue, 'coach') }}
                <span v-if="entry.request.issue.reference" class="request-reference">参考号 {{ entry.request.issue.reference }}</span>
              </p>
              <p v-if="!client.state.online && entry.request.issue?.reason !== 'offline'" class="section-subtitle">当前离线。连接网络后可继续这条请求。</p>
              <CloudAiConsent v-if="!consent && !storedPlanSelection(entry.request)" />
              <div class="actions">
                <button v-if="storedPlanSelection(entry.request) || lookupOnlyRequest(entry.request) || !['input', 'planSize', 'workout'].includes(entry.request.issue?.reason ?? '')"
                  type="button" class="button primary" :disabled="Boolean(sendingId) || (!storedPlanSelection(entry.request) && (!client.state.online || !consent))"
                  @click="send(entry)">{{ requestLabel(entry.request) }}</button>
                <button v-if="canEdit(entry.request)" type="button" class="button ghost" :disabled="Boolean(sendingId)"
                  @click="editRequest(entry)">{{ entry.request.kind === 'nutrition' && !entry.request.input.draft ? '修改身体资料' : '修改' }}</button>
                <button v-if="entry.request.input.sourceTemplate && !entry.request.started" type="button" class="button ghost"
                  :disabled="Boolean(sendingId)" @click="cancelUnsentPlan(entry)">取消请求</button>
                <button v-if="entry.request.issue?.reason === 'quota'" type="button" class="button secondary"
                  @click="emit('wallet')">查看 AI 额度</button>
              </div>
            </template>
          </div>
          <button v-if="entry.draftId && draftsById.has(entry.draftId)" type="button" class="button secondary draft-link"
            aria-haspopup="dialog" @click="showDrafts($event.currentTarget, entry.draftId)">
            {{ draftsById.get(entry.draftId)?.intent === 'review' ? '查看复盘建议' : '查看草案' }} <AppIcon name="arrow-right" />
          </button>
          <div v-if="entry.revisionDraftId && entry.id === conversation.messages.at(-1)?.id && entry.options?.length" class="actions">
            <button v-for="option in entry.options" :key="option" type="button" class="button secondary" :disabled="!canImportPlan"
              @click="answerPlanClarification(entry, option)">{{ option }}</button>
          </div>
          <p v-if="entry.cost !== undefined && entry.tier" class="message-cost">
            {{ tierLabel(entry.tier) }} · 本次费用 {{ currency.format(entry.cost) }}
          </p>
        </div>
      </li>
    </ol>

    <div v-if="!approvalPending && !sendingId && !conversation.revision && !conversation.askInstead" class="coach-options">
      <CoachNutritionForm v-if="nutritionIntake" ref="nutritionFormRef" :baseline="nutritionIntake.baseline" :visible="visible"
        :form="nutritionIntake.form" :profile="profile" :measurements="measurements" :today="today" :busy="savingNutrition"
        :save-error="nutritionSaveError" @change="updateNutritionForm" @confirm="confirmNutrition"
        @measurements="emit('measurements')" @cancel="cancelNutritionIntake" />
      <template v-else-if="stage === 'planTopic'">
        <button type="button" class="button secondary" @click="startTopic('plan')">制定训练计划</button>
        <button type="button" class="button secondary" @click="startTopic('nutrition')">制定营养目标</button>
        <button type="button" class="button ghost" @click="showGuide('welcome')">换个话题</button>
      </template>
      <template v-else-if="isPreferenceStage(stage)">
        <button v-for="option in coachPreferences[stage].options" :key="option" type="button"
          class="button secondary" @click="takePreference(stage as CoachPreferenceStage, option)">{{ option }}</button>
        <button type="button" class="button ghost" @click="askInstead(true)">直接提问</button>
      </template>
      <template v-else-if="stage === 'planReady'">
        <button type="button" class="button primary" @click="prepareDraft('plan')">生成训练草案</button>
        <button type="button" class="button secondary" @click="editTrainingAbility">改训练能力</button>
        <button type="button" class="button secondary" @click="showGuide('availability')">改训练天数</button>
        <button type="button" class="button secondary" @click="showGuide('equipment')">改器械</button>
        <button type="button" class="button ghost" @click="showGuide('planGoal')">改训练目标</button>
        <button type="button" class="button ghost" @click="askInstead(true)">直接提问</button>
        <button type="button" class="button ghost" @click="startTopic('plan')">制定新训练计划</button>
      </template>
      <CoachAbilityForm v-else-if="stage === 'planAbility'" :saved="conversation.trainingAbility"
        :draft="conversation.planIntake?.draft" @change="changeTrainingAbility" @confirm="confirmTrainingAbility"
        @cancel="showGuide('welcome')" />
      <template v-else-if="stage === 'nutritionReady'">
        <button type="button" class="button primary" @click="prepareDraft('nutrition')">确认身体资料</button>
        <button type="button" class="button secondary" @click="showGuide('mealHabits')">改饮食习惯</button>
        <button type="button" class="button ghost" @click="showGuide('nutritionGoal')">改营养目标</button>
      </template>
      <template v-else-if="stage === 'chooseWorkout'">
        <div v-if="history.length" class="workout-choices">
          <button v-for="{ id, data } in history.slice(0, 3)" :key="id" type="button" class="button secondary"
            @click="chooseWorkout(id, data)">{{ workoutLabel(data) }}</button>
          <button v-if="history.length > 3" ref="workoutHistoryTrigger" type="button" class="button ghost more-workouts"
            aria-haspopup="dialog" @click="workoutHistoryOpen = true">更多训练记录</button>
        </div>
        <p v-else class="section-subtitle">记录完成的训练组次后，就可以在这里选择一次复盘。</p>
        <button type="button" class="button ghost" @click="showGuide('welcome')">换个话题</button>
      </template>
      <template v-else-if="stage === 'reviewReady'">
        <button type="button" class="button primary" @click="prepareDraft('review')">生成复盘建议</button>
        <button type="button" class="button secondary" @click="showGuide('chooseWorkout')">换一次训练</button>
      </template>
      <template v-else-if="suggestions.length">
        <button v-for="option in suggestions" :key="option" type="button" class="button secondary"
          @click="takeSuggestion(option)">{{ option }}</button>
        <button type="button" class="button ghost" @click="showGuide('welcome')">换个话题</button>
      </template>
      <template v-else>
        <div class="coach-intents" role="group" aria-label="选择话题">
          <button v-for="topic in homeTopics" :key="topic.id" type="button" class="button ghost coach-intent"
            :aria-label="topic.label" :aria-describedby="'coach-intent-' + topic.id" @click="startTopic(topic.id)">
            <span class="intent-icon"><AppIcon :name="topic.icon" /></span>
            <span class="intent-copy"><strong>{{ topic.label }}</strong><small :id="'coach-intent-' + topic.id">{{ topic.detail }}</small></span>
            <AppIcon class="intent-arrow" name="chevron-right" />
          </button>
        </div>
      </template>
    </div>

    <div v-if="showClipboardSuggestion" class="plan-code-suggestion">
      <button type="button" class="button secondary" aria-label="识别到训练分享码" aria-haspopup="dialog"
        @click="openPlanImport($event.currentTarget, detectedCode)">
        <AppIcon name="file-plus" /><span>识别到分享码</span>
      </button>
      <button type="button" class="button ghost suggestion-dismiss" aria-label="忽略本次识别" @click="dismissDetectedCode">
        <AppIcon name="close" />
      </button>
    </div>
    <form v-show="!showAbilityForm && !nutritionIntake" ref="composerBox" class="coach-composer" @submit.prevent="submitComposer">
      <div class="composer-caption">
        <label for="coach-composer">{{ composerLabel }}</label>
        <button v-if="conversation.revision" type="button" class="button ghost composer-cancel"
          @click="cancelRevision">退出调整</button>
        <button v-else-if="conversation.askInstead" type="button" class="button ghost composer-cancel"
          @click="askInstead(false)">{{ stage === 'planReady' || stage === 'planNotes' ? '继续补充训练要求' : '继续填写条件' }}</button>
      </div>
      <div class="composer-controls">
        <div class="composer-field" :data-value="composer">
          <textarea id="coach-composer" ref="composerInput" v-model="composer" rows="1" :maxlength="coachMessageLimit"
            :disabled="Boolean(approvalPending) || Boolean(sendingId)" :placeholder="composerPlaceholder"
            aria-describedby="coach-composer-hint" :aria-invalid="Boolean(composerError) || undefined"
            @input="composerError = ''"
            @paste="pasteIntoComposer"
            @keydown.ctrl.enter.prevent="!$event.isComposing && submitComposer()"
            @keydown.meta.enter.prevent="!$event.isComposing && submitComposer()"></textarea>
        </div>
        <button type="submit" class="button primary composer-send"
          :disabled="!composer.trim() || Boolean(approvalPending) || Boolean(sendingId)">
          {{ preferenceMode ? '记录' : '发送' }}
        </button>
      </div>
      <p id="coach-composer-hint" class="composer-hint">
        {{ stage === 'planTopic' && !approvalPending ? '选择计划类型免费。'
          : planNoteMode && !approvalPending ? '免费记入本次计划，生成草案时一起处理。'
            : preferenceMode ? '选择或填写条件免费。' : tierLabel(conversation.tier) + ' · 提问和生成按用量计费' }}
      </p>
      <p v-if="composerError" class="error-text" role="alert">{{ composerError }}</p>
      <p v-if="syncNotice" class="section-subtitle" role="status">{{ syncNotice }}</p>
      <p v-if="cacheError" class="error-text" role="alert">这次改动暂时只留在页面上。请保持应用开启后重试。</p>
    </form>
    <p v-if="(showAbilityForm || nutritionIntake) && syncNotice" class="section-subtitle" role="status">{{ syncNotice }}</p>
    <p v-if="(showAbilityForm || nutritionIntake) && cacheError" class="error-text" role="alert">这次改动暂时只留在页面上。请保持应用开启后重试。</p>

    <BottomSheet :open="tierSheetOpen" title="AI 档位" heading-id="coach-tier-heading"
      :return-focus="tierTrigger" @close="tierSheetOpen = false">
      <p class="section-subtitle">填写训练天数和器械等条件免费。提问和生成建议按实际用量计费。</p>
      <button type="button" class="button secondary tier-choice" :aria-pressed="conversation.tier === 'basic'" @click="setTier('basic')">
        <span><strong>基础档</strong><small>先用本月赠额，赠额不足时使用充值余额</small></span>
        <span v-if="conversation.tier === 'basic'" class="tier-check" aria-hidden="true"><AppIcon name="check" /></span>
      </button>
      <button type="button" class="button secondary tier-choice" :aria-pressed="conversation.tier === 'premium'" @click="setTier('premium')">
        <span><strong>高级档</strong><small>使用充值余额</small></span>
        <span v-if="conversation.tier === 'premium'" class="tier-check" aria-hidden="true"><AppIcon name="check" /></span>
      </button>
      <button type="button" class="button ghost" @click="tierSheetOpen = false; emit('wallet')">查看 AI 额度</button>
    </BottomSheet>

    <BottomSheet :open="workoutHistoryOpen && stage === 'chooseWorkout'" title="更多训练记录" heading-id="coach-workout-history"
      :return-focus="workoutHistoryTrigger" @close="workoutHistoryOpen = false">
      <div v-if="workoutHistoryOpen" class="workout-choices">
        <button v-for="{ id, data } in history.slice(3)" :key="id" type="button" class="button secondary"
          @click="chooseWorkout(id, data)">{{ workoutLabel(data) }}</button>
      </div>
    </BottomSheet>

    <CoachPlanImport :open="visible && Boolean(planImport)" :today="today" :trigger="planImport?.trigger" :initial-code="planImport?.code"
      :detection-supported="clipboardSupported" :detection-enabled="detectClipboard" :paste="pastePlanCode"
      @choose="importIntoConversation" @disable-detection="setClipboardDetection(false)" @close="planImport = undefined" />

    <BottomSheet ref="draftSheet" :open="visible && draftSheetOpen" :fill-height="fillDraftPreview"
      :title="pickedDraft ? intentLabel(pickedDraft.intent) : draftChoices ? '选择训练草案' : '草案'"
      heading-id="coach-drafts-heading" :return-focus="draftTrigger" @close="closeDrafts">
      <template v-if="draftSheetOpen">
        <template v-if="pickedDraft">
          <button v-if="!editingPlan" class="button ghost all-drafts"
            type="button" :disabled="adopting" @click="pickDraft('')">{{ draftChoices ? '返回选择' : '所有草案' }}</button>
          <CoachDraftPanel :key="pickedDraft.id" :draft="pickedDraft" :today="today" :review-plan-name="reviewPlan(pickedDraft)?.data.name"
            :plan-active="draftIsCurrent(pickedDraft)"
            :previous-plan="pickedDraft.previousDraftId ? draftsById.get(pickedDraft.previousDraftId)?.proposal.plan : undefined"
            :source-active="sourcePlan?.data.active" :can-apply-source="Boolean(sourceUpdate && 'next' in sourceUpdate)"
            :apply-blocked="sourceUpdate && 'blocked' in sourceUpdate ? sourceUpdate.blocked : undefined"
            :busy="adopting" :error="draftError" @editing="editingPlan = $event" @save-plan="savePlanDraft"
            @adopt-plan="adoptDraft('plan')" @adopt-nutrition="adoptDraft('nutrition')" @revise="reviseDraft"
            @save-copy="saveImportedCopy" />
          <p v-if="cacheError" class="error-text" role="status">这份草案的改动暂时只留在页面上。请保持应用开启后重试。</p>
        </template>
        <ul v-if="!pickedDraft || draftListReturn" v-show="!pickedDraft" class="draft-list">
          <li v-for="draft in visibleDrafts" :key="draft.id">
            <button class="button secondary draft-item" type="button" @click="pickDraft(draft.id, $event.currentTarget)">
              <span><strong>{{ draftLabel(draft) }}</strong>
                <small>{{ draftChoices ? draftChoiceDetails(draft) : intentLabel(draft.intent) }}</small></span>
              <AppIcon name="arrow-right" />
            </button>
          </li>
        </ul>
      </template>
    </BottomSheet>
  </div>
</template>

<style scoped>
.coach-page {
  --coach-avatar-size: 38px;
  --composer-bottom: max(var(--safe-bottom),
    calc(var(--coach-navigation-height, var(--navigation-clearance)) - var(--navigation-viewport-offset, 0px)));
  --coach-outside-gap: calc(var(--space-12) + var(--space-16));
  display: flex;
  flex-direction: column;
  gap: var(--space-12);
  min-inline-size: 0;
  min-block-size: max(0px, calc(100vh - var(--coach-topbar-height, 56px) - var(--composer-bottom) - var(--coach-outside-gap)));
  min-block-size: max(0px, calc(100dvh - var(--coach-topbar-height, 56px) - var(--composer-bottom) - var(--coach-outside-gap)));
  overflow-wrap: anywhere;
}
:global(html[data-soft-keyboard]) .coach-page { --composer-bottom: var(--navigation-clearance); }
.coach-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0 var(--space-8);
}
.coach-header h1 { font-size: clamp(1.6rem, calc(1.1rem + 2.4vw), 2.5rem); }
.coach-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-4);
  min-inline-size: 0;
  margin-inline-start: auto;
}
.coach-tools .button { gap: var(--space-4); padding-inline: var(--space-8); font-weight: 650; }
.composer-in-flow .coach-tools .button { padding-inline: .3125rem; }
.coach-tools .app-icon { inline-size: 1rem; block-size: 1rem; flex: none; }
.coach-tools .tier-trigger { background: var(--teal-soft); }
.coach-tools .tier-trigger:active { background: var(--teal-pressed); }
.coach-welcome {
  --welcome-padding: clamp(.875rem, 4.1vw, 1.5rem);
  --welcome-padding-block: var(--welcome-padding);
  isolation: isolate;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-8);
  inline-size: 100%;
  min-block-size: 8.5rem;
  overflow: hidden;
  padding: var(--welcome-padding-block) var(--welcome-padding);
  border-radius: var(--radius);
  background: radial-gradient(ellipse at 98% 100%, var(--teal-pressed), transparent 80%), var(--teal-soft);
}
.coach-greeting { display: grid; flex: 1 1 10rem; gap: var(--space-8); min-inline-size: 0; max-inline-size: 16em; }
.composer-in-flow .coach-welcome { --welcome-padding-block: var(--space-8); min-block-size: 0; }
.greeting-title {
  font-size: clamp(1.35rem, calc(1.08rem + 1.6vw), 2rem);
  font-weight: 800;
  letter-spacing: -.04em;
  line-height: 1.22;
  text-wrap: balance;
}
.greeting-detail { max-inline-size: 15em; color: var(--muted); font-size: .875rem; text-wrap: pretty; }
.coach-welcome-art {
  position: relative;
  display: grid;
  flex: 0 1 clamp(76px, 24vw, 136px);
  align-self: stretch;
  place-items: center;
  min-inline-size: 0;
  margin-inline-start: auto;
}
.coach-welcome-portrait {
  inline-size: min(100%, clamp(60px, 18vw, 94px));
  block-size: auto;
  aspect-ratio: 1;
  border: 2px solid var(--white);
}
.coach-engraving {
  position: absolute;
  z-index: -1;
  inset-block-end: calc(-1 * var(--welcome-padding-block));
  inset-inline: 0 calc(-1 * var(--welcome-padding));
  block-size: min(100%, 7rem);
}
.coach-engraving::before, .coach-engraving::after {
  position: absolute;
  content: "";
}
.coach-engraving::before {
  inset: 13% 0 0 11%;
  background: var(--teal);
  opacity: .21;
  clip-path: polygon(0 100%, 19% 77%, 27% 69%, 36% 50%, 44% 47%, 53% 31%, 59% 34%, 67% 45%, 76% 51%, 88% 73%, 100% 78%, 100% 100%);
}
.coach-engraving::after {
  inset: 35% 0 0 0;
  background: var(--teal);
  opacity: .37;
  clip-path: polygon(0 100%, 16% 77%, 22% 74%, 34% 57%, 38% 49%, 45% 52%, 53% 66%, 61% 68%, 69% 78%, 81% 67%, 89% 59%, 100% 64%, 100% 100%);
}
.plan-code-suggestion { display: flex; align-items: center; justify-content: space-between; gap: var(--space-8); }
.plan-code-suggestion > .button:first-child { padding-inline: var(--space-8); background: var(--teal-soft); color: var(--teal); }
.plan-code-suggestion > .button:first-child span { text-wrap: balance; }
.plan-code-suggestion .suggestion-dismiss { flex: none; }
.tier-arrow {
  inline-size: .45rem;
  block-size: .45rem;
  margin-block-start: -.25rem;
  border: solid currentColor;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.coach-thread {
  display: grid;
  gap: var(--space-16);
  margin: 0;
  padding: 0;
  list-style: none;
  min-inline-size: 0;
}
.coach-message {
  display: flex;
  align-items: start;
  min-inline-size: 0;
  gap: var(--space-8);
}
.coach-portrait {
  display: block;
  border-radius: 50%;
  background: var(--teal-soft);
  object-fit: cover;
}
.coach-avatar {
  flex: none;
  inline-size: var(--coach-avatar-size);
  block-size: var(--coach-avatar-size);
  border: 1px solid var(--line);
}
.message-user { justify-content: flex-end; }
.message-main { display: grid; justify-items: start; gap: var(--space-8); min-inline-size: 0; max-inline-size: 34rem; }
.message-user .message-main { justify-items: end; max-inline-size: min(89%, 31rem); }
.coach-bubble {
  min-inline-size: 0;
  max-inline-size: 100%;
  padding: var(--space-12) var(--space-16);
  border-radius: .375rem var(--radius) var(--radius) var(--radius);
  background: var(--white);
  font-size: 1rem;
  line-height: 1.6;
  white-space: pre-wrap;
}
.message-user .coach-bubble {
  border-radius: var(--radius) .375rem var(--radius) var(--radius);
  background: var(--teal-soft);
}
.coach-message:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: .5rem; }
.message-cost, .request-tier, .composer-hint { color: var(--muted); font-size: .8125rem; font-variant-numeric: tabular-nums; }
.request-card {
  display: grid;
  gap: var(--space-8);
  min-inline-size: 0;
  max-inline-size: 28rem;
  padding: var(--space-12);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--white);
}
.request-reference { display: block; font-variant-numeric: tabular-nums; }
.request-ability { white-space: pre-wrap; }
.request-wait { display: flex; align-items: center; gap: var(--space-8); }
.request-wait-portrait { position: relative; flex: none; }
.waiting-mark {
  position: absolute;
  inset-block-end: 1px;
  inset-inline-end: 1px;
  inline-size: 9px;
  block-size: 9px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--white);
}
.draft-link { text-align: start; }
.draft-link .app-icon { inline-size: 1rem; block-size: 1rem; }
.coach-options {
  display: flex;
  flex-wrap: wrap;
  align-items: start;
  gap: var(--space-8);
  padding-inline-start: calc(var(--coach-avatar-size) + var(--space-8));
}
.coach-options:has(.coach-intents) { padding-inline-start: 0; }
.coach-intents { display: grid; inline-size: 100%; }
.coach-intents .coach-intent {
  justify-content: start;
  gap: var(--space-12);
  padding: var(--space-8) var(--space-4);
  border: 0;
  border-radius: .6rem;
  color: var(--ink);
}
.coach-intent:enabled:hover { background: var(--white); }
.coach-intent:focus-visible { position: relative; z-index: 1; }
.intent-icon {
  display: grid;
  flex: none;
  place-items: center;
  inline-size: 2.25rem;
  block-size: 2.25rem;
  border-radius: .625rem;
  background: var(--teal-soft);
  color: var(--teal);
}
.intent-icon .app-icon { inline-size: 1.125rem; block-size: 1.125rem; }
.intent-copy { display: grid; flex: 1 1 auto; gap: .125rem; min-inline-size: 0; }
.intent-copy strong { font-size: .9375rem; font-weight: 750; }
.intent-copy small { color: var(--muted); font-size: .8125rem; font-weight: 500; line-height: 1.4; }
.coach-intent .intent-arrow { flex: none; inline-size: 1rem; block-size: 1rem; color: var(--teal); }

.coach-options .button { max-inline-size: 100%; text-align: start; }
.workout-choices { display: grid; gap: var(--space-8); }
.workout-choices .button { justify-content: start; }
.more-workouts { justify-self: start; }
.coach-composer {
  position: sticky;
  z-index: 2;
  inset-block-end: var(--composer-bottom);
  display: grid;
  gap: var(--space-4);
  min-inline-size: 0;
  margin-block-start: auto;
  padding-block: var(--space-8);
  border-block-start: 1px solid var(--line);
  background: var(--page);
}
.composer-in-flow .coach-composer { position: static; }
.composer-caption { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 var(--space-4); }
.composer-caption label { color: var(--ink); font-size: .875rem; font-weight: 750; }
.composer-cancel { padding-inline: var(--space-8); }
.composer-controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  gap: var(--space-4);
  padding: .25rem;
  border: 1px solid var(--line-strong);
  border-radius: .875rem;
  background: var(--white);
}
.composer-controls:focus-within { border-color: var(--teal); }
.composer-field { display: grid; min-inline-size: 0; }
.composer-field textarea, .composer-field::after {
  grid-area: 1 / 1;
  min-inline-size: 0;
  inline-size: 100%;
  min-block-size: var(--touch-target);
  max-block-size: 7rem;
  max-block-size: min(7rem, max(var(--touch-target), 20dvh), max(var(--touch-target), calc(100dvh - var(--composer-bottom) - 10rem)));
  padding: var(--space-12) .55rem;
  resize: none;
  border: 0;
  border-radius: .625rem;
  color: var(--ink);
  background: var(--white);
  font-size: 1rem;
  line-height: 1.45;
}
.composer-field::after {
  visibility: hidden;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  content: attr(data-value) " ";
}
@supports (field-sizing: content) {
  .composer-field textarea { field-sizing: content; }
  .composer-field::after { content: none; }
}
.composer-send { min-inline-size: var(--touch-target); padding-inline: var(--space-12); }
.composer-send:disabled { background: var(--surface-tint); color: var(--muted); opacity: 1; }
.coach-message, .coach-thread :deep(button), .coach-options :is(button, summary) {
  scroll-margin-block-end: calc(var(--coach-composer-height) + var(--space-8));
}
@media (orientation: landscape) and (max-height: 29rem) {
  .coach-page { --coach-outside-gap: var(--space-24); }
}
.tier-choice, .draft-item { justify-content: space-between; gap: var(--space-8); text-align: start; }
.tier-choice[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.tier-choice small, .draft-item small { display: block; color: var(--muted); font-size: .875rem; font-weight: 400; }
.tier-check { flex: none; color: var(--accent); }
.draft-list { list-style: none; display: grid; gap: var(--space-8); margin: 0; padding: 0; }
.draft-item { inline-size: 100%; overflow-wrap: anywhere; }
.all-drafts { justify-self: start; }
@media (max-width: 25rem) { .coach-options { padding-inline-start: 0; } }
@media (prefers-reduced-motion: no-preference) {
  .message-arrived { animation: coach-arrival 160ms ease-out both; }
  .waiting-mark { animation: coach-waiting 1.2s ease-in-out infinite alternate; }
}
@keyframes coach-arrival {
  from { opacity: 0; transform: translateY(.25rem); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes coach-waiting { to { opacity: .35; } }
</style>
