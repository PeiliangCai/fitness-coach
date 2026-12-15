<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { bundledExerciseCatalog as catalog } from './bundledExerciseCatalog'
import { filterExercises, findCatalogExercise, suggestCatalogExercises } from './exerciseCatalog'
import ExercisePoses from './ExercisePoses.vue'

const props = defineProps<{ currentName: string; currentCatalogId?: string; suggestFor?: string; imagesOnly?: boolean }>()
const emit = defineEmits<{ choose: [name: string, id: string]; manual: [] }>()

const entries = computed(() => props.imagesOnly ? catalog.filter(({ images }) => images) : catalog)
const areas = computed(() => [...new Set(entries.value.map(({ area }) => area))])
const selectedArea = ref('')
const query = ref('')
const current = computed(() => findCatalogExercise(entries.value, props.currentName, props.currentCatalogId)?.id)
const expandedId = ref(current.value)
const showAll = ref(false)
const suggestions = computed(() => !current.value && props.suggestFor ? suggestCatalogExercises(entries.value, props.suggestFor) : [])
const showingSuggestions = computed(() =>
  !showAll.value && !selectedArea.value && !query.value.trim() && suggestions.value.length > 0,
)
const results = computed(() =>
  showingSuggestions.value ? suggestions.value : filterExercises(entries.value, selectedArea.value, query.value),
)
const previewId = useId()
const search = ref<HTMLInputElement>()

function browseAll() {
  showAll.value = true
  search.value?.focus()
}

function clearFilters() {
  selectedArea.value = ''
  query.value = ''
  search.value?.focus()
}

function preventSubmit(event: KeyboardEvent) {
  if (!event.isComposing) event.preventDefault()
}
</script>

<template>
  <div class="exercise-library stack" data-feedback-activity="exercise_library">
    <label class="field">搜索动作或器械
      <input ref="search" v-model="query" type="search" autocomplete="off" placeholder="例如 深蹲、弹力带"
        @keydown.enter="preventSubmit" />
    </label>

    <div class="area-options" role="group" aria-label="按部位筛选">
      <button v-for="area in ['', ...areas]" :key="area" type="button" class="button"
        :class="selectedArea === area ? 'primary' : 'secondary'" :aria-pressed="selectedArea === area"
        @click="selectedArea = area">{{ area || '全部' }}</button>
    </div>

    <div class="section-head library-actions">
      <p class="section-subtitle" role="status">
        {{ results.length ? results.length + (showingSuggestions ? ' 个相近动作' : ' 个动作') : '未找到动作' }}
      </p>
      <div class="actions">
        <button v-if="showingSuggestions" type="button" class="button secondary" @click="browseAll">查看全部动作</button>
        <button v-if="!results.length" type="button" class="button secondary" @click="clearFilters">清除筛选</button>
        <button v-if="!imagesOnly" type="button" class="button ghost" @click="emit('manual')">手动填写动作</button>
      </div>
    </div>

    <ul v-if="results.length" class="exercise-results">
      <li v-for="exercise in results" :key="exercise.id" class="library-entry">
        <button type="button" class="button secondary exercise-preview" :aria-expanded="expandedId === exercise.id"
          :aria-controls="previewId + '-' + exercise.id" @click="expandedId = expandedId === exercise.id ? undefined : exercise.id">
          <strong>{{ exercise.name }}</strong>
          <span class="section-subtitle">{{ exercise.area }} · {{ exercise.equipment }}<template v-if="current === exercise.id"> · 已选</template></span>
        </button>
        <div :id="previewId + '-' + exercise.id" class="exercise-poses" :hidden="expandedId !== exercise.id">
          <template v-if="expandedId === exercise.id">
            <ExercisePoses v-if="exercise.images || exercise.cues" :exercise="exercise" />
            <button type="button" class="button primary" @click="emit('choose', exercise.name, exercise.id)">使用{{ exercise.name }}</button>
          </template>
        </div>
      </li>
    </ul>

  </div>
</template>

<style scoped>
.exercise-library { min-width: 0; }
.library-actions { flex-wrap: wrap; }
.area-options { display: flex; flex-wrap: wrap; gap: var(--space-8); }
.area-options .button { padding-inline: var(--space-12); }
.exercise-results { display: grid; gap: var(--space-8); list-style: none; padding: 0; margin: 0; }
.library-entry { display: grid; gap: var(--space-8); min-width: 0; }
.exercise-preview {
  display: grid;
  justify-items: start;
  align-content: center;
  text-align: start;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.exercise-preview[aria-expanded="true"] { border-color: var(--accent-dark); background: var(--surface-tint); }
.exercise-poses:not([hidden]) { display: grid; gap: var(--space-8); }
</style>
