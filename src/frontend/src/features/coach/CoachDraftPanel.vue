<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import PlanEditor from '../plans/PlanEditor.vue'
import TemplatePreview from '../plans/TemplatePreview.vue'
import { displayDate } from '../records/localDate'
import type { PlanTemplate } from '../records/types'
import type { CoachDraft } from './coachConversation'
import { importedPlanChanges } from './coachPlanImport'
import CoachNutritionDraft from './CoachNutritionDraft.vue'

const props = defineProps<{
  draft: CoachDraft
  today: string
  reviewPlanName?: string
  planActive: boolean
  sourceActive?: boolean
  canApplySource?: boolean
  applyBlocked?: string
  previousPlan?: PlanTemplate
  busy: boolean
  error: string
}>()
const emit = defineEmits<{
  editing: [value: boolean]
  savePlan: [plan: PlanTemplate, startDate: string]
  adoptPlan: []
  adoptNutrition: []
  revise: [part: 'plan' | 'nutrition']
  saveCopy: [name: string, startDate: string, activate: boolean]
}>()

const editing = ref(false)
const copying = ref(false)
const copyName = ref('')
const copyDate = ref('')
const copyActive = ref(false)
const copyNameField = ref<HTMLInputElement>()
const editHeading = ref<HTMLElement>()
const editButton = ref<HTMLButtonElement>()
const evidenceTrigger = ref<HTMLButtonElement>()
const evidenceOpen = ref(false)
const evidenceHeadingId = useId()
const proposal = computed(() => props.draft.proposal)
const applyingReview = computed(() => props.draft.intent === 'review' && Boolean(props.reviewPlanName))
const canEnablePlan = computed(() => props.draft.intent === 'plan' ? !props.planActive : !props.draft.planAdopted)
const personalSource = computed(() => props.draft.source?.kind === 'personal')
const changes = computed(() => props.draft.source && props.previousPlan && proposal.value.plan
  ? importedPlanChanges(props.previousPlan, proposal.value.plan) : [])

async function openCopy() {
  const name = proposal.value.plan?.name ?? ''
  copyName.value = personalSource.value ? [...name].slice(0, 293).join('') + '（调整版）' : name
  copyDate.value = personalSource.value ? props.today : props.draft.startDate ?? props.today
  copyActive.value = false
  copying.value = true
  emit('editing', true)
  await nextTick()
  copyNameField.value?.focus()
}

async function closeCopy() {
  copying.value = false
  emit('editing', false)
  await nextTick()
  editButton.value?.focus()
}

watch(() => props.draft.planSavedAsCopy, (saved) => {
  if (saved && copying.value) void closeCopy()
})

function saveCopy() {
  if (copyName.value.trim() && copyDate.value) emit('saveCopy', copyName.value.trim(), copyDate.value, copyActive.value)
}

async function editPlan() {
  editing.value = true
  emit('editing', true)
  await nextTick()
  editHeading.value?.focus()
}

async function stopEditing() {
  editing.value = false
  emit('editing', false)
  await nextTick()
  editButton.value?.focus()
}

async function savePlan(plan: PlanTemplate, startDate: string) {
  emit('savePlan', plan, startDate)
  await stopEditing()
}
</script>

