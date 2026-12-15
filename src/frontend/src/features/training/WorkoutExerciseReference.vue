<script setup lang="ts">
import { computed, nextTick, onDeactivated, ref, useId, watch } from 'vue'
import { client } from '../../core/client'
import type { CourseSide } from '../../core/types'
import { getExerciseReference, saveExerciseReference, type SavedExerciseReference } from '../../storage/exercise-reference-store'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { bundledExerciseCatalog } from '../plans/bundledExerciseCatalog'
import ExercisePicker from '../plans/ExercisePicker.vue'
import ExercisePoses from '../plans/ExercisePoses.vue'
import { exerciseMatchesSide, exerciseReferenceKey, prepareExercisePhoto, sideInExerciseName, workoutExerciseReference } from './exerciseReference'

const props = defineProps<{ name: string; catalogId?: string; side?: CourseSide; visible: boolean; stretch?: boolean }>()
const headingId = useId()
const trigger = ref<HTMLButtonElement>()
const sheet = ref<InstanceType<typeof BottomSheet>>()
const open = ref(false)
const picking = ref(false)
const saving = ref(false)
const error = ref('')
const stored = ref<SavedExerciseReference>()
const photoUrl = ref<string>()
const unavailable = ref<string>()
const key = computed(() => {
  const userId = client.state.session?.userId
  return userId ? exerciseReferenceKey(client.storageKey(userId), props.name, props.side) : undefined
})
const automatic = computed(() => workoutExerciseReference(bundledExerciseCatalog, props.name, props.catalogId, props.side))
const exercise = computed(() => {
  const saved = stored.value
  if (saved?.kind === 'catalog') return bundledExerciseCatalog.find(({ id }) => id === saved.id) ?? automatic.value
  return automatic.value
})
const source = computed(() => photoUrl.value ?? exercise.value?.images?.at(-1))
const preview = computed(() => source.value === unavailable.value ? undefined : source.value)
const label = computed(() => preview.value ? '动作示意' : exercise.value?.cues ? '动作要点与配图' : '添加动作示意')

watch(key, async (current, _, onCleanup) => {
  stored.value = undefined
  if (!current) return
  let active = true
  onCleanup(() => { active = false })
  try {
    const result = await getExerciseReference(current)
    if (active) stored.value = result
  } catch {
    if (active) error.value = '暂时无法读取本机配图。'
  }
}, { immediate: true })

watch(stored, (current, _, onCleanup) => {
  photoUrl.value = undefined
  if (current?.kind === 'photo') {
    const url = URL.createObjectURL(current.photo)
    photoUrl.value = url
    onCleanup(() => URL.revokeObjectURL(url))
  }
})

function close() {
  open.value = false
  picking.value = false
}

async function store(reference: () => Promise<SavedExerciseReference | undefined>) {
  const target = key.value
  if (!target || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const saved = await reference()
    await saveExerciseReference(target, saved)
    if (key.value === target) {
      stored.value = saved
      unavailable.value = undefined
      if (picking.value) {
        picking.value = false
        await nextTick()
        if (open.value && key.value === target) sheet.value?.focusContent()
      }
    }
  } catch (failure) {
    if (key.value === target) error.value = failure instanceof Error ? failure.message : '无法保存本机配图。'
  } finally {
    saving.value = false
  }
}

function choosePhoto(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void store(async () => ({ kind: 'photo', photo: await prepareExercisePhoto(file) }))
}

function chooseCatalog(name: string, id: string) {
  const side = props.side ?? sideInExerciseName(props.name)
  if (!exerciseMatchesSide(name, side)) {
    error.value = '请选择与当前动作侧别相同的示意图。'
    return
  }
  void store(async () => ({ kind: 'catalog', id }))
}

watch(() => props.visible, (visible) => { if (!visible) close() })
onDeactivated(close)
</script>

<template>
  <button ref="trigger" type="button" class="button secondary exercise-reference" :class="{ 'reference-stretch': stretch }"
    aria-haspopup="dialog" :aria-label="`${name} · ${label}`" @click="open = true">
    <img v-if="preview" :src="preview" alt="" decoding="async" width="64" height="64"
      @error="unavailable = source" />
    <span>{{ label }}</span>
    <AppIcon v-if="!preview" name="chevron-right" />
  </button>

  <BottomSheet ref="sheet" :open="open && visible" :title="picking ? '从动作库选择示意图' : `${name} · ${label}`" :heading-id="headingId"
    :return-focus="trigger" @close="close">
    <div v-if="open && visible" class="stack">
      <template v-if="picking">
        <button type="button" class="button ghost" @click="picking = false">‹ 返回动作示意</button>
        <p class="section-subtitle">请选择与「{{ name }}」动作和侧别相同的示意图。</p>
        <ExercisePicker :current-name="name" :current-catalog-id="exercise?.id" :suggest-for="name" images-only
          @choose="chooseCatalog" />
      </template>
      <template v-else>
        <figure v-if="photoUrl && preview" class="saved-pose">
          <img :src="photoUrl" :alt="`${name} · 本机配图`" />
          <figcaption class="section-subtitle">本机配图</figcaption>
        </figure>
        <ExercisePoses v-else-if="exercise && (exercise.images || exercise.cues)" :exercise="exercise" />
        <div v-if="!preview || stored" class="stack-tight">
          <p v-if="!preview" class="section-subtitle">这个动作还没有可用的姿势图。</p>
          <p class="section-subtitle">配图保存在本机，供这个账号下次练习时查看。</p>
          <label class="field photo-field">{{ stored?.kind === 'photo' ? '更换本机图片' : '选择本机图片' }}
            <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" :disabled="saving || !key" @change="choosePhoto" />
          </label>
          <div class="actions">
            <button type="button" class="button secondary" :disabled="saving || !key" @click="picking = true">从动作库选图</button>
            <button v-if="stored" type="button" class="button ghost" :disabled="saving" @click="store(async () => undefined)">移除配图</button>
          </div>
        </div>
      </template>
      <p v-if="saving" class="section-subtitle" role="status">正在保存配图…</p>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    </div>
  </BottomSheet>
</template>

<style scoped>
.button.secondary.exercise-reference {
  justify-self: start;
  inline-size: fit-content;
  max-inline-size: 100%;
  padding: var(--space-4);
  gap: var(--space-4);
  border-color: var(--dark-line);
  background: transparent;
  font-size: .8125rem;
  text-align: start;
}
.button.secondary.reference-stretch { justify-self: stretch; inline-size: 100%; }
.exercise-reference img {
  flex: none;
  inline-size: clamp(3rem, 17vw, 4rem);
  max-inline-size: 48%;
  block-size: auto;
  aspect-ratio: 1;
  border-radius: .25rem;
  background: #faf6ef;
  object-fit: contain;
}
.exercise-reference span { min-inline-size: 0; overflow-wrap: anywhere; }
.exercise-reference .app-icon { inline-size: 1rem; block-size: 1rem; }
.saved-pose { margin: 0; }
.saved-pose img {
  display: block;
  max-inline-size: 100%;
  max-block-size: 24rem;
  margin-block-end: var(--space-4);
  border-radius: .5rem;
  object-fit: contain;
}
.photo-field input { inline-size: 100%; min-inline-size: 0; }
</style>
