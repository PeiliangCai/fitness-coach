<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import type { RecordEnvelope } from '../../core/types'
import BottomSheet from '../../ui/BottomSheet.vue'
import type { Measurement, Profile } from '../records/types'
import {
  changesToSave, newNutritionProfile, nutritionActivity, nutritionBounds, nutritionEquationSex,
  type NutritionIntakeForm, type NutritionProfileSnapshot,
} from './nutritionIntake'

const props = withDefaults(defineProps<{
  baseline: NutritionProfileSnapshot
  form: NutritionIntakeForm
  profile?: Profile
  measurements: readonly RecordEnvelope<Measurement>[]
  today: string
  busy: boolean
  saveError: string
  visible?: boolean
}>(), { visible: true })
const emit = defineEmits<{
  change: [form: NutritionIntakeForm]
  confirm: [profile: NutritionProfileSnapshot, save: boolean]
  measurements: []
  cancel: []
}>()

const heading = ref<HTMLElement>()
const error = ref<{ field: string; message: string }>()
const optionalTrigger = ref<HTMLButtonElement>()
const optionalOpen = ref(false)
const optionalHeadingId = useId()
watch(() => props.visible, (visible) => {
  if (!visible) optionalOpen.value = false
})
const missing = computed(() => [
  ...(props.baseline.heightCm === undefined ? ['身高'] : []),
  ...(props.baseline.weightKg === undefined ? ['体重'] : []),
])
const recordedDays = computed(() => props.baseline.weightDate && props.baseline.weightSource === 'recorded'
  ? Math.round((Date.parse(props.today) - Date.parse(props.baseline.weightDate)) / 86_400_000) : 0)
const selected = computed(() => newNutritionProfile(props.form, props.baseline, props.today))
const weightConflict = computed(() => 'profile' in selected.value
  && changesToSave(selected.value.profile, props.profile, props.measurements).weightConflict)

const bodyFields = [
  { key: 'heightCm', label: '身高', unit: '厘米' },
  { key: 'weightKg', label: '体重', unit: '公斤' },
] as const

function change<K extends keyof NutritionIntakeForm>(key: K, value: NutritionIntakeForm[K]) {
  if (error.value?.field === key) error.value = undefined
  emit('change', { ...props.form, [key]: value })
}

function fieldValue(event: Event) {
  return (event.target as HTMLInputElement).value
}

async function edit() {
  change('editing', true)
  await nextTick()
  document.getElementById('coach-nutrition-heightCm')?.focus()
}

async function confirm() {
  const result = selected.value
  if ('profile' in result) {
    emit('confirm', result.profile, props.form.save)
  } else {
    error.value = result
    if (result.field === 'ageYears') optionalOpen.value = true
    await nextTick()
    document.getElementById('coach-nutrition-' + result.field)?.focus()
  }
}

function focus() {
  heading.value?.focus({ preventScroll: true })
  heading.value?.scrollIntoView({ block: 'start' })
}

defineExpose({ focus })
</script>

