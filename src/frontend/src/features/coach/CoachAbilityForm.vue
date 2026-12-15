<script setup lang="ts">
import { nextTick, ref } from 'vue'
import {
  readTrainingAbility, reassessmentLabel, recentPerformanceLimit, trainingAbilityLevels,
  type TrainingAbility, type TrainingAbilityDraft, type TrainingAbilityLevel,
} from './trainingAbility'

const props = defineProps<{ saved?: TrainingAbility; draft?: TrainingAbilityDraft }>()
const emit = defineEmits<{
  change: [draft: TrainingAbilityDraft | undefined]
  confirm: [ability: TrainingAbility]
  cancel: []
}>()
const choices = ref<HTMLDivElement>()
const confirmButton = ref<HTMLButtonElement>()
const performanceInput = ref<HTMLTextAreaElement>()
const error = ref('')

function choose(level: TrainingAbilityLevel) {
  if (props.draft?.level === level) return
  error.value = ''
  emit('change', { level })
}

function updatePerformance(event: Event) {
  error.value = ''
  emit('change', { ...props.draft, recentPerformance: (event.target as HTMLTextAreaElement).value })
}

function updateReassessment(event: Event) {
  error.value = ''
  emit('change', { ...props.draft, needsReassessment: (event.target as HTMLInputElement).checked || undefined })
}

async function edit() {
  emit('change', { ...props.saved })
  await nextTick()
  choices.value?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
}

async function stopEditing() {
  error.value = ''
  emit('change', undefined)
  await nextTick()
  confirmButton.value?.focus()
}

function confirm() {
  const value = props.draft ?? props.saved
  if (!value?.level) return
  const { level, needsReassessment, recentPerformance } = value
  const ability = readTrainingAbility(!props.draft ? value
    : needsReassessment ? { level, needsReassessment: true }
      : { level, recentPerformance: level === 'beginner' ? undefined : recentPerformance })
  if (!ability) {
    if (Array.from(recentPerformance?.trim() ?? '').length > recentPerformanceLimit) {
      error.value = '请缩短近期训练表现后重试。'
    } else {
      error.value = level === 'returning' ? '请描述一个你能完成的动作，或勾选先重新评估。' : '请写一个熟悉动作最近的完成情况。'
    }
    performanceInput.value?.focus()
    return
  }
  emit('confirm', ability)
}
</script>

<template>
  <form class="ability-form" aria-labelledby="coach-ability-heading" @submit.prevent="confirm">
    <h2 id="coach-ability-heading">当前训练能力</h2>
    <template v-if="saved && !draft">
      <p>这次计划还适合按上次确认的情况安排吗？</p>
      <div class="saved-ability">
        <strong>{{ trainingAbilityLevels[saved.level] }}</strong>
        <p v-if="saved.recentPerformance || saved.needsReassessment" class="training-performance">
          {{ saved.needsReassessment ? reassessmentLabel : saved.recentPerformance }}
        </p>
      </div>
    </template>
    <template v-else>
      <p id="coach-ability-choices">你近期的训练情况更接近哪一项？</p>
      <div ref="choices" class="actions" role="group" aria-labelledby="coach-ability-choices">
        <button v-for="(label, level) in trainingAbilityLevels" :key="level" type="button" class="button secondary"
          :aria-pressed="draft?.level === level" @click="choose(level)">{{ label }}</button>
      </div>
      <div v-if="draft?.level && draft.level !== 'beginner' && !draft.needsReassessment" class="ability-answer">
        <label for="coach-ability-performance">近期训练表现</label>
        <p v-if="draft.level === 'returning'" id="coach-ability-example" class="section-subtitle">
          可以说说停练多久、恢复后能完成的动作和难度。也可以写记得的工作组、重量、次数或组间休息。
        </p>
        <p v-else id="coach-ability-example" class="section-subtitle">
          写一个熟悉动作最近的完成情况，例如卧推 40 公斤，每组 8 次，做 3 组，组间休息 90 秒。徒手动作也可以写难度或辅助方式。
        </p>
        <textarea id="coach-ability-performance" ref="performanceInput" rows="3" :maxlength="recentPerformanceLimit"
          :value="draft.recentPerformance ?? ''" :aria-invalid="Boolean(error) || undefined"
          :aria-describedby="error ? 'coach-ability-example coach-ability-error' : 'coach-ability-example'"
          @input="updatePerformance"></textarea>
        <p v-if="error" id="coach-ability-error" class="error-text" role="alert">{{ error }}</p>
      </div>
      <label v-if="draft?.level === 'returning'" class="reassessment-choice">
        <input type="checkbox" :checked="draft.needsReassessment" @change="updateReassessment" />
        <span>{{ reassessmentLabel }}</span>
      </label>
    </template>
    <p class="section-subtitle">确认后会保存到你的账号。填写和确认免费。</p>
    <div class="actions">
      <button ref="confirmButton" type="submit" class="button primary" :disabled="!draft?.level && (!saved || Boolean(draft))">
        确认当前训练能力
      </button>
      <button v-if="saved && !draft" type="button" class="button secondary" @click="edit">更新训练能力</button>
      <button v-if="saved && draft" type="button" class="button secondary" @click="stopEditing">返回上次确认</button>
      <button type="button" class="button ghost" @click="emit('cancel')">换个话题</button>
    </div>
  </form>
</template>

<style scoped>
.ability-form, .ability-answer, .saved-ability { display: grid; gap: var(--space-8); min-inline-size: 0; }
.ability-form {
  inline-size: min(100%, 34rem);
  padding: var(--space-16);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--white);
}
.ability-form h2 { font-size: 1.125rem; }
.ability-form .button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.saved-ability { padding: var(--space-12); border-radius: .75rem; background: var(--surface-tint); }
.training-performance { white-space: pre-wrap; }
.ability-answer label { font-weight: 700; }
.reassessment-choice {
  display: flex;
  align-items: center;
  gap: var(--space-8);
  min-block-size: var(--touch-target);
  cursor: pointer;
}
.reassessment-choice input { flex: none; inline-size: 1.125rem; block-size: 1.125rem; accent-color: var(--accent); }
.ability-answer textarea {
  inline-size: 100%;
  min-inline-size: 0;
  padding: var(--space-12);
  border: 1px solid var(--line-strong);
  border-radius: .75rem;
  color: var(--ink);
  background: var(--white);
  font: inherit;
  resize: vertical;
}
</style>
