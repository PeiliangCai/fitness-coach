<script setup lang="ts">
import { computed, useId } from 'vue'
import type { WorkoutOverlayControl } from './useWorkoutOverlay'

const { control } = defineProps<{ control: WorkoutOverlayControl }>()
const state = control.state
const labelId = useId()
const helpId = useId()
const statusId = useId()
const android = computed(() => state.platform === 'android')
const label = computed(() => android.value ? '训练小窗' : '训练实时活动')
const status = computed(() => {
  if (android.value) return state.granted ? '系统悬浮窗已允许' : '系统悬浮窗未允许'
  return state.granted ? '系统实时活动已允许' : '系统实时活动未允许'
})
</script>

<template>
  <section v-if="state.supported" class="workout-overlay-access" :aria-labelledby="labelId">
    <div class="workout-overlay-copy">
      <h3 :id="labelId">{{ label }}</h3>
      <p :id="helpId" class="section-subtitle">
        {{ android ? '切换应用时也能查看做组与休息进度。' : '在锁屏和支持的灵动岛上查看做组与休息进度。' }}
      </p>
      <p :id="statusId" class="permission-status" role="status">{{ status }}</p>
    </div>
    <button type="button" class="button secondary setting-switch" role="switch"
      :aria-labelledby="labelId" :aria-describedby="helpId + ' ' + statusId"
      :aria-checked="state.enabled" :disabled="state.saving || state.requesting" @click="control.toggle">
      {{ state.saving ? '正在保存…' : state.requesting ? '正在授权…' : state.enabled ? '已开启' : '已关闭' }}
    </button>
    <div v-if="state.enabled && !state.granted && !state.saving && !state.requesting" class="workout-overlay-permission">
      <p class="section-subtitle" role="status">
        {{ android ? '请允许「修身录」显示在其他应用上层。' : '请在「修身录」的系统设置中允许实时活动。' }}
      </p>
      <button type="button" class="button ghost" :aria-label="'打开' + label + '系统设置'"
        @click="control.requestPermission()">打开系统设置</button>
    </div>
    <p v-if="state.error" class="error-text" role="status">{{ state.error }}</p>
  </section>
  <p v-else-if="state.statusKnown" class="section-subtitle">此设备不支持{{ label }}。</p>
</template>

<style scoped>
.workout-overlay-access,
.workout-overlay-permission {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-8) var(--space-12);
}
.workout-overlay-access {
  padding-block: var(--space-12);
  border-block-start: 1px solid var(--line);
}
.workout-overlay-copy { display: grid; gap: var(--space-4); flex: 1 1 11rem; min-inline-size: 0; }
.workout-overlay-copy h3 { font-size: 1rem; }
.permission-status { color: var(--muted); font-size: .875rem; }
.setting-switch[aria-checked="true"] { color: var(--accent-dark); background: var(--accent-soft); border-color: currentColor; }
.workout-overlay-access > .workout-overlay-permission,
.workout-overlay-access > .error-text { flex: 1 1 100%; }
.workout-overlay-permission > p { flex: 1 1 11rem; }
</style>