<template>
  <form class="nutrition-intake" aria-labelledby="coach-nutrition-heading" novalidate @submit.prevent="confirm">
    <div class="nutrition-intro">
      <h2 id="coach-nutrition-heading" ref="heading" tabindex="-1">确认营养资料</h2>
      <p v-if="missing.length">「我的」还缺{{ missing.join('和') }}记录。可以补充，也可以跳过。</p>
      <p v-else>已带入「我的」身高和最近一次体重。</p>
      <p v-if="recordedDays >= 90">这条体重记录距今 {{ recordedDays }} 天。如有变化，请更新本次使用的体重。</p>
    </div>

    <div v-if="!form.editing" class="nutrition-saved">
      <dl>
        <div><dt>身高</dt><dd>{{ form.heightCm }} 厘米</dd></div>
        <div><dt>体重</dt><dd>{{ form.weightKg }} 公斤 <small>{{ form.weightDate }} 测量</small></dd></div>
      </dl>
      <button type="button" class="button secondary" :disabled="busy" @click="edit">修改身高或体重</button>
    </div>

    <div v-else class="nutrition-fields">
      <div class="nutrition-body-fields">
        <div v-for="{ key, label, unit } in bodyFields" :key="key" class="field">
          <label :for="'coach-nutrition-' + key">{{ label }}（{{ unit }}）</label>
          <input :id="'coach-nutrition-' + key"
            :value="form[key]" type="number" inputmode="decimal" step="any" v-bind="nutritionBounds[key]"
            :aria-invalid="error?.field === key || undefined" :aria-describedby="error?.field === key ? 'coach-nutrition-error' : undefined"
            :disabled="busy" @input="change(key, fieldValue($event))" />
          <p v-if="error?.field === key" id="coach-nutrition-error" class="error-text" role="alert">{{ error.message }}</p>
        </div>
      </div>
      <div v-if="form.weightKg" class="field">
        <label for="coach-nutrition-weightDate">体重测量日期</label>
        <input id="coach-nutrition-weightDate" :value="form.weightDate" type="date" :max="today" :disabled="busy"
          :aria-invalid="error?.field === 'weightDate' || undefined"
          :aria-describedby="error?.field === 'weightDate' ? 'coach-nutrition-error' : undefined"
          @input="change('weightDate', fieldValue($event))" />
        <p v-if="error?.field === 'weightDate'" id="coach-nutrition-error" class="error-text" role="alert">{{ error.message }}</p>
      </div>
      <div v-if="weightConflict" class="nutrition-conflict">
        <p>该日期已有不同体重。本次可使用新值。要修改原记录，请在「我的」编辑。</p>
        <button type="button" class="button secondary" :disabled="busy" @click="emit('measurements')">打开我的身体记录</button>
      </div>
      <label class="nutrition-save">
        <input :checked="form.save" type="checkbox" :disabled="busy" @change="change('save', ($event.target as HTMLInputElement).checked)" />
        <span>将身高和体重保存到我的</span>
      </label>
    </div>

    <button ref="optionalTrigger" type="button" class="button secondary nutrition-optional-trigger"
      aria-haspopup="dialog" :disabled="busy" @click="optionalOpen = true">补充热量估算资料（可选）</button>

    <p class="nutrition-privacy">资料默认用于本次生成，随请求保存在私有教练对话。勾选后另存身高和体重。</p>
    <p v-if="saveError" class="error-text" role="alert">{{ saveError }}</p>
    <div class="actions">
      <button type="submit" class="button primary" :disabled="busy">{{ busy ? '正在保存…' : '使用这些资料' }}</button>
      <button type="button" class="button secondary" :disabled="busy" @click="emit('confirm', baseline, false)">跳过补充</button>
      <button type="button" class="button ghost" :disabled="busy" @click="emit('cancel')">取消</button>
    </div>
  </form>

  <BottomSheet :open="optionalOpen" title="补充热量估算资料" :heading-id="optionalHeadingId" :return-focus="optionalTrigger"
    @close="optionalOpen = false">
      <div v-if="optionalOpen" class="nutrition-fields nutrition-optional">
        <p>年龄、日常活动和公式用性别只用于本次热量估算。</p>
        <div class="field">
          <label for="coach-nutrition-ageYears">年龄（岁）</label>
          <input id="coach-nutrition-ageYears" :value="form.ageYears" type="number" inputmode="numeric" v-bind="nutritionBounds.ageYears"
            :aria-invalid="error?.field === 'ageYears' || undefined" :aria-describedby="error?.field === 'ageYears' ? 'coach-nutrition-error' : undefined"
            :disabled="busy" @input="change('ageYears', fieldValue($event))" />
          <p v-if="error?.field === 'ageYears'" id="coach-nutrition-error" class="error-text" role="alert">{{ error.message }}</p>
        </div>
        <label class="field">日常活动（包含工作、走动与运动）
          <select :value="form.activity" :disabled="busy" @change="change('activity', fieldValue($event) as NutritionIntakeForm['activity'])">
            <option value="">未填写</option>
            <option v-for="(label, value) in nutritionActivity" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <label class="field">公式用性别
          <select :value="form.equationSex" :disabled="busy" @change="change('equationSex', fieldValue($event) as NutritionIntakeForm['equationSex'])">
            <option value="">未填写</option>
            <option v-for="(label, value) in nutritionEquationSex" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <button type="button" class="button primary nutrition-optional-trigger" @click="optionalOpen = false">完成补充</button>
      </div>
  </BottomSheet>
</template>

<style scoped>
.nutrition-intake, .nutrition-intro, .nutrition-fields, .nutrition-conflict {
  display: grid;
  min-inline-size: 0;
  gap: var(--space-8);
}
.nutrition-intake {
  inline-size: 100%;
  padding: var(--space-16);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--white);
  gap: var(--space-16);
}
.nutrition-intro h2 { font-size: 1.125rem; }
.nutrition-intro p, .nutrition-privacy, .nutrition-conflict p, .nutrition-optional p, .nutrition-saved small { color: var(--muted); }
.nutrition-saved, .nutrition-saved dl { display: grid; gap: var(--space-8); }
.nutrition-saved dl { grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.75rem), 1fr)); margin: 0; }
.nutrition-saved dl > div { padding: var(--space-12); border-radius: .75rem; background: var(--surface-tint); }
.nutrition-saved dt { color: var(--muted); }
.nutrition-saved dd { font-weight: 650; }
.nutrition-saved small { display: block; font-weight: 400; }
.nutrition-saved button, .nutrition-conflict button { justify-self: start; }
.nutrition-body-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 7rem), 1fr)); gap: var(--space-12); }
.nutrition-save { display: flex; gap: var(--space-8); align-items: center; min-block-size: var(--touch-target); cursor: pointer; }
.nutrition-save input { inline-size: 1.25rem; block-size: 1.25rem; min-block-size: 0; accent-color: var(--accent); }
.nutrition-optional-trigger { justify-self: start; text-align: start; }
.nutrition-optional .error-text { color: var(--danger); }
</style>