<template>
  <div class="draft-panel" :data-feedback-activity="proposal.plan ? 'training_draft' : 'nutrition_draft'">
    <section v-if="proposal.plan" class="stack" aria-label="训练方案">
      <div class="section-head">
        <h3>{{ proposal.plan.name }}</h3>
        <p v-if="planActive || draft.planAdopted || draft.planSavedAsCopy" class="success-text">
          {{ planActive ? '已启用' : draft.planSavedAsCopy ? '已另存' : '已采纳' }}
        </p>
      </div>
      <p v-if="proposal.rationale" class="draft-copy">{{ proposal.rationale }}</p>
      <div v-if="changes.length && !editing && !copying" class="draft-change-summary">
        <h4>本次调整</h4>
        <ul><li v-for="change in changes.slice(0, 6)" :key="change">{{ change }}</li></ul>
        <small v-if="changes.length > 6">其余 {{ changes.length - 6 }} 项可在完整训练安排中查看。</small>
      </div>
      <button v-if="proposal.evidence.length" ref="evidenceTrigger" type="button" class="button ghost evidence-trigger"
        aria-haspopup="dialog" @click="evidenceOpen = true">建议依据</button>
      <BottomSheet :open="evidenceOpen" title="建议依据" :heading-id="evidenceHeadingId" :return-focus="evidenceTrigger"
        @close="evidenceOpen = false">
        <ul v-if="evidenceOpen" class="evidence-list" data-feedback-activity="training_draft">
          <li v-for="(entry, index) in proposal.evidence" :key="index">{{ entry }}</li>
        </ul>
      </BottomSheet>
      <template v-if="editing">
        <h3 ref="editHeading" tabindex="-1">修改日期和训练安排</h3>
        <PlanEditor :template="proposal.plan" :start-date="draft.startDate ?? today" :lock-start-date="applyingReview || personalSource"
          :busy="busy" submit-label="保存草案修改" @save="savePlan" @cancel="stopEditing" />
      </template>
      <form v-else-if="copying && !draft.planSavedAsCopy" class="stack draft-copy-form" aria-label="另存为计划" @submit.prevent="saveCopy">
        <label class="field">计划名称
          <input ref="copyNameField" v-model="copyName" type="text" maxlength="300" required :disabled="busy" />
        </label>
        <label class="field">开始日期
          <input v-model="copyDate" type="date" required :disabled="busy" />
        </label>
        <p v-if="personalSource" class="section-subtitle">副本以暂停状态保存。你可以在「管理计划」选择何时切换。</p>
        <label v-else class="draft-copy-option"><input v-model="copyActive" type="checkbox" :disabled="busy" /> 保存后启用计划</label>
        <div class="actions">
          <button class="button primary" type="submit" :disabled="busy || !copyName.trim() || !copyDate">保存副本</button>
          <button class="button ghost" type="button" :disabled="busy" @click="closeCopy">取消</button>
        </div>
      </form>
      <template v-else-if="draft.source">
        <div class="actions draft-source-actions">
          <button v-if="canApplySource" class="button primary" type="button" :disabled="busy" @click="emit('adoptPlan')">
            {{ sourceActive ? '应用到后续训练' : '保存到原计划' }}
          </button>
          <button v-if="!draft.planSavedAsCopy && (!personalSource || applyBlocked || canApplySource)"
            class="button secondary" type="button" :disabled="busy" @click="openCopy">另存为计划</button>
          <button ref="editButton" class="button secondary" type="button" :disabled="busy" @click="editPlan">修改草案</button>
          <button class="button ghost" type="button" :disabled="busy" @click="emit('revise', 'plan')">请教练调整训练</button>
        </div>
        <p v-if="applyBlocked" class="section-subtitle" role="status">{{ applyBlocked }}</p>
        <p v-else-if="canApplySource" class="section-subtitle">应用后保留训练日期、轮次进度和已记录的实练。</p>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <TemplatePreview :template="proposal.plan" :show-name="false" />
      </template>
      <template v-else>
        <TemplatePreview :template="proposal.plan" :show-name="false" />
        <p v-if="canEnablePlan" class="section-subtitle">
          {{ applyingReview ? '采纳后，建议会用于「' + reviewPlanName + '」的后续训练。'
            : draft.planAdopted ? '启用后，预览中的计划会加入训练安排。'
              : '计划开始于 ' + displayDate(draft.startDate ?? today) + '，采纳后将启用此计划。' }}
        </p>
        <div class="actions">
          <button v-if="canEnablePlan" class="button primary" type="button" :disabled="busy" @click="emit('adoptPlan')">
            {{ applyingReview ? '应用到后续训练' : draft.planAdopted ? '启用计划' : '采纳并启用' }}
          </button>
          <button v-if="!draft.planAdopted" ref="editButton" class="button secondary" type="button" :disabled="busy" @click="editPlan">
            修改草案
          </button>
          <button class="button ghost" type="button" :disabled="busy" @click="emit('revise', 'plan')">请教练调整训练</button>
        </div>
      </template>
    </section>
    <section v-if="proposal.nutrition" class="stack" aria-label="每日营养目标">
      <div class="section-head">
        <h3>每日营养目标</h3>
        <p v-if="draft.nutritionAdopted" class="success-text">已采纳</p>
      </div>
      <CoachNutritionDraft :target="proposal.nutrition" :profile="draft.nutritionProfile" />
      <div class="actions">
        <button v-if="!draft.nutritionAdopted" class="button primary" type="button" :disabled="busy" @click="emit('adoptNutrition')">
          设为每日营养目标
        </button>
        <button class="button ghost" type="button" :disabled="busy" @click="emit('revise', 'nutrition')">请教练调整营养</button>
      </div>
    </section>
    <p v-if="error && (!draft.source || copying || editing)" class="error-text" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.draft-panel { display: grid; gap: var(--space-24); min-width: 0; overflow-wrap: anywhere; }
.draft-panel .section-head { flex-wrap: wrap; }
.draft-copy { white-space: pre-wrap; }
.evidence-trigger { justify-self: start; }
.evidence-list { display: grid; gap: var(--space-8); margin: 0; padding-inline-start: var(--space-24); overflow-wrap: anywhere; }
.draft-copy-form { padding: var(--space-12); border-radius: var(--radius); background: var(--surface-tint); }
.draft-copy-option { display: flex; align-items: center; gap: var(--space-8); }
.draft-change-summary { display: grid; gap: var(--space-8); border-radius: var(--radius); background: var(--surface-tint); padding: var(--space-12); }
.draft-change-summary h4 { margin: 0; font-size: .9rem; }
.draft-change-summary ul { margin: 0; padding-inline-start: 1.1rem; }
.draft-change-summary li, .draft-change-summary small { font-size: .85rem; }
</style>
