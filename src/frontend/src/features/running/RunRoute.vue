<script setup lang="ts">
import { computed } from 'vue'
import { layoutRunRoute, RUN_ROUTE_HEIGHT, RUN_ROUTE_WIDTH } from './runRoute'
import type { RunRouteCoordinate } from './runRoute'

const props = defineProps<{
  segments: readonly (readonly RunRouteCoordinate[])[]
  live?: boolean
}>()

const layout = computed(() => layoutRunRoute(props.segments))
const endLabel = computed(() => props.live ? '当前位置' : '终点')
const scaleLabel = computed(() => {
  const meters = layout.value?.scaleMeters ?? 0
  return meters >= 1_000 ? `${meters / 1_000} 公里` : `${meters} 米`
})
</script>

<template>
  <figure
    v-if="layout"
    class="run-route"
    role="img"
    :aria-label="`跑步路线，圆形为起点，菱形为${endLabel}，北方朝上。比例尺 ${scaleLabel}。`"
  >
    <svg
      class="run-route__canvas"
      :viewBox="`0 0 ${RUN_ROUTE_WIDTH} ${RUN_ROUTE_HEIGHT}`"
      :width="RUN_ROUTE_WIDTH"
      :height="RUN_ROUTE_HEIGHT"
      aria-hidden="true"
    >
      <path class="run-route__grid run-route__grid--minor" :d="layout.minorGrid" />
      <path class="run-route__grid" :d="layout.grid" />
      <path v-if="layout.path" class="run-route__line run-route__line--edge" :d="layout.path" />
      <path v-if="layout.path" class="run-route__line" :d="layout.path" />
      <circle
        v-for="(dot, index) in layout.dots"
        :key="index"
        class="run-route__dot"
        :cx="dot.x"
        :cy="dot.y"
        r="2.5"
      />
      <line
        v-for="(marker, index) in [layout.start, layout.end]"
        :key="index"
        class="run-route__leader"
        :x1="marker.anchor.x"
        :y1="marker.anchor.y"
        :x2="marker.position.x"
        :y2="marker.position.y"
      />
      <circle
        class="run-route__marker run-route__marker--start"
        :cx="layout.start.position.x"
        :cy="layout.start.position.y"
        r="5.7"
      />
      <path
        class="run-route__marker run-route__marker--finish"
        :transform="`translate(${layout.end.position.x} ${layout.end.position.y})`"
        d="M0 -7L7 0 0 7 -7 0Z"
      />
      <path
        class="run-route__scale-line"
        :d="`M${RUN_ROUTE_WIDTH - 20 - layout.gridDistance} 198v4h${layout.gridDistance}v-4`"
      />
    </svg>

    <div class="run-route__north" aria-hidden="true">
      <svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor">
        <path d="M5 0 9.5 11 5 8.5 0.5 11Z" />
      </svg>
      北
    </div>

    <div class="run-route__legend" aria-hidden="true">
      <span><i class="run-route__symbol run-route__symbol--start" />起点</span>
      <span><i class="run-route__symbol run-route__symbol--finish" />{{ endLabel }}</span>
    </div>
    <span class="run-route__scale-label" aria-hidden="true">{{ scaleLabel }}</span>
  </figure>
</template>

<style scoped>
.run-route {
  --route-surface: #142322;
  --route-highlight: #1b2c2a;
  --route-text: #b9cac4;
  --route-accent: #ffae79;
  --route-start: #e6e7d7;
  --route-grid: #354844;
  --route-grid-minor: #263834;
  --route-side: max(12px, 4.76%);
  position: relative;
  width: 100%;
  margin: 0;
  overflow: hidden;
  border-radius: 14px;
  background: radial-gradient(ellipse at 50% 38%, var(--route-highlight), var(--route-surface) 78%);
  color: var(--route-text);
  font-size: .75rem;
  font-weight: 600;
  line-height: 1.2;
}

.run-route__canvas {
  display: block;
  width: 100%;
  height: auto;
}

.run-route__grid,
.run-route__line,
.run-route__leader,
.run-route__scale-line {
  fill: none;
  vector-effect: non-scaling-stroke;
}

.run-route__grid {
  stroke: var(--route-grid);
  stroke-width: .65px;
}

.run-route__grid--minor {
  stroke: var(--route-grid-minor);
  stroke-width: .5px;
}

.run-route__line {
  stroke: var(--route-accent);
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2.5px;
}

.run-route__line--edge {
  stroke: var(--route-surface);
  stroke-width: 5.5px;
}

.run-route__dot,
.run-route__marker--finish {
  fill: var(--route-accent);
}

.run-route__leader,
.run-route__scale-line {
  stroke: var(--route-text);
  stroke-linecap: round;
  stroke-width: 1px;
}

.run-route__marker {
  stroke: var(--route-surface);
  stroke-linejoin: round;
  stroke-width: 1.5px;
  vector-effect: non-scaling-stroke;
}

.run-route__marker--start {
  fill: var(--route-start);
}

.run-route__north,
.run-route__legend,
.run-route__legend span {
  display: flex;
  align-items: center;
  gap: 5px;
}

.run-route__north {
  position: absolute;
  inset-block-start: max(8px, 6%);
  inset-inline-end: var(--route-side);
}

.run-route__legend {
  position: absolute;
  inset-block-end: 8.2%;
  inset-inline-start: var(--route-side);
  gap: 12px;
}

.run-route__symbol {
  width: 8px;
  height: 8px;
  flex: 0 0 auto;
}

.run-route__symbol--start {
  border-radius: 50%;
  background: var(--route-start);
}

.run-route__symbol--finish {
  border-radius: 1px;
  background: var(--route-accent);
  transform: rotate(45deg) scale(.87);
}

.run-route__scale-label {
  position: absolute;
  inset-block-end: calc(9.1% + 3px);
  inset-inline-end: var(--route-side);
  font-variant-numeric: tabular-nums;
}
</style>
